# かんたんwifi接続

写真やカメラで撮った画像からWi-Fi名とパスワードを読み取り(OCR)、接続を手伝うWebアプリです。
iPhone(Safari)と Android(Chrome)に対応しています。

## 構成

| ファイル | 内容 |
|---|---|
| `index.html` | 画面 |
| `style.css` | デザイン |
| `app.js` | 画像読み込み、OCR、コピー、QRコード |
| `parser.js` | 読み取った文字からWi-Fi名とパスワードを抽出 |
| `site.webmanifest` | ホーム画面追加用の設定 |
| `images/` | アイコン |

## 公開方法(GitHub Pages)

1. リポジトリの **Settings → Pages** を開く
2. **Source** で「Deploy from a branch」を選ぶ
3. **Branch** で `main` と `/ (root)` を選び、**Save** を押す
4. 数分後、<https://mudian520.github.io/wifi-connection/> で開けます

## 使用ライブラリ

- [Tesseract.js](https://github.com/naptha/tesseract.js) 5.1.1
- [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) 1.4.4

画像は端末内で処理され、外部に送信されません。
OCRのプログラムと言語データは、初回にCDNからダウンロードします。
