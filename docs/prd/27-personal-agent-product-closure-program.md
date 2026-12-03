# Personal Agent 产品闭合 Program PRD

状态：实施基线草案，承接现有产品化范围  
日期：2026-11-30

本文档把 requirements/17–18、canonical-contract.md §29、architecture/10、prd/24–26 和 IP01–IP24 组织成一条可执行的产品闭合计划。它不创建 M6、不创建第二个大脑、不改变 18-crate 图、single authority、既有治理不变量或前 97 个脑事件的严格前缀。

## 1. 阶段目标

阶段完成时，用户可以在受支持的 Windows 机器上完成正式安装、唯一 Owner 认领、模型配置、BrainReady、浏览器对话、文件和工具审批、后台长任务、断线恢复、项目监管、认知处理、备份恢复、升级、回滚和卸载。每一项都要由正式安装包、真实身份、真实 Provider、真实 OS 服务和可审计证据证明。

完成定义如下：

- 当前 HEAD 经过 clean-tree 的格式、check、test、strict Clippy、代码质量和合规门。
- 当前 HEAD 重新生成并独立验证 core、M5 和产品 release receipt。
- Windows 首发平台完整取得 IP01–IP24。
- 至少一条真实 Provider 路径完成配置、对话、工具、审批、后台运行和恢复。
- worker、权限隔离、服务身份、桌面 helper、备份密钥和 Web 五面均有安装后证据。
- 失败、Unknown、过期、冲突、越权和回滚保留原命令与审计记录。
- 长期价值指标开始采集，且与技术验收分开记录。

组件测试、开发服务器、受控模型、旧 receipt、跨编译、截图和类型存在不能单独关闭完成定义。

## 2. 现状和证据等级

核心内核已经具备 ProductionRuntime、事件单写者、Harness-first、执行前策略复查、审批计划摘要绑定、候选先于稳定认知、撤销和派生失效。Web 已具备对话、工作空间、收件箱、记忆与认知、设置五个工作面。宿主、认证、配置、worker、release journal、备份、恢复、artifact 和前端契约有大量组件实现。

产品侧仍有以下事实需要闭合：

- BrainReady、真实 Provider、安装后 worker/helper、升级恢复和完整浏览器工作台没有完整联合证据。
- Windows release candidate 可能仍为 release_ready=false，正式信任和原生安装必须重新取证。
- IP01–IP24 尚无完整联合 PASS 报告。
- legacy recovery review 已按 PI 的独立历史审查协议接入独立产品 DTO/domain/facts、journal schema 3 和 reader/updater floor 3，要求完整原 journal、历史档案、代码审计、服务/程序/配置/worker 连续性、独立签名的管理修复和当前独占检查。缺项为 Unverifiable，确定冲突为 Rejected，只有完整 Verified 才能成为新的 owner 决定输入；实际原生 collector 未完成时不产生 Verified。
- 模型传输以完整响应为主。streaming、内容 parts、本地模型运行时和 provider-native adapter 需要独立协议与验收。
- 当前工作树和历史 receipt 可能绑定不同源码。所有历史证据必须与当前 HEAD 重新对账。

证据级别固定如下：

| 级别 | 含义 | 可关闭 IP |
|---|---|---|
| L0 | requirements、architecture、PRD | 不可 |
| L1 | crate、fixture、单测、受控进程 | 不可单独关闭 |
| L2 | 正式入口、真实 SQLite、服务进程或浏览器运行链 | 只能作为中间证据 |
| L3 | 正式安装包、真实身份、Provider、OS 权限和完整回归 | 可关闭对应 IP |
| L4 | 周级或月级真实任务指标 | 用于价值判断 |

## 3. 范围和不可回退约束

当前阶段强制完成 Windows 首发产品、Web 五面、IP01–IP24、真实工具链、审批链、Unknown 恢复、artifact 链、发布回执和状态台账。

以下能力保持为后置产品轨道，除非 owner 另行纳入发布范围：

