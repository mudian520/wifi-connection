(function () {
  "use strict";

  const MAX_IMAGE_SIDE = 2000;
  // 文字の大きさで認識結果が変わるため、2通りの大きさで読み取る
  const OCR_SIDES = [1000, 1600];
  const CONFUSABLE_GROUPS = ["0OoQD", "1lI|i", "5Ss", "8B", "2Zz", "6Gb", "9gq", "-_"];

  const $ = (id) => document.getElementById(id);
  const preview = $("preview");
  const selection = $("selection");
  const inputs = { ssid: $("ssid"), password: $("password") };

  let sourceCanvas = null; // 読み込んだ画像(向き調整後)
  let selectedArea = null; // 画像に対する割合 { x, y, width, height }
  let workerPromise = null;
  let busy = false;
  let toastTimer = 0;
  let ocrStep = ""; // 進行状況の表示用(例: 1/2)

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

  // 切り抜き・拡大・グレースケール化でOCRの精度を上げる
  function prepareForOcr(area, targetSide) {
    const { x, y, width, height } = area || { x: 0, y: 0, width: 1, height: 1 };
    const sw = Math.max(1, Math.round(width * sourceCanvas.width));
    const sh = Math.max(1, Math.round(height * sourceCanvas.height));
    const scale = Math.min(3, targetSide / Math.max(sw, sh));
    const margin = 20;

    const canvas = createCanvas(
      Math.round(sw * scale) + margin * 2,
      Math.round(sh * scale) + margin * 2
    );
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(
      sourceCanvas,
      Math.round(x * sourceCanvas.width),
      Math.round(y * sourceCanvas.height),
      sw,
      sh,
      margin,
      margin,
      canvas.width - margin * 2,
      canvas.height - margin * 2
    );

    const inner = context.getImageData(
      margin,
      margin,
      canvas.width - margin * 2,
      canvas.height - margin * 2
    );
    const pixels = inner.data;
    let total = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      const gray = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
      pixels[i] = pixels[i + 1] = pixels[i + 2] = gray;
      total += gray;
    }

    // 暗い背景に白文字の場合は反転する
    if (total / (pixels.length / 4) < 100) {
      for (let i = 0; i < pixels.length; i += 4) {
        pixels[i] = pixels[i + 1] = pixels[i + 2] = 255 - pixels[i];
      }
    }

    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.putImageData(inner, margin, margin);
    return canvas;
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
          logger: ({ status, progress }) => {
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
    ["camera-input", "library-input", "rotate-button"].forEach((id) => {
      $(id).disabled = value;
    });
    $("rescan-button").disabled = value || !selectedArea;
  }

  async function scan(area) {
    if (busy || !sourceCanvas) return;
    setBusy(true);
    setProgress("準備中…", 0);
    try {
      const worker = await getWorker();
      const texts = [];
      for (const [index, side] of OCR_SIDES.entries()) {
        ocrStep = `${index + 1}/${OCR_SIDES.length}`;
        const { data } = await worker.recognize(prepareForOcr(area, side));
        texts.push(data.text);
      }
      showResult(parseWifiText(...texts), Boolean(area));
      $("progress-area").hidden = true;
    } catch (error) {
      console.error(error);
      setProgress("読み取りに失敗しました。通信状態を確認して、もう一度お試しください。", 0);
    } finally {
      setBusy(false);
    }
  }

  async function handleFile(event) {
    const [file] = event.target.files;
    event.target.value = ""; // 同じ画像を選び直せるようにする
    if (!file) return;
    try {
      sourceCanvas = await loadImage(file);
    } catch (error) {
      console.error(error);
      showToast("この画像は読み込めませんでした");
      return;
    }
    resetResult();
    showPreview();
    await scan();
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
      const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = preview;
      Object.assign(selection.style, {
        left: `${offsetLeft + selectedArea.x * offsetWidth}px`,
        top: `${offsetTop + selectedArea.y * offsetHeight}px`,
        width: `${selectedArea.width * offsetWidth}px`,
        height: `${selectedArea.height * offsetHeight}px`,
      });
      selection.hidden = false;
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

    let message = "読み取れました。実物と見比べて確認してください。";
    if (!lines.length) {
      message = "文字が見つかりませんでした。明るい場所で、文字を大きく撮り直してください。";
    } else if (!inputs.ssid.value || !inputs.password.value) {
      message = "一部を判別できませんでした。下の「全ての行」から選ぶか、入力してください。";
    }
    document.querySelector("details").open =
      lines.length > 0 && (!ssid.length || !password.length);
    $("result-message").textContent = message;
    $("result-card").hidden = false;
    $("connect-card").hidden = false;
    renderCharacters();
    renderQr();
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
    $("save-qr-button").disabled = !ready;
    if (!ready) return;

    const passwordPart = password ? `P:${escapeWifi(password)};` : "";
    const qr = qrcode(0, "M");
    qr.addData(`WIFI:T:${security};S:${escapeWifi(ssid)};${passwordPart};`);
    qr.make();

    const cell = 10;
    const margin = cell * 4;
    const count = qr.getModuleCount();
    const canvas = $("qr");
    canvas.width = canvas.height = count * cell + margin * 2;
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
  }

  function updateOutputs(type) {
    if (type === "password") renderCharacters();
    renderQr();
  }

  async function saveQr() {
    const blob = await new Promise((resolve) => $("qr").toBlob(resolve, "image/png"));
    const file = new File([blob], "wifi-qr.png", { type: "image/png" });

    if (navigator.canShare?.({ files: [file] })) {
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
      return;
    }
    try {
      await navigator.clipboard.writeText(input.value);
    } catch {
      input.select();
      if (!document.execCommand("copy")) {
        showToast("コピーできません。長押しでコピーしてください");
        return;
      }
    }
    showToast("コピーしました");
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

  $("camera-input").addEventListener("change", handleFile);
  $("library-input").addEventListener("change", handleFile);
  $("rescan-button").addEventListener("click", () => scan(selectedArea));
  $("rotate-button").addEventListener("click", () => {
    rotateSource();
    showPreview();
    scan();
  });
  $("security").addEventListener("change", renderQr);
  $("save-qr-button").addEventListener("click", saveQr);
  Object.entries(inputs).forEach(([type, input]) => {
    input.addEventListener("input", () => updateOutputs(type));
  });
  document.querySelectorAll("[data-copy]").forEach((button) => {
    button.addEventListener("click", () => copy(button.dataset.copy));
  });
  setupSelection();

  // 日本語のWi-Fi名もQRコードにできるようにする
  if (window.qrcode) {
    qrcode.stringToBytes = (text) => [...new TextEncoder().encode(text)];
  }
})();
