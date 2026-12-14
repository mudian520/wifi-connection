(function () {
  "use strict";

  const MAX_IMAGE_SIDE = 2000;
  // 条件によって認識結果が変わるため、複数の方法で読み取る(先の結果を優先)
  //   flatten: 明るさのムラや画面のしま模様を除いて白黒にする
  const OCR_PASSES = [
    { side: 1000, flatten: true },
    { side: 700, flatten: true }, // 大きな文字向け
    { side: 1000, flatten: false }, // 薄い文字向け
  ];
  const QR_SIDES = [1000, 2000];
  const ANDROID_WIFI_INTENT = "intent:#Intent;action=android.settings.WIFI_SETTINGS;end";
  const CONFUSABLE_GROUPS = ["0OoQD", "1lI|i", "5Ss", "8B", "2Zz", "6Gb", "9gq", "-_"];

  const $ = (id) => document.getElementById(id);
  const preview = $("preview");
  const selection = $("selection");
  const inputs = { ssid: $("ssid"), password: $("password") };

  let sourceCanvas = null; // 読み込んだ画像(向き調整後)
  let selectedArea = null; // 画像に対する割合 { x, y, width, height }
  let workerPromise = null;
  let busy = false;
  let qrCanvas = null; // 表示中のQRコード(保存・共有用)
  let toastTimer = 0;
  let ocrStep = ""; // 進行状況の表示用(例: 1/2)
  let scanId = 0; // リセット後に古い読み取り結果を捨てるための番号

  /* ---------- 画像 ---------- */

  function createCanvas(width, height) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }

  async function loadImage(file) {
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();

      const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(image.width, image.height));
      const canvas = createCanvas(
        Math.round(image.width * scale),
        Math.round(image.height * scale)
      );
      canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
      return canvas;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // 割合で指定した範囲を画素に変換する(指定がなければ画像全体)
  function cropRect(area) {
    const { x, y, width, height } = area || { x: 0, y: 0, width: 1, height: 1 };
    return {
      sx: Math.round(x * sourceCanvas.width),
      sy: Math.round(y * sourceCanvas.height),
      sw: Math.max(1, Math.round(width * sourceCanvas.width)),
      sh: Math.max(1, Math.round(height * sourceCanvas.height)),
    };
  }

  function showPreview() {
    preview.width = sourceCanvas.width;
    preview.height = sourceCanvas.height;
    preview.getContext("2d").drawImage(sourceCanvas, 0, 0);
    clearSelection();
    $("preview-area").hidden = false;
  }

  function rotateSource() {
    const canvas = createCanvas(sourceCanvas.height, sourceCanvas.width);
    const context = canvas.getContext("2d");
    context.translate(canvas.width, 0);
    context.rotate(Math.PI / 2);
    context.drawImage(sourceCanvas, 0, 0);
    sourceCanvas = canvas;
  }

  // 周囲より暗い画素だけを黒にする(影や照明のムラの影響を受けにくい)
  function flattenGray(gray, width, height) {
    // 積算表(左上からの合計)を使い、周囲の平均をまとめて計算する
    const stride = width + 1;
    const sums = new Float64Array(stride * (height + 1));
    for (let y = 0; y < height; y++) {
      let rowSum = 0;
      for (let x = 0; x < width; x++) {
        rowSum += gray[y * width + x];
        sums[(y + 1) * stride + x + 1] = sums[y * stride + x + 1] + rowSum;
      }
    }
    const average = (x, y, radius) => {
      const left = Math.max(0, x - radius);
      const top = Math.max(0, y - radius);
      const right = Math.min(width, x + radius + 1);
      const bottom = Math.min(height, y + radius + 1);
      const sum =
        sums[bottom * stride + right] -
        sums[top * stride + right] -
        sums[bottom * stride + left] +
        sums[top * stride + left];
      return sum / ((right - left) * (bottom - top));
    };

    const radius = Math.round(Math.max(width, height) / 40);
    const result = new Uint8ClampedArray(gray.length);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // 半径1の平均を使い、細かいしま模様をならす
        result[y * width + x] = average(x, y, 1) < average(x, y, radius) * 0.82 ? 0 : 255;
      }
    }
    return result;
  }

  // 切り抜き・拡大縮小・グレースケール化でOCRの精度を上げる
  function prepareForOcr(area, { side, flatten }) {
    const { sx, sy, sw, sh } = cropRect(area);
    const scale = Math.min(3, side / Math.max(sw, sh));
    const width = Math.round(sw * scale);
    const height = Math.round(sh * scale);
    const margin = 20;

    const canvas = createCanvas(width + margin * 2, height + margin * 2);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.imageSmoothingQuality = "high"; // 縮小時のしま模様を抑える
    context.drawImage(sourceCanvas, sx, sy, sw, sh, margin, margin, width, height);

    const inner = context.getImageData(margin, margin, width, height);
    const pixels = inner.data;
    let gray = new Uint8ClampedArray(width * height);
    let total = 0;
    for (let i = 0; i < gray.length; i++) {
      const [r, g, b] = pixels.subarray(i * 4, i * 4 + 3);
      gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
      total += gray[i];
    }

    // 暗い背景に白文字の場合は反転する
    if (total / gray.length < 100) gray = gray.map((value) => 255 - value);
    if (flatten) gray = flattenGray(gray, width, height);

    gray.forEach((value, i) => {
      pixels[i * 4] = pixels[i * 4 + 1] = pixels[i * 4 + 2] = value;
    });

    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.putImageData(inner, margin, margin);
    return canvas;
  }

  /* ---------- 写真内のQRコード ---------- */

  function findWifiQr(area) {
    if (!window.jsQR) return null;

    const { sx, sy, sw, sh } = cropRect(area);
    // 大きさによって検出できない場合があるため、複数の大きさで試す
    const scales = new Set(QR_SIDES.map((side) => Math.min(1, side / Math.max(sw, sh))));

    for (const scale of scales) {
      const canvas = createCanvas(Math.round(sw * scale), Math.round(sh * scale));
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      const code = jsQR(image.data, image.width, image.height);
      const wifi = code && parseWifiQr(code.data);
      if (wifi) return wifi;
    }
    return null;
  }

  /* ---------- OCR ---------- */

  function setProgress(text, value) {
    $("progress-area").hidden = false;
    $("progress-text").textContent = text;
    $("progress").value = value;
  }

  // OCRエンジンは一度だけ準備して使い回す
  function getWorker() {
    if (!workerPromise) {
      workerPromise = (async () => {
        const worker = await Tesseract.createWorker(["jpn", "eng"], 1, {
          // 同じサイトから起動して、オフライン用の保存の対象にする
          workerPath: "ocr-worker.js",
          workerBlobURL: false,
          logger: ({ status, progress }) => {
            if (!busy) return;
            const recognizing = status === "recognizing text";
            setProgress(
              recognizing ? `文字を読み取り中…（${ocrStep}）` : "準備中…（初回は時間がかかります）",
              progress
            );
          },
        });
        await worker.setParameters({
          preserve_interword_spaces: "1",
          tessedit_pageseg_mode: "6", // 1つの文章ブロックとして読む
        });
        return worker;
      })().catch((error) => {
        workerPromise = null; // 次回やり直せるようにする
        throw error;
      });
    }
    return workerPromise;
  }

  function setBusy(value) {
    busy = value;
    ["camera-button", "camera-input", "library-input", "rotate-button"].forEach((id) => {
      $(id).disabled = value;
    });
    $("rescan-button").disabled = value || !selectedArea;
  }

  // keepExisting: 範囲の読み直し(前の結果を残し、QRコードも範囲内だけ探す)
  async function scan({ area = null, keepExisting = false } = {}) {
    if (busy || !sourceCanvas) return;
    const id = ++scanId;
    setBusy(true);
    setProgress("準備中…", 0);
    try {
      const wifi = findWifiQr(keepExisting ? area : null);
      if (wifi) {
        showQrResult(wifi);
      } else {
        const worker = await getWorker();
        const texts = [];
        for (const [index, pass] of OCR_PASSES.entries()) {
          ocrStep = `${index + 1}/${OCR_PASSES.length}`;
          const { data } = await worker.recognize(prepareForOcr(area, pass));
          if (id !== scanId) return; // リセットされた
          texts.push(data.text);
        }
        showResult(parseWifiText(...texts), keepExisting);
      }
      $("progress-area").hidden = true;
    } catch (error) {
      console.error(error);
      if (id === scanId) {
        setProgress("読み取りに失敗しました。通信状態を確認して、もう一度お試しください。", 0);
      }
    } finally {
      if (id === scanId) setBusy(false);
    }
  }

  // guide: カメラの枠。指定時は文字認識をその範囲に絞る
  async function useImage(canvas, guide = null) {
    sourceCanvas = canvas;
    resetResult();
    showPreview();
    if (guide) {
      selectedArea = guide;
      drawSelection();
      $("rescan-button").disabled = false;
    }
    $("page-nav").hidden = false;
    document.body.classList.add("has-nav");
    updateNav();
    await scan({ area: guide });
  }

  async function handleFile(event) {
    const [file] = event.target.files;
    event.target.value = ""; // 同じ画像を選び直せるようにする
    if (!file) return;
    camera.close();
    let canvas;
    try {
      canvas = await loadImage(file);
    } catch (error) {
      console.error(error);
      showToast("この画像は読み込めませんでした");
      return;
    }
    await useImage(canvas);
  }

  function resetAll() {
    scanId++;
    setBusy(false);
    camera.close();
    sourceCanvas = null;
    clearSelection();
    resetResult();
    $("preview-area").hidden = true;
    $("progress-area").hidden = true;
    $("page-nav").hidden = true;
    document.body.classList.remove("has-nav");
    window.scrollTo({ top: 0, behavior: "smooth" });
    showToast("リセットしました");
  }

  /* ---------- 画面の移動 ---------- */

  // 表示中の各画面の先頭位置
  function sectionPositions() {
    const max = document.documentElement.scrollHeight - window.innerHeight;
    return [...document.querySelectorAll("main > .card:not([hidden])")].map((card, index) =>
      index === 0 ? 0 : Math.max(0, Math.min(max, card.offsetTop - 8))
    );
  }

  function findPosition(direction) {
    const positions = sectionPositions();
    return direction > 0
      ? positions.find((top) => top > window.scrollY + 4)
      : positions.reverse().find((top) => top < window.scrollY - 4);
  }

  function updateNav() {
    $("up-button").disabled = findPosition(-1) === undefined;
    $("down-button").disabled = findPosition(1) === undefined;
  }

  function moveSection(direction) {
    const top = findPosition(direction);
    if (top !== undefined) window.scrollTo({ top, behavior: "smooth" });
  }

  /* ---------- 範囲選択 ---------- */

  function clearSelection() {
    selectedArea = null;
    selection.hidden = true;
    $("rescan-button").disabled = true;
  }

  function pointerPosition(event) {
    const rect = preview.getBoundingClientRect();
    const clamp = (value) => Math.min(1, Math.max(0, value));
    return {
      x: clamp((event.clientX - rect.left) / rect.width),
      y: clamp((event.clientY - rect.top) / rect.height),
    };
  }

  function drawSelection() {
    if (!selectedArea) return;
    const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = preview;
    Object.assign(selection.style, {
      left: `${offsetLeft + selectedArea.x * offsetWidth}px`,
      top: `${offsetTop + selectedArea.y * offsetHeight}px`,
      width: `${selectedArea.width * offsetWidth}px`,
      height: `${selectedArea.height * offsetHeight}px`,
    });
    selection.hidden = false;
  }

  function setupSelection() {
    let start = null;

    preview.addEventListener("pointerdown", (event) => {
      if (busy) return;
      start = pointerPosition(event);
      clearSelection();
      preview.setPointerCapture(event.pointerId);
    });

    preview.addEventListener("pointermove", (event) => {
      if (!start) return;
      const end = pointerPosition(event);
      selectedArea = {
        x: Math.min(start.x, end.x),
        y: Math.min(start.y, end.y),
        width: Math.abs(end.x - start.x),
        height: Math.abs(end.y - start.y),
      };
      drawSelection();
    });

    const finish = () => {
      start = null;
      // 小さすぎる範囲は誤操作とみなす
      if (selectedArea && (selectedArea.width < 0.05 || selectedArea.height < 0.02)) {
        clearSelection();
      }
      $("rescan-button").disabled = busy || !selectedArea;
    };
    preview.addEventListener("pointerup", finish);
    preview.addEventListener("pointercancel", finish);
  }

  /* ---------- 結果 ---------- */

  function createButton(text, onClick) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = text;
    button.addEventListener("click", onClick);
    return button;
  }

  function setValue(type, value) {
    inputs[type].value = value;
    updateOutputs(type);
  }

  function showCandidates(type, items) {
    // 候補が複数ある場合と、空白を除いた案がある場合だけ表示する
    const choices =
      items.length > 1
        ? items.map(({ value, band }) => ({ value, text: band ? `${value}（${band}）` : value }))
        : [];
    items
      .filter(({ value }) => /\s/.test(value))
      .forEach(({ value }) => {
        const compact = value.replace(/\s+/g, "");
        choices.push({ value: compact, text: `空白なし: ${compact}` });
      });

    $(`${type}-candidates`).replaceChildren(
      ...choices.map(({ value, text }) => createButton(text, () => setValue(type, value)))
    );
  }

  function showLines(lines) {
    $("lines").replaceChildren(
      ...lines.map((line) => {
        const item = document.createElement("li");
        const text = document.createElement("span");
        text.textContent = line;
        item.append(
          text,
          createButton("Wi-Fi名にする", () => setValue("ssid", line)),
          createButton("パスワードにする", () => setValue("password", line.replace(/\s+/g, "")))
        );
        return item;
      })
    );
  }

  // 別の画像を読み込んだ時に、前の結果が残らないようにする
  function resetResult() {
    Object.values(inputs).forEach((input) => {
      input.value = "";
    });
    $("security").value = "WPA";
    $("hidden-network").checked = false;
    ["ssid-candidates", "password-candidates", "lines", "chars"].forEach((id) => {
      $(id).replaceChildren();
    });
    $("result-card").hidden = true;
    $("connect-card").hidden = true;
  }

  // keepExisting: 範囲の読み直しでは、見つからなかった項目の入力値を残す
  function showResult({ ssid, password, lines }, keepExisting) {
    Object.entries({ ssid, password }).forEach(([type, items]) => {
      if (keepExisting && !items.length) return;
      inputs[type].value = items[0]?.value ?? "";
      showCandidates(type, items);
    });
    showLines(lines);
    $("lines-area").hidden = false;

    let message = "読み取れました。実物と見比べて確認してください。";
    if (!lines.length) {
      message = "文字が見つかりませんでした。明るい場所で、文字を大きく撮り直してください。";
    } else if (!inputs.ssid.value || !inputs.password.value) {
      message = "一部を判別できませんでした。下の「全ての行」から選ぶか、入力してください。";
    }
    $("lines-area").open = lines.length > 0 && (!ssid.length || !password.length);
    presentResult(message);
  }

  function showQrResult({ ssid, password, security, hidden }) {
    resetResult();
    inputs.ssid.value = ssid;
    inputs.password.value = password;
    $("security").value = security;
    $("hidden-network").checked = hidden;
    $("lines-area").hidden = true;
    presentResult("QRコードから読み取りました。文字認識を使わないため正確です。");
    $("fix-area").hidden = true; // 読み間違いがないため不要
  }

  function presentResult(message) {
    $("result-message").textContent = message;
    $("result-card").hidden = false;
    $("connect-card").hidden = false;
    renderCharacters();
    renderQr();
    updateNav();
    $("result-card").scrollIntoView({ behavior: "smooth" });
  }

  // パスワードを1文字ずつ表示し、間違えやすい文字はタップで切り替える
  function renderCharacters() {
    const characters = [...inputs.password.value];
    $("chars").replaceChildren(
      ...characters.map((character, index) => {
        const group = CONFUSABLE_GROUPS.find((item) => item.includes(character));
        const button = createButton(character, () => {
          if (!group) return;
          characters[index] = group[(group.indexOf(character) + 1) % group.length];
          setValue("password", characters.join(""));
        });
        button.classList.toggle("ambiguous", Boolean(group));
        button.classList.toggle("invalid", !/[ -~]/.test(character));
        return button;
      })
    );
    $("fix-area").hidden = !characters.length;
    $("invalid-note").hidden = !$("chars").querySelector(".invalid");
  }

  /* ---------- 接続 ---------- */

  const escapeWifi = (text) => text.replace(/[\\;,:"]/g, "\\$&");

  function renderQr() {
    const ssid = inputs.ssid.value;
    const security = $("security").value;
    const password = security === "nopass" ? "" : inputs.password.value;
    const ready = window.qrcode && ssid && (security === "nopass" || password);

    $("qr").hidden = !ready;
    qrCanvas = null;
    $("save-qr-button").disabled = !ready;
    if (!ready) return;

    const passwordPart = password ? `P:${escapeWifi(password)};` : "";
    const qr = qrcode(0, "M");
    const hiddenPart = $("hidden-network").checked ? "H:true;" : "";
    qr.addData(`WIFI:T:${security};S:${escapeWifi(ssid)};${passwordPart}${hiddenPart};`);
    qr.make();

    const cell = 10;
    const margin = cell * 4;
    const count = qr.getModuleCount();
    const size = count * cell + margin * 2;
    const canvas = createCanvas(size, size);
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#000";
    for (let row = 0; row < count; row++) {
      for (let column = 0; column < count; column++) {
        if (qr.isDark(row, column)) {
          context.fillRect(margin + column * cell, margin + row * cell, cell, cell);
        }
      }
    }
    // canvasは長押しできないため、画像にして表示する
    $("qr").src = canvas.toDataURL("image/png");
    qrCanvas = canvas;
  }

  function updateOutputs(type) {
    if (type === "password") renderCharacters();
    renderQr();
  }

  async function saveQr() {
    if (!qrCanvas) return;
    const blob = await new Promise((resolve) => qrCanvas.toBlob(resolve, "image/png"));
    const file = new File([blob], "wifi-qr.png", { type: "image/png" });

    // Androidの共有メニューには「保存」がない場合があるため、直接保存する
    if (!isAndroid && navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return;
      } catch (error) {
        if (error.name === "AbortError") return; // 利用者が閉じた
        console.error(error);
      }
    }

    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  /* ---------- コピー ---------- */

  function showToast(text) {
    const toast = $("toast");
    toast.textContent = text;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.hidden = true;
    }, 2000);
  }

  async function copy(type) {
    const input = inputs[type];
    if (!input.value) {
      showToast("コピーする内容がありません");
      return false;
    }
    try {
      await navigator.clipboard.writeText(input.value);
    } catch {
      input.select();
      if (!document.execCommand("copy")) {
        showToast("コピーできません。長押しでコピーしてください");
        return false;
      }
    }
    showToast("コピーしました");
    return true;
  }

  /* ---------- オフライン対応 ---------- */

  function showOfflineStatus(text) {
    $("offline-status").textContent = text;
    $("offline-status").hidden = false;
  }

  async function prepareOffline() {
    if (!("serviceWorker" in navigator)) return;
    try {
      await navigator.serviceWorker.register("sw.js");
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise((resolve) => {
          navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true });
        });
      }
      showOfflineStatus("オフラインで使う準備をしています…");
      await getWorker(); // OCR本体と言語データを先に保存する

      // 実際に保存できた場合だけ、準備完了と表示する
      const cache = await caches.open("wifi-cdn-v2");
      const saved = (await cache.keys()).some(({ url }) => url.includes("tesseract.js-core"));
      if (saved) showOfflineStatus("オフラインでも使えます。");
      else $("offline-status").hidden = true;
    } catch (error) {
      console.error(error);
      $("offline-status").hidden = true;
    }
  }

  /* ---------- Wi-Fi設定への誘導 ---------- */

  function openWifiSettings() {
    // 画面が切り替わる前にコピーを始める
    const copying = inputs.password.value ? copy("password") : false;
    $("settings-copied").hidden = true;
    Promise.resolve(copying).then((copied) => {
      $("settings-copied").hidden = !copied;
    });

    const dialog = $("settings-dialog");
    if (!isAndroid) {
      dialog.showModal();
      return;
    }
    // 開けないブラウザが多いため、画面が切り替わらなければ手順を表示する
    let left = false;
    const markLeft = () => {
      left = true;
    };
    window.addEventListener("blur", markLeft, { once: true });
    document.addEventListener("visibilitychange", markLeft, { once: true });
    window.location.href = ANDROID_WIFI_INTENT;
    setTimeout(() => {
      window.removeEventListener("blur", markLeft);
      document.removeEventListener("visibilitychange", markLeft);
      if (!left && !dialog.open) dialog.showModal();
    }, 1500);
  }

  // 背景をタップしたらダイアログを閉じる
  function closeOnBackdrop(dialog) {
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
  }

  /* ---------- 初期化 ---------- */

  // iPadOSはMacと名乗るため、タッチ対応で判定する
  const isIos =
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.userAgent.includes("Mac") && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/.test(navigator.userAgent);

  // 端末に合わない手順を隠す(判別できない場合は両方表示)
  if (isIos || isAndroid) {
    document.querySelectorAll(`[data-os="${isIos ? "android" : "ios"}"]`).forEach((element) => {
      element.hidden = true;
    });
  }

  const camera = createCamera({ onCapture: useImage });

  $("camera-button").addEventListener("click", camera.open);
  if (isAndroid) $("save-qr-button").textContent = "QRコードを保存";
  // iPhoneは設定画面を開けないため、ボタン名を実際の動きに合わせる
  if (isIos) $("settings-button").textContent = "Wi-Fi設定の開き方を見る";

  $("camera-input").addEventListener("change", handleFile);
  $("library-input").addEventListener("change", handleFile);
  $("rescan-button").addEventListener("click", () => {
    scan({ area: selectedArea, keepExisting: true });
  });
  $("rotate-button").addEventListener("click", () => {
    rotateSource();
    resetResult();
    showPreview();
    scan();
  });
  ["security", "hidden-network"].forEach((id) => {
    $(id).addEventListener("change", renderQr);
  });
  $("save-qr-button").addEventListener("click", saveQr);
  Object.entries(inputs).forEach(([type, input]) => {
    input.addEventListener("input", () => updateOutputs(type));
  });
  document.querySelectorAll("[data-copy]").forEach((button) => {
    button.addEventListener("click", () => copy(button.dataset.copy));
  });
  setupSelection();
  const resetDialog = $("reset-dialog");
  $("reset-button").addEventListener("click", () => resetDialog.showModal());
  $("reset-cancel").addEventListener("click", () => resetDialog.close());
  $("reset-ok").addEventListener("click", () => {
    resetDialog.close();
    resetAll();
  });
  closeOnBackdrop(resetDialog); // キャンセル扱い
  closeOnBackdrop($("settings-dialog"));
  $("settings-button").addEventListener("click", openWifiSettings);
  $("settings-close").addEventListener("click", () => $("settings-dialog").close());
  $("up-button").addEventListener("click", () => moveSection(-1));
  $("down-button").addEventListener("click", () => moveSection(1));
  window.addEventListener("scroll", updateNav, { passive: true });
  window.addEventListener("resize", () => {
    drawSelection();
    updateNav();
  });
  // 画面の高さが変わったら、ボタンの状態を更新する
  new ResizeObserver(updateNav).observe(document.querySelector("main"));
  prepareOffline();

  // 日本語のWi-Fi名もQRコードにできるようにする
  if (window.qrcode) {
    qrcode.stringToBytes = (text) => [...new TextEncoder().encode(text)];
  }
})();
