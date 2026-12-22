# UG 茶日常｜線上點餐

飲品點餐展示頁與 Node.js 訂單 Email 服務。顧客結帳時填寫 Email，系統會寄出顧客確認信，並將訂單內容寄到店家通知信箱。

## 本機啟動

需要 Node.js 20 或更新版本。

```powershell
npm install
$env:SMTP_USER = "你的 Gmail 地址"
$env:SMTP_APP_PASSWORD = "Google 應用程式密碼"
$env:ORDER_NOTIFY_EMAIL = "接收訂單通知的信箱"
npm start
```

開啟 `http://localhost:3000`。`ORDER_NOTIFY_EMAIL` 可與 `SMTP_USER` 相同。應用程式密碼只由伺服器讀取；請使用主機的環境變數／Secrets 設定，不要放進網頁程式或 GitHub。

## 部署

此專案需要支援 Node.js 的 Web Service，不能只用 GitHub Pages 靜態託管，因為寄信 API 必須在伺服器上執行。從 GitHub 部署時，Build Command 使用 `npm install`，Start Command 使用 `npm start`，並在主機的環境變數設定中填入：

本專案附有 `render.yaml`。在 Render 選擇 **New → Blueprint** 並連結此 GitHub 儲存庫，即可建立 Web Service；首次部署時，Render 會要求填入寄件帳號和 SMTP 密碼。

- `SMTP_USER`：寄件 Gmail 地址
- `SMTP_APP_PASSWORD`：Google 應用程式密碼
- `ORDER_NOTIFY_EMAIL`：店家收到訂單通知的信箱（省略時寄到 `SMTP_USER`，即同時寄一份到寄件信箱）
- `SMTP_HOST`：預設 `smtp.gmail.com`
- `SMTP_PORT`：預設 `465`

訂單金額會在伺服器端按菜單重新計算。寄信尚未完成時，頁面會保留購物車並提示重試。線上付款尚未串接。
