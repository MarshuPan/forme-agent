# forme Harness 的基础组件选型与 Codex 设计参考

2026-12-15 · 工程选型调研。以下为选型时的基线和候选方案。实施回执见[对话流验收](../acceptance/conversation-flow.md)。本地开发版已接入 reqwest、eventsource-stream、eventsource-parser 与只读 xterm.js，具备运行中调整和下一轮排队能力。本地文件批量读取默认关闭。下文的原始对照记录保留选型时点。

## 复用边界

**forme 自己就是 Harness。** 从接收目标、调用模型、选择工具、审批和执行，到停止、恢复与验收，整个循环由同一套 forme 运行时推进。主脑、Bot 和项目共享这套能力。角色和工作区决定目标、可见资源与授权范围。

- **直接复用独立组件。** 通过公开 API 使用 HTTP、SSE、MCP、PTY、终端显示、文件搜索和差异计算等库。组件可以替换，forme 的会话、动作身份与历史仍然有效。
- **借鉴交互与故障处理。** 研究 Codex 如何展示流式正文、工具进度、审批和断线恢复，用 forme 已有的事件与安全视图实现同等体验。
- **保留执行控制权。** 不将 Codex CLI、App Server、封装 CLI 的 SDK 或其他完整 Agent 运行时作为执行后端。Bot 不启动外部编码循环，不维护外部会话映射。模型服务只返回模型输出或工具提议，动作由 forme 逐项治理。

先做所有工作区共用的实时对话、工具进度和终端显示，再用产研 Bot 验证文件检索、差异审阅、修改和测试。写作与知识库工作区也能复用检索和差异审阅。

本次对照了 [Codex 主线 f8081527][up]、[本机版本对应的 0.177.4 清单][rel] 和 forme 本地工作树。Codex 仓库采用 [Apache-2.0][license]。公开材料可以验证 Rust、CLI、TUI、SDK 和 App Server 的行为，不能据此认定桌面客户端使用任何特定 React 组件。

## 组件取舍

| 优先级 | Codex 实际使用 | forme 当前情况与建议 |
|---|---|---|
| 先做 | [Axum、Tokio][transport] | Gateway 已直接依赖这两项。复用 Axum 的 SSE 响应和 Tokio 的有界通知，把活动轮次改为持续推送。保留分页给历史、补缺和旧客户端。 |
| 先做 | [reqwest][http] 与 [eventsource-stream][sse] | 模型请求仍创建 curl 进程并自行拆 SSE。新传输先在 models 内对照验证代理、TLS、超时、取消和资源占用。SSE 库只解析传输帧，forme 保留供应商格式、工具参数拼接、用量和实际模型归属。 |
| 先做 | [portable-pty][pty] 与 [TUI 的 vtparse、Ratatui][tui] | 两边清单都有 portable-pty 0.9.0。保留现有进程管理和安装版原生隔离。Web 端单独试用 xterm.js 只读显示，普通工具结果继续用文本。 |
| 先做 | [对话和动作的生命周期][rpc]（行为参考） | 用 forme 自己的运行、审批和动作标识组织时间线，同一工具从提议到完成原位更新。Web 只消费 forme 的安全视图。 |
| 第二批 | 官方 Rust MCP SDK [rmcp][rmcp] | [能力发现](../../crates/capabilities/src/mcp.rs) 和 [工具执行](../../crates/execution/src/mcp.rs) 都在处理 JSON-RPC。先对照类型和协商，再评估替换传输。避免 SDK 自行启动绕过受管通道的进程。 |
| 第二批 | [similar、gix][git]、[diffy][tui] | 先做产研工作区可审阅的变更摘要和逐文件差异。已有统一 diff 就直接展示，只有本地重算才引入 similar。需要 Git 元数据时再按需启用 gix。写文件继续经过原动作审批。 |
| 按需 | [ignore、nucleo][search] 与 [notify][watch] | 分别处理忽略规则、模糊文件选择和变更通知。限定在获准的工作区范围，先做文件选择。监听只触发重新核实，不能凭一次文件通知直接推进项目。 |
| 随迁移落地 | [wiremock][api]、[schemars 与 ts-rs][schema] | 前者适合 HTTP 错误及服务商兼容测试。后两者在该版协议包中是开发依赖，可用于检查安全 DTO 漂移。先生成和比对测试产物，禁止把内部事件原样发布为 Web 接口。 |