- Provider token streaming。
- 图片、音频、视频和文档内容 part。
- Telegram、Slack、Discord、邮件、微信等真实消息 adapter。
- OAuth connector、连接器凭据库和 channel-scoped memory。
- 移动端、移动通知和跨设备远程续接。
- 本地模型下载、量化运行和完全离线模式。
- 生态市场、开放 SDK、模型路由优化和扩展 federation。

后置轨道不得通过占位开关、假 ready 或隐式 fallback 出现在首发产品中。

不可回退约束如下：

1. CLI、Gateway、Web、scheduler 和 worker 使用同一个 ProductionRuntime、owner、store 和 writer。
2. 安装、认证、服务事实保存在产品控制面，不写入脑表，不推进 run。
3. 真实动作必须经过 Harness、Policy、AutonomyEnvelope、能力门和执行前复查。
4. Trust 不覆盖 permission，审批绑定精确 plan digest、参数、资源和有效期。
5. Unknown 保留原操作、原幂等 key 和原上下文，禁止盲目重试。
6. stream_seq 是 run 内排序权威，SSE 断线按 cursor 恢复并按 event identity 去重。
7. 稳定认知只能经过 EvolutionGovernor，Web 纠正只能生成候选和撤回事实。
8. 浏览器只消费安全 DTO 和正式 API，不直调模型、工具或脑数据库。
9. 前端仅在逐文件白名单、NOTICE 和 SBOM 规则内复用。
10. 新稳定事件必须先更新 canonical 和 architecture/03 §2.1.1，再更新 protocol、消费者和验收。

## 4. 实施阶段和退出门

| 阶段 | 入场条件 | 工作重点 | 退出条件 | 退出前禁止宣称 |
|---|---|---|---|---|
| P0 | 当前 HEAD 可读 | 当前树、资源、质量门和 receipt 收口 | 当前 HEAD 的 release evidence 可重现 | 不能宣称产品源码已发布 |
| P1 | P0 通过、当前 Windows 11 设备可控 | Windows 安装、SCM、认领、配置、BrainReady、真实 Provider | IP01–IP09 取得 L3 证据 | 不能宣称完整 BrainReady 或全链路 |
| P2 | P1 通过、signed release | worker、helper、数据密钥、备份恢复、升级回滚 | IP10–IP16 和 Unknown 反向场景通过 | 不能宣称完整产品回归 |
| P3 | BrainReady 和真实 Provider | 正式浏览器工作台和完整产品链 | IP17–IP23 取得 L3 证据 | 不能宣称 IP24 |
| P4 | P1–P3 全部通过 | IP24 全链路和发布 | 正式包完成安装到回滚的完整回归 | 不能宣称长期价值已证明 |
| P5 | P4 通过或明确单独立项 | streaming、多模态、渠道、跨平台和价值指标 | 作为独立产品能力分别验收 | 不能回写 IP01–IP24 历史结果 |

P0–P4 是当前阶段的强制路径。P5 不修改 IP01–IP24 的语义。

## 5. P0 当前树和证据收口

工作项如下：

- 固定 HEAD、分支、origin 差异、未跟踪文件和源码摘要。
- 检查构建空间，保存资源报告和失败现场。
- 重跑格式、check、workspace test、strict Clippy、代码质量和 compliance。
- 重封 core、M5 和产品 release audit。
- 更新 installed-product-implementation-progress.md，逐条绑定 commit、环境、release digest 和证据等级。
- 清理旧 receipt 对当前 HEAD 的错误归因。

固定命令如下：

    py -3 tools/build_resources.py check
    git status --short --branch
    git diff --check
    cargo fmt --all -- --check
    cargo check --workspace --all-targets
    cargo test --workspace --all-targets -j 1
    cargo clippy --workspace --all-targets -- -D warnings
    py -3 tools/code-quality.py
    bash tools/compliance-doctor.sh

资源不足时先保存日志，再按 docs/engineering/build-resources.md 预览清理。不得直接删除整个 target，不得用旧缓存结果替代当前树。

## 6. P1 Windows 首发产品闭合

### 6.1 安装和信任

