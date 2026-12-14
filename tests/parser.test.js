/* parser.js(読み取り結果の抽出処理)のテスト。実行方法: node --test tests/*.test.js */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { parseWifiText, parseWifiQr } = require("../parser.js");

// 抽出結果を、値だけの一覧にする
function extract(...texts) {
  const { ssid, password } = parseWifiText(...texts);
  return {
    ssid: ssid.map((item) => item.value),
    password: password.map((item) => item.value),
  };
}

/* ---------- 文字認識の結果 ---------- */

const TEXT_CASES = [
  {
    name: "日本語ラベル",
    text: "ネットワーク名(SSID) aterm-1a2b3c-g\n暗号化キー      7f3k9QzP2mXw8",
    ssid: ["aterm-1a2b3c-g"],
    password: ["7f3k9QzP2mXw8"],
  },
  {
    name: "日本語の文字間に空白が入る",
    text: "ネッ トワ ー ク 名 (SSID) aterm-1a\n暗号 化 キー 7f3k",
    ssid: ["aterm-1a"],
    password: ["7f3k"],
  },
  {
    name: "2.4GHzと5GHzの2つのWi-Fi名",
    text: "SSID(2.4GHz)  Buffalo-G-4A2C\nSSID(5GHz)  Buffalo-A-4A2C\nKEY  x8kd4s7nm3pty",
    ssid: ["Buffalo-G-4A2C", "Buffalo-A-4A2C"],
    password: ["x8kd4s7nm3pty"],
  },
  {
    name: "Wi-Fi名とパスワードの表記",
    text: "Wi-Fi名  Cafe_Guest\nパスワード  coffee2026!",
    ssid: ["Cafe_Guest"],
    password: ["coffee2026!"],
  },
  {
    name: "全角文字と、次の行にある値",
    text: "SSID：ＡＢＣ\nパスワード\n12345678",
    ssid: ["ABC"],
    password: ["12345678"],
  },
  {
    name: "1行に2つの項目",
    text: "SSID: home PASS: abc12345",
    ssid: ["home"],
    password: ["abc12345"],
  },
  {
    name: "値に含まれるkeyはラベルにしない",
    text: "SSID: monkey-net\nPassword: donkey123",
    ssid: ["monkey-net"],
    password: ["donkey123"],
  },
  {
    name: "管理者パスワードは対象外",
    text: "管理者パスワード admin\nWPA KEY: zzz99999",
    ssid: [],
    password: ["zzz99999"],
  },
  {
    name: "ラベル後の暗号方式の表記は除く",
    text: "暗号化キー(AES) 1234abcd",
    ssid: [],
    password: ["1234abcd"],
  },
  {
    name: "Wi-Fi名の記号の前後の空白を詰める",
    text: "SSID: aterm- 1a2b - g",
    ssid: ["aterm-1a2b-g"],
    password: [],
  },
  {
    name: "行末の改行マークを読み取った記号を除く",
    text: "SSID : TEST-SSID--\nパスワード : 12345678 -",
    ssid: ["TEST-SSID"],
    password: ["12345678"],
  },
  {
    name: "ラベルがない",
    text: "ルーターの取扱説明書",
    ssid: [],
    password: [],
  },
];

for (const { name, text, ssid, password } of TEXT_CASES) {
  test(`文字抽出: ${name}`, () => {
    assert.deepEqual(extract(text), { ssid, password });
  });
}

test("文字抽出: 別の読み取り結果の行を、値として扱わない", () => {
  assert.deepEqual(extract("SSID: abc\nパスワード", "xxxxxxxx\nSSID: abc").password, []);
});

test("文字抽出: 半角だけの候補を先頭にする", () => {
  assert.deepEqual(extract("KEY: abc†123", "KEY: abcf123").password, ["abcf123", "abc†123"]);
});

/* ---------- QRコードの内容 ---------- */

test("QR: Wi-Fi名、パスワード、暗号化方式を取り出す", () => {
  assert.deepEqual(parseWifiQr("WIFI:T:WPA;S:home;P:abc12345;;"), {
    ssid: "home",
    password: "abc12345",
    security: "WPA",
    hidden: false,
  });
});

test("QR: エスケープされた記号と日本語", () => {
  const result = parseWifiQr('WIFI:T:WPA;S:自宅\\;A;P:p\\:a\\,s\\\\s\\"w;;');
  assert.equal(result.ssid, "自宅;A");
  assert.equal(result.password, 'p:a,s\\s"w');
});

test("QR: 非公開ネットワーク", () => {
  assert.equal(parseWifiQr("WIFI:T:WPA;S:a;P:b;H:true;;").hidden, true);
});

test("QR: パスワードなしとWEP", () => {
  assert.equal(parseWifiQr("WIFI:T:nopass;S:free;;").security, "nopass");
  assert.equal(parseWifiQr("WIFI:T:WEP;S:old;P:abcde;;").security, "WEP");
});

test("QR: Wi-Fi用でない内容は対象外", () => {
  assert.equal(parseWifiQr("https://example.com/"), null);
  assert.equal(parseWifiQr("WIFI:T:WPA;P:abc;;"), null);
});