**版本风险。** 上表是使用证据，版本选取还要独立审查。Codex 0.177.4 清单的 rmcp 固定为 3.6.0 和特定 Git 修订，调研时主线已切至 [3.12.1][rmcpver]。主线的 nucleo 固定 Git 修订，WebSocket、SQLx 等也有补丁。forme 没必要跟随整套锁文件、替换 rusqlite 单写者或移植 Rust TUI。上游协议包与多项 Codex 内部组件耦合，仅用于了解行为。

## 改造前的对话为什么像分批刷新

1. [模型入口](../../crates/models/src/transport.rs) 和 [流读取](../../crates/models/src/transport/streaming.rs) 已能逐帧读取公开正文。当前是 Chat Completions 语义。Codex 的 Responses 事件结构不能直接套用。替换 HTTP 库本身不会让页面即时刷新。
2. [Gateway](../../crates/gateway/src/server/runs.rs) 读取一页事件和当前预览，拼成一个字符串后结束响应。[Web 桥](../../crates/gateway/src/web/http/core.rs) 转发完整响应体。返回 SSE 类型只说明格式。
3. [Web 客户端](../../frontend/src/api/client.ts) 等待整段文本，[历史读取](../../frontend/src/conversation-history.ts) 再拆帧。[轮询逻辑](../../frontend/src/use-conversation-history.ts) 在有生成任务时按待处理数乘以 600 毫秒安排下一次读取。单个活动任务通常要等下一次刷新。该间隔不包含请求本身的耗时。
4. [工具步骤](../../frontend/src/turn-activity.ts) 已按动作身份归并，终端文本经过正则清洗并以 [pre](../../frontend/src/components/TurnFlow.tsx) 显示。它能去掉部分颜色控制码，但没有屏幕光标和覆盖语义。

### 推荐的第一轮改造

- 保持历史事件分页语义。单独协商活动订阅，防止旧客户端在长连接上一直等待正文结束。从 core 到签名 Web 桥再到客户端都要能增量交付。不要把轮询原封不动地移入 Web 服务。
- 已提交事件按当前 run 的 `stream_seq` 续读，以 `event_id` 核对重复。临时正文独立合并，允许跳过过期预览，不能推进事实游标。工具、停止、失败和换轮清空预览。最终回答以主脑已提交内容为准。
- 新事件通知只负责唤醒读取，订阅后按水位补齐。慢连接使用有界队列，跟不上时断开再补读。遇到缺口重取快照，不能丢失审批或终态。注销、权限变化、维护隔离和长连接超时需要重新验证，连接不得长期占用维护锁。
- 浏览器优先评估原生 EventSource。若需保留现有 HTTP 状态、Retry-After、主动中止和身份切换处理，可用 fetch 流配合 [eventsource-parser][jsparser]。两者择一。关闭页面只关订阅，用户点击停止才发取消命令。
- 终端先试 [@xterm/xterm][xterm]，仅在展开命令详情时加载，按动作身份接收通过授权和脱敏的新增输出。禁用输入、剪贴板联动、链接打开和标题联动，限制回滚缓冲。不要把已清洗的字符串交给终端，也不要每次刷新重放整段历史。控制序列不完整或输出截断要标识，已丢失的原文不能凭空恢复。

## 产研 Bot 如何在 forme 内修复一个失败测试

这条路径沿用 [现有模块分工](../architecture/03-foundation-architecture.md) 和 [单一运行时](../architecture/09-v1-core-brain-runtime-closure-architecture.md)。下表是改造与验收目标，候选组件尚未全部接入。

