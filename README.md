# かんたんwifi接続

写真やカメラで撮った画像からWi-Fi名とパスワードを読み取り(OCR)、接続を手伝うWebアプリです。
iPhone(Safari)と Android(Chrome)に対応しています。

## 構成

| ファイル | 内容 |
|---|---|
| `index.html` | 画面 |
| `style.css` | デザイン |
| `app.js` | 画像読み込み、OCR、QRコード、コピー、画面移動、リセット |
| `camera.js` | 枠ガイド付きのアプリ内カメラ |
| `sw.js` | オフライン対応(アプリと部品を端末に保存) |
| `ocr-worker.js` | OCRの処理を起動 |
| `parser.js` | 読み取った文字からWi-Fi名とパスワードを抽出 |
| `site.webmanifest` | ホーム画面追加用の設定 |
| `images/` | アイコン |
| `tests/` | 抽出処理のテスト(公開前に自動実行) |

## 公開方法(GitHub Pages)

1. リポジトリの **Settings → Pages** を開く
2. **Source** で「GitHub Actions」を選ぶ
3. `main` ブランチを更新すると、`.github/workflows/deploy.yml` が自動で公開する
   (**Actions** 画面の **Run workflow** から手動でも実行できる)
4. 公開先: <https://mudian520.github.io/wifi-connection/>

## テスト

Node.js 18以降で実行します。

```sh
node --test tests/*.test.js
```

`main` への反映時にも自動で実行され、失敗した場合は公開されません。

## 使用ライブラリ

- [Tesseract.js](https://github.com/naptha/tesseract.js) 7.0.0
- [jsQR](https://github.com/cozmo/jsQR) 1.4.0
- [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) 1.4.4

画像は端末内で処理され、外部に送信されません。
OCRのプログラムと言語データは、初回にCDNからダウンロードして端末に保存します。
保存後はオフラインでも使えます。
