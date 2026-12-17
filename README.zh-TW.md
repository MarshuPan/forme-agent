<p align="center">
  <img src="frontend/public/forme-logo.png" alt="forme" width="112" height="112">
</p>

<h1 align="center">forme</h1>

<p align="center"><strong>開源個人 AI 助理，記得你做過的決定，也會跟進還沒完成的事。</strong></p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <strong>繁體中文</strong> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<p align="center">
  <a href="#體驗工作台">體驗工作台</a> ·
  <a href="#使用命令列">使用命令列</a> ·
  <a href="docs/README.md">專案文件</a> ·
  <a href="LICENSE">MIT 授權</a>
</p>

**forme** 把同一個目標下的專案、對話和決策放在同一個工作區。你可以指派每週的任務給 Bot，逐次查看報告，再決定下次工作時要沿用哪些經驗。

Rust 執行環境、命令列工具和網頁工作台都能從原始碼建置。[原生安裝程式](docs/acceptance/installed-product-implementation-progress.md)仍在測試中。

## 體驗工作台

請先安裝 Git 和含 npm 的 Node.js 22.12 以上版本。預覽使用簡體中文介面，無須 API 金鑰。模型回覆和工具呼叫均為模擬，範例資料只存在記憶體中，重新啟動預覽伺服器就會重設。

```sh
git clone https://github.com/MarshuPan/forme-agent.git
cd forme-agent
npm --prefix frontend ci
npm --prefix frontend run build
node frontend/prototypes/goal-workbench/preview-server.mjs
```

開啟 [127.0.0.1:4210](http://127.0.0.1:4210/) 或終端機顯示的網址。如果連接埠已被占用，請在啟動伺服器前將環境變數 `FORME_PREVIEW_PORT` 設為 `0`，讓系統選用可用的連接埠。

以週刊選題為例，試著從檢討報告中找出還要查證的內容。

1. 進入 **自媒体工作室**（自媒體工作室）→ **选题编辑**（選題編輯）→ **活动**（活動）。
2. 展開 **示例 · 本周选题的依据是否充分？**。三個題目當中，有一個還缺少第一手來源。依序按 **摘录为候选**（擷取為候選）和 **提交候选**（送審）。
3. 到 **资料与记忆** → **记忆候选** 查看摘錄及來源。這筆記憶會先列為待審。

![工作室範例中有三個 Bot 角色和兩個專案，右側是與主腦的對話區](frontend/prototypes/goal-workbench/goal-1440-workspace.png)

## 用 forme 處理日常工作

- **安排[專案和 Bot](docs/acceptance/goal-workspaces.md)。** 為每個 Bot 設定職責、交付要求和工具使用上限。可以單獨指派任務，也可以直接在專案裡發起對話。
- **定期追蹤進度。** 安排單次或多次檢討，逐次查看報告，也可以取消後續排程。多個專案同時進行時，系統會依優先順序、截止日期和可用名額排程。
- **處理[文件和掃描檔](docs/acceptance/conversation-flow.md)。** 在瀏覽器中擷取 PDF、DOCX 和 XLSX 的文字，或在本機用 OCR 辨識圖片和掃描版 PDF 中的簡體中文與英文。只想分享摘錄時，傳送前請移除原始檔。
- **隨時調整任務。** 即時查看工具輸出、補充本次指示、將下一則訊息排入佇列，或停止執行。動作結果不明時，forme 會暫停並等候查證，避免重複執行。
- **審閱記憶。** 查看候選記憶的依據，拒絕不準確的內容，或撤回已採納的記憶。了解你的偏好不會讓 forme 取得額外權限。

**什麼時候會收到提醒？** 到了約定的檢討時間、工作區有變動，或某項檢查失敗時，forme 可以[主動建議下一步](docs/architecture/02-proactive-cognitive-kernel.md)。收件匣會集中顯示建議和待核准的操作。

工作台、命令列和排程器共用一套 [Rust 執行環境](docs/architecture/09-v1-core-brain-runtime-closure-architecture.md)，為同一位使用者保留一份事件紀錄。Bot 只能在獲准的範圍內使用記憶。每次核准只適用於特定計畫，執行前會再次檢查權限。

## 使用命令列

若要連接自己的模型，請在 Windows x64 上安裝 Python 3 啟動器（`py`）、rustup 和 MinGW-w64，確認終端機可以找到這些工具。在剛複製的儲存庫根目錄開啟 PowerShell 7.1 以上版本。使用相容於 Chat Completions 的服務，基底網址省略末尾的 `/chat/completions`。對話會傳送給模型服務供應商，可能產生費用。

```powershell
py -3 tools/build_resources.py check
cargo build --locked -p forme-cli --bin forme-cli

$env:FORME_OWNER_ID = 'demo-owner'
$env:FORME_MODEL_BASE_URL = Read-Host 'API 基底網址（視需要加上 /v1）'
$env:FORME_MODEL_NAME = Read-Host '模型 ID'
$env:FORME_MODEL_API_KEY = Read-Host 'API key' -MaskInput
try {
    .\target\debug\forme-cli.exe --embedded --session weekly '列出發布一篇訪談前要做的三項檢查。'
    .\target\debug\forme-cli.exe --embedded --session weekly '剛才的三項檢查中，應該先做哪一項？為什麼？'
} finally {
    Remove-Item Env:FORME_MODEL_API_KEY
}
```

兩次呼叫會沿用同一段對話。內嵌模式預設將歷程記錄儲存在 `.forme/`，請妥善保護這個目錄。若有常駐服務在執行，請為命令列工具使用獨立的資料庫。工具呼叫、多模型設定和備份方式請見[模型與資料管理手冊](docs/runbooks/v1-core-brain-data-and-evidence.md)。

## 文件與貢獻

[專案文件](docs/README.md)以簡體中文為主。建議先閱讀[架構契約](docs/architecture/canonical-contract.md)和[工程品質規範](docs/engineering/code-quality.md)，提出 Pull Request 前請遵循[儲存庫指南](AGENTS.md)。

[MIT 授權條款](LICENSE) · [第三方聲明](NOTICE)