本阶段固定在当前 Windows 11 x86_64 设备验收。按[原生验收计划](../acceptance/installed-product-windows-native-acceptance-plan.md)执行只读预检，将候选源码和包摘要、现有安装与版本、SCM 服务、端口、数据根和权限状态记入 `current-device-preflight.json`。本阶段不建立或切换到隔离验证机，当前设备的既有安装按受管升级或恢复流程处理。

正式候选完成签名和链验证后，按设备状态选择首装或已有实例的升级、恢复流程。首装要求固定根缺失或为空且 ACL 符合约定、四项服务均未注册且产品端口可用。涉及现有实例的停服、替换、卸载或数据迁移按已授权的目标和范围执行，系统操作使用管理员/UAC 会话。验证安装路径、服务账户、ACL、Product URL、端口冲突、错误 OS、损坏包拒绝和卸载清理，并记录包和签名摘要、manifest、OS、CPU、安装时间和服务版本。

退出门是 IP01 的正式安装证据，release_ready 与系统验签结果一致。

### 6.2 认领、账号和配置

完成本机一次性证明、NewBrain/ExistingBrain/VerifiedBackup 候选发现、schema 和 digest 验证、唯一 Owner 创建、模型和能力配置、doctor、Host acknowledgement、Brain 启动和真实状态展示。

状态必须区分 Unclaimed、SetupNeeded、Configured、BrainStarting、BrainReady、Degraded 和 RecoveryRequired。错误配置不能创建空脑或假 ready。退出门是 IP04–IP08。

### 6.3 对话、工具和审批

通过正式 Web API 创建 workspace session，提交对话，上传 artifact，触发 File、Shell 或 MCP 动作，展示工具、参数摘要、风险、审批有效期和 plan digest，支持批准、拒绝、取消和恢复，展示验证、失败 evidence 和 artifact receipt。

覆盖成功、拒绝、过期、冲突、权限变化、服务重启和 Unknown。

### 6.4 长任务和项目

关闭网页和退出浏览器后保持授权后台任务。服务重启后按 cursor 恢复事件和 pending checkpoint。工作空间显示 charter、目标、路线、依赖阻塞和监管状态。暂停项目后阻止新的背景规划，收件箱展示建议、审批、失败和认知候选。

退出门是 IP02、IP03、IP17、IP19、IP20 的真实服务和浏览器联合证据。

### 6.5 数据、升级和恢复

验证脑数据、配置、认证库、密钥、workspace、日志和备份归属。生成并验证 backup manifest。恢复到新路径候选，核对 owner、schema、key、release 和 digest。显式切换 authority，保留原件和恢复记录。执行排空、备份、切换、健康探测和 recovery intent。模拟断电、磁盘满、服务崩溃、切换失败、版本不兼容和未知结果。执行兼容回滚和卸载，并验证默认保留脑数据。

退出门是 IP12–IP16 和 IP24 的正式安装包证据。

## 7. P2 运行和恢复硬化

### 7.1 历史安装审查和 legacy recovery

缺基线旧安装的历史审查使用独立产品 DTO/domain/facts，按精确历史审查协议 §6–9 校验八类证据。历史裁决使用 envelope schema 3，reader/updater floor 为 3，旧 v1/v2 reader 拒绝新事实；浏览器不能自报材料、路径、公钥或验证成功。

完整原 journal、历史档案、代码审计、服务/程序/配置/worker 连续性、独立签名的管理修复和当前独占检查缺一项即不形成可执行决定；缺项保持 Unverifiable，确定冲突为 Rejected，实际原生 collector 未完成时不产生 Verified。

AbortBeforeSwitch、RecoveryRequired、Committed、Aborted 和 Unknown 使用独立状态和 receipt。恢复协议不得自动启动 Brain、自动切换 release、自动重试外部动作或删除原件。

### 7.2 Worker 和 helper

Windows worker 通过真实 SCM、Service SID、LocalSystem、Job Object 和 AppContainer 进入生产装配。Host 核验输入、workspace 副本、结果 artifact、退出码、变更范围和原 job 绑定。桌面 helper 绑定登录用户、session generation、desktop grant、exact plan digest 和受保护 peer。

