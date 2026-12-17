<p align="center">
  <img src="frontend/public/forme-logo.png" alt="forme" width="112" height="112">
</p>

<h1 align="center">forme</h1>

<p align="center"><strong>开源个人 AI 助手，记得你做过的决定，也会跟进没做完的事。</strong></p>

<p align="center">
  <a href="README.md">English</a> ·
  <strong>简体中文</strong> ·
  <a href="README.zh-TW.md">繁體中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<p align="center">
  <a href="#体验工作台">体验工作台</a> ·
  <a href="#运行命令行">运行命令行</a> ·
  <a href="docs/README.md">项目文档</a> ·
  <a href="LICENSE">MIT 许可</a>
</p>

**forme** 把同一目标下的项目、对话和决定放在一个工作区里。你可以给 Bot 安排每周要做的事，查看它每次交回的报告，再决定哪些经验值得留到下次用。

Rust 运行时、命令行和 Web 工作台均可从源码运行。[原生安装包](docs/acceptance/installed-product-implementation-progress.md)仍在验证中。

## 体验工作台

准备好 Git 和带 npm 的 Node.js 22.12 或更高版本。预览使用中文界面，无需 API 密钥。模型回复和工具调用均为模拟，示例数据只保存在内存里，重启预览服务即可重置。

```sh
git clone https://github.com/MarshuPan/forme-agent.git
cd forme-agent
npm --prefix frontend ci
npm --prefix frontend run build
node frontend/prototypes/goal-workbench/preview-server.mjs
```

打开 [127.0.0.1:4210](http://127.0.0.1:4210/) 或终端输出的地址。如果端口已被占用，启动服务前把环境变量 `FORME_PREVIEW_PORT` 设为 `0`，让系统分配可用端口。

以周刊选题为例，试着从复盘报告里留下一条值得跟进的线索。

1. 进入 **自媒体工作室** → **选题编辑** → **活动**。
2. 展开报告 **示例 · 本周选题的依据是否充分？**，可以看到三个选题中有一个还缺一手出处。点击 **摘录为候选**，再点 **提交候选**。
3. 打开 **资料与记忆** → **记忆候选**，查看摘录和来源。这条记录会先留在待审列表里。

![示例工作室里有三位 Bot 和两个项目，右侧可以随时与主脑讨论](frontend/prototypes/goal-workbench/goal-1440-workspace.png)

## 用 forme 推进日常工作

- **组织[项目和 Bot](docs/acceptance/goal-workspaces.md)。** 给每个 Bot 定义职责、交付要求和工具使用上限。可以单独交办，也可以直接在项目里发起对话。
- **定期跟进。** 安排单次或多次复盘，逐次查看报告，也可以取消后续安排。多个项目一起推进时，队列会考虑优先级、截止时间和可用名额。
- **处理[文档和扫描件](docs/acceptance/conversation-flow.md)。** 浏览器可提取 PDF、DOCX 和 XLSX 的文字，也能在本机识别图片及扫描版 PDF 中的简体中文和英文。只想分享摘录时，发送前移除原件即可。
- **随时调整任务。** 查看实时工具输出，补充本轮要求、排队发送下一条消息，或停止运行。动作结果不明时，forme 会暂停并等待核实，避免重复执行。
- **审阅记忆。** 查看候选记忆的依据，拒绝不准确的内容，或撤回已采纳的记忆。了解你的偏好不会让 forme 获得额外权限。

**什么时候会收到提醒？** 到了约定的复盘时间、工作区发生变化，或某项检查失败时，forme 可以[主动建议下一步](docs/architecture/02-proactive-cognitive-kernel.md)。收件箱会集中显示建议和待审批的操作。

工作台、命令行和调度器共用一套 [Rust 运行时](docs/architecture/09-v1-core-brain-runtime-closure-architecture.md)，为同一位用户保留一份事件历史。Bot 只能在分配的范围内使用记忆。每次审批都对应具体计划，执行前会再次核对权限。

## 运行命令行

要接入自己的模型，请在 Windows x64 上安装 Python 3 启动器（`py`）、rustup 和 MinGW-w64，确保终端能找到它们。在新克隆的仓库根目录打开 PowerShell 7.1 或更高版本。使用兼容 Chat Completions 的服务，基础地址省略末尾的 `/chat/completions`。对话会发送给模型服务商，可能产生费用。

```powershell
py -3 tools/build_resources.py check
cargo build --locked -p forme-cli --bin forme-cli

$env:FORME_OWNER_ID = 'demo-owner'
$env:FORME_MODEL_BASE_URL = Read-Host 'API 基础地址（按需包含 /v1）'
$env:FORME_MODEL_NAME = Read-Host '模型 ID'
$env:FORME_MODEL_API_KEY = Read-Host 'API key' -MaskInput
try {
    .\target\debug\forme-cli.exe --embedded --session weekly '列出发布一篇访谈前要做的三项检查。'
    .\target\debug\forme-cli.exe --embedded --session weekly '刚才的三项检查中，应该先做哪一项？为什么？'
} finally {
    Remove-Item Env:FORME_MODEL_API_KEY
}
```

两次调用使用同一个会话。嵌入模式默认把历史记录保存在 `.forme/`，请勿公开此目录。若已运行常驻服务，请为命令行使用独立的数据库。工具调用、多模型和备份配置见[模型与数据管理手册](docs/runbooks/v1-core-brain-data-and-evidence.md)。

## 文档与贡献

[项目文档](docs/README.md)以中文为主。建议先读[架构契约](docs/architecture/canonical-contract.md)和[工程质量规范](docs/engineering/code-quality.md)，提交拉取请求前请遵循[仓库指引](AGENTS.md)。

[MIT 许可证](LICENSE) · [第三方声明](NOTICE)