| 用户看到的过程 | forme 自己完成的工作 | 可复用部分 |
|---|---|---|
| 选择项目，要求修复测试 | 主脑确定目标、范围和验收条件。Harness 绑定会话与运行，按当前角色和权限解析可用工具。 | 现有工作区、能力注册与上下文装配 |
| 开始分析，定位文件 | models 调用已绑定的模型。loop 将工具提议交给 Harness 检查。只在获准目录内检索，读取必要片段并送回本轮。 | reqwest、eventsource-stream、ignore、nucleo |
| 查看拟修改的文件和差异 | forme 生成变更计划，按策略请求审批。执行前重查授权和文件基线，变更内容或范围改变时重新评估。 | similar 或 diffy 计算差异，授权仍由 policy 和 approval 判定 |
| 修改文件，运行测试 | execution 通过既有文件和命令后端执行获准动作。输出按动作归并，限制预算并脱敏。结果返回同一循环，由 forme 决定继续或停止。 | portable-pty 负责适用的终端进程，xterm.js 只负责显示 |
| 断开再回来，查看结果 | store 保存的事件与回执用于恢复。主脑比对实际变更、测试结果和目标，分别展示执行状态与验收结论。 | 现有事件回放与验证机制，Axum 和 Tokio 提供增量传输 |

### 从 Codex 借鉴的行为

- **动作有独立身份。** 运行内按 `stream_seq` 排序，动作按 `intent_id` 关联，审批按 `approval_id` 核实。同名命令交错时，输出仍归原步骤。界面不靠显示文本或相邻位置猜测归属。
- **临时进度和正式结果分开。** 回复预览、命令输出、计划和差异分别展示。模型提出工具调用不代表准许执行，命令退出也不代表任务验收通过。
- **断线和取消分开。** [上游续接说明][resume] 提到重连后可能先看到输出或完成通知。forme 发现缺口时按原运行游标补读，无法核实时保留待核实状态。用户取消走原控制路径，有副作用的动作不得因断线重复派发。

## 两组本地对照

所有样例均为自建数据。候选 npm 包安装在仓库外的临时目录，仅核对公开 API。两项是 Web 端补充候选，未发现足以判断 Codex 桌面端采用它们的证据。

| 输入 | 当前 forme 的步骤输出文本 | @xterm/headless 6.0.0 首行 |
|---|---|---|
| 进度覆盖 | `10%\r50%\r99%` | `99%` |
| 退格覆写 | `ab` | `b` |
| 设置窗口标题后输出 ok | `]0;build titleok` | `ok` |
| 绿色文字 | `ok` | `ok` |
| 先输出 first，跨块清行并写入 ok | `first\rok` | `ok` |

左列结果来自实际 `turnSteps`，右列由同一批原始分块写入 80 列终端并读取首行。尚未验证浏览器渲染、滚动、长输出性能或 Windows 原生 PTY。

第二组用 `eventsource-parser 4.1.3` 和流式 UTF-8 解码读取 184 字节的自建流。按每块 1 到 184 字节逐档测试，均得到一条事实和一条中文预览。混合换行、心跳、多行 data 和尾部未结束帧均符合预期。另测 16 字符缓冲上限，超限报告错误。该样例只检查拆帧，未覆盖真实网络和身份续期。

## 验收顺序