注销、锁屏、session 切换、helper 失联和 lease 过期必须 fail closed，动作保持 Unknown。Linux/macOS 等到真实 root、systemd、LaunchDaemon、账户、ACL 和原生包证据齐备后再启用。

### 7.3 状态和观测

产品 API 必须能查询 installation、release、service、brain、provider、worker、helper、backup、key 的状态和版本，以及 operation、command key、source digest、plan digest、last stream watermark、失败分类、影响范围、验证结果、可重试性、Provider latency、model profile、实际来源、usage、费用或 unknown。

## 8. P5 后置差异化能力设计

本节是 P4 之后的独立设计与实施轨道。它不属于 P1–P4 的退出门，也不把占位能力写入 IP01–IP24。不能用前端逐字动画伪造流式体验。

### 8.1 流式传输

先在 requirements、canonical 和 protocol compatibility note 中固定 chunk、sequence、finish reason、usage、cancel、timeout、backpressure 和 replay。再扩展 Provider trait，保留完整响应兼容实现，增加真实 SSE 或 provider-native adapter，将 chunk、tool call delta、tool result 和最终 output 映射到可重放事件。Gateway 按 authoritative cursor 推送，UI 展示连接状态、最后序号、暂停、取消、Unknown 和最终验证结果。

### 8.2 多模态和附件入模

将 ModelMessage.content 扩展为带 schema 的内容 parts，支持 text、image、audio、video、document reference，并声明大小、格式、来源和保留策略。Provider capability negotiation 决定是否发送。附件入模前执行 malware、大小、敏感信息、scope、prompt injection 和内容类型检查。事件记录实际 provider、profile、content digest、发送结果和失败原因。旧文本消息通过 upcast 读取。

### 8.3 真实渠道和连接器

按用户优先级选择首批渠道。每个 adapter 具备 inbound/outbound grant、channel-scoped memory、per-surface budget、幂等 key、webhook 验签、速率限制、撤销和审计。渠道不可直接写脑、调模型或绕过 Gateway。

## 9. P5 生态、跨平台和本地模型

MCP、skills、plugins、packages 需要正式受管消费者、凭据引用、版本、信任、启用、撤销、健康和升级状态。Connector secret 只通过 SecretRef 解析。插件贡献必须经过 CapabilityRegistry、policy、plan 和执行前 recheck。

Windows 首发通过后，Linux 和 macOS 分别建立独立的安装包、签名、系统服务、账户、ACL、worker、helper 和 IP01–IP24 证据。Windows 结果不能提升其他平台状态。

本地模型运行时需要单独 requirements，覆盖模型生命周期、下载供应链、量化格式、资源预算、能力描述、升级回滚和隐私验收。外部 HTTPS Provider 不能自报为本地模型。

## 10. P5 价值和运营

建立 owner 自有、可脱敏、可重放的 golden task 集，覆盖普通问答、文件处理、多步工具、长项目、失败恢复、Unknown、认知纠正、撤回、遗忘、主动建议和用户反馈。

每周按 provider、workspace、风险等级和任务类型输出：

- 任务完成率和验证通过率。
- P50/P95 首 token、完整响应和工具动作延迟。
- Provider 错误率、Unknown 率和恢复成功率。
- 每任务 token、费用或费用 unknown 比例。
- 主动建议采纳率、拒绝率、误报率和重复打扰率。
- 用户纠正后的候选稳定率、撤回率和记忆命中率。
- 子代理带来的成功率、成本和额外延迟变化。

技术门通过不代表这些指标达到目标。目标值在四周基线后由 owner 固定。

## 11. IP01–IP24 验收矩阵

