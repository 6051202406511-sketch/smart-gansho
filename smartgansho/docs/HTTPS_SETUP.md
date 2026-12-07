# スマホ連携用：ローカル HTTPS 証明書の作成・登録手順（初回1回のみ）

学校用のスマホ・タブレットから警告画面なしで安全にライブカメラ撮影をするための設定手順です。
（※ 秘密鍵 `certs/` は `.gitignore` により GitHub にはアップロードされません）

## 1. 親PC（サーバーを動かすWindows PC）での準備
1. `mkcert` を導入します（PowerShell で以下を実行）。
   ```powershell
   winget install FiloSottile.mkcert
   ```
2. PCにローカルCA（証明書の発行元）を登録します。
   ```powershell
   mkcert -install
   ```
3. `smartgansho` フォルダの中に `certs` フォルダを作り、親PCの IPアドレス（例：`192.168.1.50`）を含めて証明書を作成します。
   ※ 親PCの IPアドレスは `ipconfig` コマンドで確認できます（校内で固定IPにしておくと毎回作り直さずに済みます）。
   ```powershell
   mkdir certs
   mkcert -cert-file certs\cert.pem -key-file certs\key.pem localhost 127.0.0.1 192.168.1.50
   ```
4. 以降は **`start_windows_lan.bat`** をダブルクリックすると自動で `https://` で起動します。

## 2. 学校用スマホ・タブレットへの登録（端末ごとに最初の1回だけ）
1. 親PCで以下を実行して `rootCA.pem` の場所を確認し、この `rootCA.pem` だけをUSBや校内共有等で撮影用端末へ渡します（※秘密鍵 `rootCA-key.pem` は絶対に渡さないこと）。
   ```powershell
   mkcert -CAROOT
   ```
2. **iPhone / iPad の場合**：
   - `rootCA.pem` を開いてプロファイルをダウンロード → [設定] → [プロファイルがダウンロードされました] → [インストール]。
   - さらに **[設定] → [一般] → [情報] → [証明書信頼設定]** でルート証明書のスイッチを **ON** にします。
3. **Android の場合**：
   - [設定] → [セキュリティ（または暗号化と認証情報）] → [証明書のインストール] → [CA証明書] から `rootCA.pem` を選択してインストールします。

これで QRコード を読み取った瞬間、警告なしで安全な鍵マーク付き HTTPS で撮影専用画面が開きます！
