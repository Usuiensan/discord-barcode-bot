# 伊豆旅行 画像読み取り

スマホでバーコード・レシートを読み取り、Discord転載用のレシート風テキストを生成する小さなWebアプリ。台帳集計と登録票印刷キューは裏側に残っている。

- `server.mjs`: フォーム配信、台帳（JSON、atomic保存）、JAN照会（`src/janLookup.js`再利用）、印刷キュー
- `form.html`: カメラバーコード連続読み取り（BarcodeDetector、無ければZXing。iOS Chrome等でカメラ映像が使えない場合はバーコード写真からデコード）、レシート写真のAI認識（店名・合計・明細。失敗時はブラウザ内Tesseract.jsへフォールバック）、レシート風テキスト生成＋コピー。名前・種別・プール・金額・店名・内容・備考の入力欄は無い
- レシートAI認識: `POST /<secret>/api/receipt-ai` が画像をVM102の中継サービスへ転送し、Gemini visionで構造化抽出する。GeminiキーはVM102の既存envに留まり複製しない。写真は保存しない。既存バーコード明細がある場合、AI明細は置き換え／追加／使わないを選ぶ候補として表示する
- `poller.mjs`: Android（Termux）想定の印刷ポーラー。キューをclaimしてePOS-Print/TCP9100へ送信しackする。結果不明のジョブは自動再印刷しない

## 環境変数
- `IZU_LEDGER_PATH_SECRET`（必須）: 長いURLの秘密文字列。フォームとAPIは `/<secret>/` 配下のみで、ルートや誤パスは404。パスコード画面は無い
- `IZU_LEDGER_SHEET_TOKEN`（必須）: スプシ照会専用トークン。`GET /sheet/<token>/jan.csv?code=<JAN>` が商品名,単価のCSV1行を返す（IMPORTDATA用）。アプリURLとは別なので、共有スプシに見えてもアプリには入れない
- `IZU_LEDGER_POLLER_TOKEN`（必須）: ポーラー専用トークン
- `IZU_LEDGER_DATA_DIR`: 台帳・写真の保存先（既定 `/opt/izu-ledger-data`）
- `IZU_LEDGER_PORT`: 既定 8790
- `IZU_LEDGER_NAMES`: 名前リスト（カンマ区切り、未指定は名簿の確定＋検討者）
- `IZU_LEDGER_BOT_ENV`: JAN照会APIキーを読むbotの.env（既定 `/opt/discord-barcode-bot/.env`、値は出力しない）
- `IZU_AI_RELAY_URL` / `IZU_AI_RELAY_TOKEN`: VM102レシートAI中継のURLと共有トークン（未設定ならAI認識は503で、フォームはTesseractへフォールバック）

## 現地運用
Androidスマホのテザリングにプリンター（UB-R04）を接続し、スマホで
`IZU_LEDGER_URL=https://izu.usuiensan.dev IZU_LEDGER_POLLER_TOKEN=... PRINTER_HOST=<プリンターIP> PRINTER_MODE=epos node poller.mjs`
を常駐させる。帰宅後はUB-R04のSSIDを自宅用に戻す。

## スプシ連携
伊豆スプシの「JAN照会」シートで、A列にJAN番号（文字列書式）を入れると
B列の `=IMPORTDATA("https://izu.usuiensan.dev/sheet/<token>/jan.csv?code="&A2)`
が商品名・単価を引く。個数（D列）を入れると小計・合計も出る。