| IP | 必须证明 | 关键反向场景 |
|---|---|---|
| IP01 | 正式包、签名、Product URL、服务注册 | 损坏包、错误 OS、端口冲突 |
| IP02–03 | 无登录常驻、崩溃恢复、单 writer | 注销、双启动、重复恢复、Unknown 重做 |
| IP04–08 | 初始化、认领、账号、配置、ack、BrainReady | 空脑、抢占、重放、密钥回显、配置覆盖 |
| IP09–11 | LAN/TLS、ACL、worker、桌面 helper | 错 Host、跨 owner、锁屏、helper 失联 |
| IP12–16 | 密钥、备份、旧脑、升级、回滚、卸载 | 错 key、未知 schema、TOCTOU、断电、误删脑 |
| IP17–18 | 对话、事件续接、附件、审批、取消 | 双击、gap、参数替换、nonce 重放 |
| IP19–20 | 项目监管、Inbox、候选、纠正、撤回、遗忘 | 私有脑、已读等于采纳、候选直接稳定 |
| IP21–22 | 设置、维护、内容隔离、窄屏、长连接 | 假状态、任意 SQL/shell、XSS、路径穿越、429 风暴 |
| IP23 | 前端来源、依赖、NOTICE、SBOM | blanket copy、服务端或插件混入 |
| IP24 | 正式包完整回归和永久门复跑 | dev server、mock、旧 receipt 冒充 |

每项记录源码 commit、release digest、OS、CPU、浏览器、服务版本、配置来源、数据基线、操作步骤、事件和 stream_seq、OS 状态、浏览器结果、正反断言、限制和证据文件 hash。IP13 另存 candidate catalog、verification evidence、claim journal 和 active binding 对账。IP11 另存 session generation、desktop grant、job、permit、plan digest、nonce、真实动作和 receipt。

## 12. 测试、证据和资源规则

测试分为单元、crate 集成、进程、浏览器、安装和价值六层。每个场景保存原始幂等 key、源码和环境摘要、权威 event stream、projection、snapshot、cursor、receipt、用户可见结果、Provider profile、工具和 worker 身份、verifier 输出和隐私检查。

全量构建前运行 py -3 tools/build_resources.py check。页面文件不足时改用单作业并记录环境限制。磁盘不足时停止扩展测试规模，保存失败现场，不删除未审计数据。不把环境失败写成业务失败，也不把环境成功写成产品通过。

## 13. 发布、升级和回滚

1. 生成源码和依赖摘要。
2. 运行质量、合规、core、M5 和产品审计。
3. 构建并签名 release bundle。
4. 在已完成 preflight 绑定的当前 Windows 11 设备执行 IP01–IP13。
5. 取得 owner 对精确 candidate digest 的确认。
6. 执行排空、备份、切换、健康探测和 IP14。
7. 执行对话、工具、审批、项目、认知、重启和 IP17–IP23。
8. 运行 IP24，生成独立产品 receipt。
9. 发布支持平台、已知限制、恢复说明和安全公告。

Unknown 保留原 operation 和备份，进入 RecoveryRequired。回滚不能自动重放历史请求。

## 14. 实施责任

| 工作流 | 代码区域 | 输出 |
|---|---|---|
| 证据收口 | tools、docs/acceptance | current-tree gate 和状态台账 |
| Host 生命周期 | crates/execution/installed、crates/cli | 安装、服务、升级、恢复、卸载 |
| Brain Provider | crates/models、crates/harness、crates/gateway | config ack、BrainReady、真实 Provider |
| Worker helper | crates/execution、Windows adapter | 隔离、结果、桌面动作、Unknown |
| Web 工作台 | frontend、crates/gateway | 五面正式链路和浏览器证据 |
| 认知项目 | crates/cognition、crates/coordination | inbox、项目监管、候选、撤回 |
| 合规发布 | tools、compliance、packaging | 签名、NOTICE、SBOM、release audit |

每个工作流按文档变更、实现提交、focused tests、整轮回归、验收回执收口。实现提交和文档提交分开。

## 15. 风险和执行清单

