<p align="center">
  <img src="frontend/public/forme-logo.png" alt="forme" width="112" height="112">
</p>

<h1 align="center">forme</h1>

<p align="center"><strong>An open-source personal AI agent that remembers decisions and follows up on unfinished work.</strong></p>

<p align="center">
  <strong>English</strong> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<p align="center">
  <a href="#try-the-workbench">Try the workbench</a> ·
  <a href="#run-the-cli">Run the CLI</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="LICENSE">MIT license</a>
</p>

**forme** keeps projects, conversations, and decisions together in a workspace. Give a bot a recurring assignment, review its reports, and decide what the agent should remember the next time it works on that goal.

The Rust runtime, CLI, and web workbench are available from source. [Native installers](docs/acceptance/installed-product-implementation-progress.md) are still being tested.

## Try the workbench

You need Git and Node.js 22.12 or later with npm. The preview simulates model replies and tool calls without an API key. Restarting the server resets the sample data.

```sh
git clone https://github.com/MarsAILabs/forme-agent.git
cd forme-agent
npm --prefix frontend ci
npm --prefix frontend run build
node frontend/prototypes/goal-workbench/preview-server.mjs
```

Open [127.0.0.1:4210](http://127.0.0.1:4210/) or the URL printed by the server. If that port is busy, set `FORME_PREVIEW_PORT` to `0` before starting the server to pick an available port.

The image below shows an English translation of the [Simplified Chinese interface](docs/assets/readme/workbench-zh-CN.png).

1. Open **Editorial Studio**, the first workspace card with three bots and two projects.
2. Under **Assignments**, select the only row, **Review pitches**. The conversation opens on the right.
3. Compare the two tool calls. The agent had approval to read the index (`read_index`), but the policy blocked sending the summary (`send_digest`).

![Editorial Studio with three bots, two projects, and a conversation showing which tool calls were allowed](docs/assets/readme/workbench-en.png)

## What you can do with forme

- **Organize [projects and bots](docs/acceptance/goal-workspaces.md).** Give each bot a role, a deliverable, and limits on tool use. Assign work to a bot or start a conversation directly in a project.
- **Follow up on a schedule.** Set a one-time or recurring review, inspect each report, and cancel future runs. The project queue accounts for priorities, deadlines, and available capacity.
- **Work with [documents and scans](docs/acceptance/conversation-flow.md).** Extract text from PDF, DOCX, and XLSX files in the browser. Run local OCR on images and scanned PDFs in English or Simplified Chinese. Remove originals before sending if you only want to share the excerpts.
- **Steer a running task.** Watch tool output, add instructions, queue the next message, or stop the run. If the outcome of an action is unknown, forme pauses for verification to avoid repeating it.
- **Review what forme learns.** Inspect the evidence behind a proposed memory, reject it, or retract a memory later. Learning your preferences never grants new permissions.

**What brings a project back to your attention?** When a commitment comes due, a workspace changes, or a check fails, forme can [suggest a next step](docs/architecture/02-proactive-cognitive-kernel.md). The inbox collects suggestions and requests for approval.

A single [Rust runtime](docs/architecture/09-v1-core-brain-runtime-closure-architecture.md) gives the workbench, CLI, and scheduler a shared event history for one owner. Bots use the same memory within their assigned scope. Each approval applies to a specific plan, and forme rechecks permissions before execution.

## Run the CLI

For a real conversation, open PowerShell 7.1+ in a fresh checkout on Windows x64. You need the Python 3 launcher (`py`), rustup, and MinGW-w64 on your `PATH`. Run from the repository root with a Chat Completions-compatible provider. Enter the base URL without `/chat/completions`. Your provider receives the conversation and may charge for requests.

```powershell
py -3 tools/build_resources.py check
cargo build --locked -p forme-cli --bin forme-cli

$env:FORME_OWNER_ID = 'demo-owner'
$env:FORME_MODEL_BASE_URL = Read-Host 'API base URL (include /v1 if required)'
$env:FORME_MODEL_NAME = Read-Host 'Model ID'
$env:FORME_MODEL_API_KEY = Read-Host 'API key' -MaskInput
try {
    .\target\debug\forme-cli.exe --embedded --session weekly 'List three checks before publishing an interview.'
    .\target\debug\forme-cli.exe --embedded --session weekly 'Which of those checks should I do first, and why?'
} finally {
    Remove-Item Env:FORME_MODEL_API_KEY
}
```

Both calls use the same session. Embedded mode stores its history in `.forme/` by default. Keep that directory private and use a separate store from any running service. See [model profiles and data management](docs/runbooks/v1-core-brain-data-and-evidence.md) for tool use, multiple models, and backups.

## Documentation and contributing

Most [project documentation](docs/README.md) is in Chinese. Start with the [architecture contract](docs/architecture/canonical-contract.md) and [engineering guide](docs/engineering/code-quality.md). Before opening a pull request, follow the [repository guidelines](AGENTS.md).

[MIT license](LICENSE) · [Third-party notices](NOTICE)
