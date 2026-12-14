/* OCR結果の文字列から Wi-Fi名とパスワードの候補を取り出す */
(function (root) {
  "use strict";

  // OCRは日本語の文字間に空白を入れることがあるため、\s* を許可する
  const spaced = (word) => [...word].join("\\s*");

  const JAPANESE_LABELS = {
    ssid: ["ネットワーク名", "アクセスポイント名", "Wi-Fi名", "WiFi名", "無線LAN名"],
    password: [
      "パスワード",
      "暗号化キー",
      "暗号キー",
      "セキュリティキー",
      "ネットワークキー",
      "事前共有キー",
    ],
  };

  // 英語のラベルは、値の一部(例: monkey)と区別するため前後を確認する
  const ENGLISH_LABELS = {
    ssid: "E?SSID|Network\\s*Name",
    password: "Pass\\s*word|Pass\\s*phrase|Encryption\\s*Key|(?:WPA\\s*)?KEY|PASS|PW",
  };

  const LABEL_PATTERN = new RegExp(
    ["ssid", "password"]
      .map((type) => {
        const japanese = JAPANESE_LABELS[type].map(spaced).join("|");
        const english = `(?<![A-Za-z0-9_-])(?:${ENGLISH_LABELS[type]})(?![A-Za-z0-9_-])`;
        return `(?<${type}>${japanese}|${english})`;
      })
      .join("|"),
    "gi"
  );

  // ルーター管理画面用のパスワードは対象外
  const ADMIN_PREFIX = new RegExp(
    `(?:${["管理者?", "ログイン", "本体", "設定画面"].map(spaced).join("|")})[\\sの用]*$`
  );

  const BAND_PATTERN = /(2\.4|5|6)\s*G\s*Hz/i;

  function cleanValue(text) {
    return text
      // 文書の改行マーク(↵)などを読み取った、末尾の記号を除く
      .replace(/(?:\s+[-—–=:・_]+|-{2,}|[<←↵⏎—]+)\s*$/, "")
      .replace(/^(?:\s|[:=|>\]】)\-・.,]|[([【][^)\]】]*(?:GHz|SSID|KEY|キー|WPA|AES|TKIP)[^)\]】]*[)\]】])+/gi, "")
      .replace(/[\s([【|:]+$/, "")
      .trim();
  }

  // 値の前後に付く説明を除き、項目ごとに整える
  function finishValue(type, value) {
    // ルーターのパスワードに空白は通常含まれないため取り除く
    if (type === "password") return value.replace(/\s+/g, "");
    // Wi-Fi名の「-」「_」の前後の空白は読み取り時の誤りとみなす
    return value.replace(/\s*([-_])\s*/g, "$1");
  }

  function findLabels(line) {
    return [...line.matchAll(LABEL_PATTERN)]
      .map((match) => ({
        type: match.groups.ssid ? "ssid" : "password",
        start: match.index,
        end: match.index + match[0].length,
      }))
      .filter((label) => !ADMIN_PREFIX.test(line.slice(0, label.start)));
  }

  const toLines = (text) =>
    text
      .normalize("NFKC")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

  // texts: 同じ画像を読み取った結果の一覧
  function parseWifiText(...texts) {
    const pages = texts.map(toLines);
    const result = { ssid: [], password: [], lines: [...new Set(pages.flat())] };

    const add = (type, raw, band) => {
      const value = finishValue(type, raw);
      if (value && !result[type].some((item) => item.value === value)) {
        result[type].push({ value, band });
      }
    };

    const readLine = (line, index, lines) => {
      const labels = findLabels(line);
      const band = line.match(BAND_PATTERN)?.[1];

      labels.forEach((label, i) => {
        const next = labels[i + 1];
        let value = cleanValue(line.slice(label.end, next?.start));

        // 値が同じ行になければ、次の行を値とみなす
        const following = lines[index + 1];
        if (!value && !next && following && !findLabels(following).length) {
          value = cleanValue(following);
        }
        add(label.type, value, band ? `${band}GHz` : "");
      });
    };
    pages.forEach((lines) => lines.forEach(readLine));

    // 半角英数字・記号だけの候補を先頭にする
    const isUnusual = ({ value }) => Number(!/^[ -~]+$/.test(value));
    [result.ssid, result.password].forEach((items) => {
      items.sort((a, b) => isUnusual(a) - isUnusual(b));
    });

    return result;
  }

  // Wi-Fi用QRコードの内容(WIFI:T:WPA;S:名前;P:パスワード;;)を解析する
  function parseWifiQr(text) {
    if (!/^WIFI:/i.test(text)) return null;

    const fields = {};
    // 「\;」のようにエスケープされた区切り文字は値の一部
    for (const [, key, raw] of text.slice(5).matchAll(/([A-Za-z]+):((?:\\.|[^\\;])*);?/g)) {
      const quoted = /^".*"$/.test(raw);
      fields[key.toUpperCase()] = (quoted ? raw.slice(1, -1) : raw).replace(/\\(.)/g, "$1");
    }
    if (!fields.S) return null;

    const password = fields.P ?? "";
    const type = (fields.T ?? "").toUpperCase();
    let security = "WPA";
    if (type === "WEP") security = "WEP";
    else if (type === "NOPASS" || !password) security = "nopass";

    const hidden = (fields.H ?? "").toLowerCase() === "true";

    return { ssid: fields.S, password, security, hidden };
  }

  root.parseWifiText = parseWifiText;
  root.parseWifiQr = parseWifiQr;
})(typeof module === "object" ? module.exports : window);