| 风险 | 处理 |
|---|---|
| 历史 receipt 绑定旧源码 | P0 重封 current-tree receipt |
| Brain 长期停止 | P1 先完成真实配置、ack 和 BrainReady |
| Worker 只有协议 seam | P2 接入 Host evidence、结果封存和真实身份 |
| 流式和多模态扩展过早 | P3 依赖 P1，先文档后代码 |
| 磁盘和页面文件不足 | 固定 target、单作业、保存资源报告 |
| 前端显示过期状态 | authoritative cursor、状态版本和 fail closed |
| 渠道外发越权 | channel grant、DisclosurePolicy、预算和审计 |
| 长期收益未知 | P5 建真实 golden 和月级指标 |

当前 Windows 实例的 P1/P2 入口基线必须以受保护 Host 的读取结果为准。当前只读现场样例为 Host/Web Running，Brain 和 release updater Stopped，Web、Host、Configuration 监听 18765、18766、18768，AgentExecution 未监听，已安装业务 image 为 `forme-windows-x86_64-20261109-36f8662-dev`，工作区 HEAD 为 `e15b478a2e1b38a1ce0c72383bf8db1d12054864`。安装 image 与工作区 HEAD 不一致时，任何产品证据必须绑定安装实例实际 release digest，workspace probe 只能作为源码证据。

进入 P1/P2 前，受保护 Host 必须读取 installation manifest、active release、service registrations、pending operation 和已安装固定 updater 的 `ProductReleaseRecoveryCapabilities`。当前工作区 `target/debug` 或 `target/release` 的 recovery probe 不能提升安装实例的 updater 能力。Brain 运行门同时要求 SCM 服务、AgentExecution peer、managed worker binding、notification backend、配置 acknowledgement、BrainReady 和真实 Provider profile 全部可验证。Host/Web 可达、Web bootstrap 或组件测试不能替代这些条件。

当前实例若存在缺少升级前 baseline 的旧 `Validated / pending Quiescing` operation，必须经新的 owner recovery review 读取原 operation 并产生明确 `AbortBeforeSwitch`、`RecoveryRequired`、`Committed`、`Aborted` 或 `Unknown` receipt。禁止重发旧 operation、手工补 journal、直接启动 updater、直接切换 active release 或删除原件。真实历史档案 reader、source baseline 验证和独立 L3 证据取得前，legacy review 仍保持未完成。

P0 清单：

- [ ] 固定当前 HEAD 和 clean-tree。
- [ ] 保存资源报告并解决 blocking 环境问题。
- [ ] 重跑 current-tree quality、compliance、core 和 M5 gate。
- [ ] 生成产品状态台账和 receipt manifest。

P1–P4 清单：

- [ ] 正式签名 Windows bundle 并完成 IP01。
- [ ] 完成 claim、账号、配置、ack、BrainReady。
- [ ] 完成真实 Provider 对话、工具审批、worker、helper、artifact、项目、Inbox 和认知。
- [ ] 完成重启、崩溃、备份、恢复、升级、回滚、卸载和 IP24。
- [x] 接入 PI 侧独立历史审查 DTO、domain、facts、review/{id}/operations/verify 路由和 fail-closed Host 入口。
- [ ] 在真实安装上完成八类历史证据、reader/updater 3/3、签名管理修复和当前独占检查，取得 Verified evidence 与 legacy review 的 L3 安装证据。
- [ ] 完成 Unknown、RecoveryRequired、AbortBeforeSwitch 和回滚矩阵。

P5 清单：

- [ ] 固定 streaming 协议并实现 Provider streaming。
- [ ] 固定内容 parts 并接入多模态。
- [ ] 接入首批真实消息渠道和 connector。
- [ ] 建立 golden tasks、SLO、成本、主动性和长期认知指标。
- [ ] Windows 稳定后分别推进 Linux 和 macOS。

## 16. 最终交付物

- 当前源码基线和 clean-tree receipt。
- Windows 正式安装包、签名回执和 release manifest。
- IP01–IP24 逐项验收报告和完整产品 receipt。
- Host、Brain、worker、helper、Web、Provider 和 store 的联合运行日志。
- 备份、恢复、升级、回滚和卸载证据。
- 前端来源清单、许可证、NOTICE 和 SBOM。
- 真实 Provider 运行说明、费用状态和安全限制。
- 周级 golden task 报告和首个长期价值基线。