1. **实时性。** 用可控延迟的服务商响应，证明第一段正文和第一段命令输出都在响应结束前到达页面。记录从 core 收到首段到页面显示的耗时、每轮请求数与字节数。确认停止后无迟到预览，刷新后只有一份正式回答。
2. **连续性。** 覆盖断线、重复和乱序、长时间等待审批、切换工作区、注销、慢消费者和维护隔离。恢复后不得漏审批、串会话或重新执行。对照 [Web 接入规范](../prd/25-bootstrap-auth-and-web-access.md) 和 [工作台规范](../prd/26-web-workbench.md)。
3. **工具和终端。** 两个同名动作交错输出仍各自归位。覆盖中文宽字符、分块控制序列、输出截断与敏感信息遮蔽。只读终端不能向进程回写。MCP 更换实现前验证 8 MiB 帧上限、绝对期限、取消、受管发现和结果未知的处理。
4. **独立运行。** 在未安装 Codex、无其配置和凭据的环境中，只配置 forme 自己的模型与工具。用隔离项目验证定位、变更审阅、受管写入、测试和验收。再覆盖拒绝写入、中断和重连，确认无越权修改、无重复动作，原运行可追溯。

依赖进入产品前按 [原创性规范](../prd/17-originality-compliance.md) 与 [依赖台账](../compliance/third-party-dependencies.md) 审查来源、精确版本、许可、复制风险和 NOTICE。调研只取公开行为，未导入 Codex 源码、生成的协议文件或第三方样例。

[up]: https://github.com/openai/codex/blob/f80815276939fe3b81945deff0cda4fac7108ef5/codex-rs/Cargo.toml
[license]: https://github.com/openai/codex/blob/f80815276939fe3b81945deff0cda4fac7108ef5/LICENSE
[transport]: https://github.com/openai/codex/blob/f80815276939fe3b81945deff0cda4fac7108ef5/codex-rs/app-server-transport/Cargo.toml
[http]: https://github.com/openai/codex/blob/f80815276939fe3b81945deff0cda4fac7108ef5/codex-rs/http-client/Cargo.toml#L17
[sse]: https://github.com/openai/codex/blob/f80815276939fe3b81945deff0cda4fac7108ef5/codex-rs/codex-api/src/sse/responses.rs#L639
[pty]: https://github.com/openai/codex/blob/f80815276939fe3b81945deff0cda4fac7108ef5/codex-rs/utils/pty/Cargo.toml
[tui]: https://github.com/openai/codex/blob/f80815276939fe3b81945deff0cda4fac7108ef5/codex-rs/tui/Cargo.toml
[rpc]: https://github.com/openai/codex/blob/f80815276939fe3b81945deff0cda4fac7108ef5/codex-rs/app-server-protocol/src/protocol/common.rs#L2197
[rmcp]: https://github.com/openai/codex/blob/f80815276939fe3b81945deff0cda4fac7108ef5/codex-rs/rmcp-client/Cargo.toml#L37
[git]: https://github.com/openai/codex/blob/f80815276939fe3b81945deff0cda4fac7108ef5/codex-rs/git-utils/Cargo.toml
[search]: https://github.com/openai/codex/blob/f80815276939fe3b81945deff0cda4fac7108ef5/codex-rs/file-search/Cargo.toml
[watch]: https://github.com/openai/codex/blob/f80815276939fe3b81945deff0cda4fac7108ef5/codex-rs/file-watcher/Cargo.toml
[api]: https://github.com/openai/codex/blob/f80815276939fe3b81945deff0cda4fac7108ef5/codex-rs/codex-api/Cargo.toml
[schema]: https://github.com/openai/codex/blob/f80815276939fe3b81945deff0cda4fac7108ef5/codex-rs/app-server-protocol/Cargo.toml#L47
[resume]: https://github.com/openai/codex/blob/f80815276939fe3b81945deff0cda4fac7108ef5/codex-rs/app-server/README.md#L57
[rel]: https://github.com/openai/codex/blob/50c90d2e9294930c2a5ee77eb106498f1e2a096e/codex-rs/Cargo.toml#L496
[rmcpver]: https://github.com/modelcontextprotocol/rust-sdk/blob/f68d901718a0df0d05ac8d205bc883d93f09aa3e/Cargo.toml#L14
[xterm]: https://github.com/xtermjs/xterm.js
[jsparser]: https://github.com/rexxars/eventsource-parser