这些交付物齐全前，项目状态保持为“核心内核已闭合，产品化进行中”，不能标记为发布完成。

## 17. 附录 A 需求到验收映射

| 产品需求 | IP 映射 | 主要实施文档 |
|---|---|---|
| P01 整体安装 | IP01 | prd/24 |
| P02 系统常驻 | IP02–03 | prd/24 |
| P03 单脑装配 | IP03、IP07、IP24 | prd/24–25 |
| P04 无配置可初始化 | IP04、IP13 | prd/24–25 |
| P05 安装认领 | IP05 | prd/25 |
| P06 登录与身份 | IP06–07 | prd/25 |
| P07 配置持久化 | IP08、IP21 | prd/25–26 |
| P08 本地与 LAN | IP09 | prd/25 |
| P09 特权与隔离 | IP10–11、IP18 | prd/24–26 |
| P10 数据可恢复 | IP12–13、IP15 | prd/24–25 |
| P11 生命周期 | IP14–16 | prd/24 |
| P12 对话工作台 | IP17–18、IP22 | prd/26 |
| P13 长期项目 | IP19 | prd/26 |
| P14 待办与认知 | IP20 | prd/26 |
| P15 维护可达 | IP04、IP21 | prd/25–26 |
| P16 前端限定复用 | IP23 | prd/26、compliance |
| 完整产品路径 | IP24 | prd/24–26 |

## 18. 附录 B 阶段门

| 门 | 范围 | 必须通过 | 阻断条件 |
|---|---|---|---|
| G0 | 当前源码和证据 | current HEAD、资源、quality、compliance、current-tree receipt | 旧 receipt、跨编译、mock 被计入 |
| G1 | 安装和常驻 | IP01–04、WebAvailable、无登录后台 | 错签名、双启动、WebAvailable 冒充 BrainReady |
| G2 | 身份和配置 | IP05–09、claim、Owner、ack、LAN boundary | 抢占、跨 owner、CSRF、密钥回显、配置覆盖 |
| G3 | 数据和权限 | IP10–12、IP16、真实服务账户和 ACL | Web/模型/worker 读取 keys 或管理目录 |
| G4 | 旧脑和生命周期 | IP13–15、candidate catalog、backup、upgrade、rollback | 错 owner/key/schema、TOCTOU、未知动作重放 |
| G5 | 桌面和执行治理 | IP11、IP18 子集、真实 helper action | 锁屏、注销、nonce 重放、Started 无终态 |
| G6 | Web 工作台 | IP17–22、刷新、断线、附件、项目、Inbox、认知 | 双提交、gap、UI 直调模型、XSS、路径穿越 |
| G7 | 完整产品 | IP24、S1–S99、C1–C24 适用回归 | dev server、fixture、旧回执替代正式包 |

G0–G7 的任一关键反向场景缺少证据时，结果保持 UNVERIFIABLE 或 NOT_RUN，不能用总体通过率抵消。

## 19. 附录 C 后置差异化能力验收

| 能力门 | 范围 | 最小验收 |
|---|---|---|
| PA01 | Provider streaming | chunk 和 delta 序号、取消、断线恢复、费用 unknown |
| PA02 | Multimodal | typed content parts、图片/音频/视频、digest、大小和权限 |
| PA03 | Channels | 首个真实 adapter、webhook 验签、幂等、投递、撤回、频道记忆和预算 |
| PA04 | Local provider | 本地模型 registry、离线模式、profile 真实记录、禁止 fallback 冒报 |
| PA05 | Quality loop | 30/60 天真实任务、成功率、延迟、成本、主动误触发、纠正持久性 |
| PA06 | Platform release | Linux/macOS 原生包、systemd/LaunchDaemon、签名、公证、平台特有权限 |

PA01–PA06 使用独立 receipt，不回写 IP01–IP24，也不改变既有 core EventKind 和 crate 边界。

