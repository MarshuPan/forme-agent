# 常驻服务与 Web 工作台架构

## 0. 定位与状态

本方案实现 [requirements/17 的 P01–P16](../requirements/17-installed-product-scope-decisions.md)，由 [requirements/18 的 IP01–IP24](../requirements/18-installed-product-verification-strategy.md) 验证。口径服从 [canonical](canonical-contract.md) §1–29，特别是 §28 的唯一 ProductionRuntime、99 EventKinds、数据保护和恢复契约。

**这是已确认的产品化设计；宿主底板、worker admission 与独立认证基础已分阶段实施，原生平台验收、安装包和完整 Web 工作台仍未完成。** 它不改写 M0–M5/V1 的历史验收，不增加内核、crate 或内部依赖边。实施拆为 [prd/24](../prd/24-installer-and-service-lifecycle.md)、[prd/25](../prd/25-bootstrap-auth-and-web-access.md)、[prd/26](../prd/26-web-workbench.md)。当前分支和组件证据见 `../acceptance/installed-product-implementation-progress.md`。

方案建立前的基线是 `forme-gatewayd` 从环境构建完整 ProductionRuntime 后才绑定 loopback listener。当前产品分支已增加 Web/账号、显式受管 core 配置、同一 ProductionRuntime 与 SCM host 接缝；这些组件进度不等于已完成原生安装验收。本方案把 Web 定义为 ForMe 产品的统一控制面，而不是另一个系统的桥接器；安装后产品像 appliance 一样由 OS 服务常驻，但不替换宿主 OS。内部 Gateway 的 loopback 限制、进程分域和开发环境兼容继续保留；M1 的“无桌面壳、无第二 Node 服务”仍成立，新增边界为 Rust Web 控制面进程，不是 Node 或另一套 Agent 服务端。

这里的 appliance-like 只描述用户体验和生命周期归属，不改变宿主 OS 的所有权：安装器把 ForMe 的程序、配置、认证、脑数据、恢复状态和 Web 静态资源部署到受保护的产品目录，并注册系统服务；OS 负责启动和监管，ForMe 负责产品内状态和主脑。用户看到的是一个地址、一个登录账户和一个产品状态，而不是一组需要手工拼装的进程。产品内 Runtime Ingress 是安全隔离通道，不能出现在用户工作流中，也不能被描述成外部桥接层。

## 1. 运行单元与归属

```mermaid
flowchart LR
    B[浏览器] --> W[ForMe Web 控制面]
    W -->|内部认证 Runtime Ingress| G[同一 ForMe Runtime]
    G --> R[唯一 ProductionRuntime]
    R --> S[权威 EventStore / cognition]
    W -->|限定的 owner 维护命令| H[系统管理 broker]
    R -->|Harness 授权的最终动作| H
    H --> E[隔离执行 worker / 会话 helper]
    H --> O[OS 服务与安装生命周期]
```

图中的所有单元都属于**同一个 ForMe 产品实例**。管理命令和 Agent 动作仍是不同协议、凭据与授权域，不能互相转换；内部 Ingress 只负责受保护的产品内调用，不是用户可见的外部桥接产品。broker 不调模型、不生成任务、不订阅认知并自行行动。

| 单元/计划二进制 | 放置位置 | 身份与权限 | 唯一职责 |
|---|---|---|---|
| Web 控制面 `forme-webd` | 现有 `gateway` crate 的新 bin/模块 | ForMe 的唯一外部产品入口；独立受限 Web 服务身份，只能读静态 UI、自有认证库和有限 IPC credential。 | bootstrap、登录、产品 API、工作台、维护页面。不能读 brain DB/provider keys，也不直接调模型/工具。 |
| 主脑 Runtime `forme-gatewayd` | 现有 `gateway` crate | 独立 brain 服务身份；拥有 brain store/key resolver，内部 listener 仅 loopback。 | 同一 ForMe 实例的唯一 ProductionRuntime、scheduler、认知、治理与事实源。 |
| 系统管理 `forme-hostd` | 现有 `execution` crate 的新 bin/模块 | 安装时配置系统管理权限，接口与可操作对象严格列举。 | 服务控制、受保护配置/版本切换、typed 特权动作、隔离 worker 生命周期；无大脑。 |
| 操作工具 `forme-hostctl` | 现有 `cli` crate 的子命令入口 | 本机 operator 身份，经 OS ACL/管理授权调用 broker。 | headless bootstrap、状态、离线修复和恢复；不另起大脑。 |
| `forme-executord` / 会话 helper | 现有 `execution` crate 的 bin/模块 | 工具专用低权限账户或指定登录会话身份。 | 执行 exact plan/job、限时返回结果；无认知和 stable write。 |

这些名称是同一产品实例的内部运行单元，不能据此形成第二套产品入口，也不能复制上游工程。共享 wire DTO 仅放现有 `protocol`；OS 适配与 worker 在 `execution`，不让 gateway 新增直依赖 execution/config/store 边。gateway 通过现有 Harness 外观与 protocol client 接口集成，cli 仍只依赖 gateway/protocol。平台 binding 采用可审计封装，项目默认保持 `forbid(unsafe_code)`；owner 已批准的 Windows 五文件 FFI 例外严格按 canonical §29.9 和质量门约束，不能扩展到其他模块或增加内部依赖边。

OS 服务管理器分别监管三个长期服务。broker 可以要求 OS 开始/停止 core，但不另设抢跑的崩溃重启 loop；每个长期进程只有一个 supervisor。短期 worker 由 broker 管理截止、取消与清理，不做自动副作用重试。Web 崩溃不影响核心；核心崩溃不影响登录与诊断。

Windows AgentExecution 的双向进程身份核验依赖实际 kernel-object DACL：Host/Brain 仅为固定对端 Service SID 建立自身进程的 limited-query 权限，Brain 另为 Host 建立自身主 token 的 query/duplicate 权限，精确按 prd/24 §4.1.1b。其他 ACE 与文件/服务 ACL 保持，失败拒绝对应 listener/binding；不以管理员安装、同名 pipe 或凭据代替实际 PID/token/image 查询，也不为该查询启用生产 SeDebugPrivilege。

core 的前台信号与未来原生服务控制共用 Gateway 的可信停止接缝（prd/24 §4.2）：先线性化关闭 HTTP 工作与 scheduler 准入，再有界排空在途操作和运行队列。HTTP 请求已取消不代表其阻塞动作停止；Waiting/Unknown 不因停服被改写为终态。此接缝不新增管理 HTTP 路由，也不独自证明 SCM/launchd/systemd 已完成安装。

Host 启动入口分为两个不可混淆的模式：正式受管服务使用 `forme-hostd --config <absolute-path>`，由固定 OS service identity/peer 约束并在绑定失败时退出；仓库自有测试和前台开发使用显式的 `forme-hostd --development-config <absolute-path>`，只复用 closed HostServiceConfig 校验并走 loopback 前台 transport。只有正式受管服务拥有 OS Brain 生命周期：它在 Host 已报告 Running 后执行一次有界的自动协调；开发配置不触碰系统 Brain 服务、不为配置保存生成服务生命周期 operation，由夹具或开发者显式启动临时 core。后者不声明 SCM、Service SID、AgentExecution peer、生产 worker 隔离或安装产品可用，任何组件/fixture 证据都不能提升为 IP01–IP24。

## 2. 安装、账户与路径

| 平台 | 服务/账户 | 程序与配置 | 持久数据、运行态 |
|---|---|---|---|
| Windows | SCM；Web/Brain 独立虚拟服务账户与 service SID；broker 为受限接口的 LocalSystem 服务，执行使用另一个低权限身份。 | `%ProgramFiles%\ForMe\releases\<release_id>`；`%ProgramData%\ForMe\config`。 | `%ProgramData%\ForMe\{brain,web-auth,host-state,keys,logs,backups,workspaces}`；命名管道按服务 SID 设 DACL。 |
| macOS | 系统 LaunchDaemon；`_formeweb`、`_formebrain`、`_formeexec` 执行账户分离；broker root。 | `/Library/ForMe/releases/<release_id>`；`/Library/Application Support/ForMe/config`。 | `/Library/Application Support/ForMe/{brain,web-auth,host-state,keys,logs,backups,workspaces}`；受保护本地 socket 目录。 |
| Linux | 系统 systemd；`forme-web`、`forme-brain`、`forme-exec`；broker root。 | `/opt/forme/releases/<release_id>`；`/etc/forme`。 | `/var/lib/forme/{brain,web-auth,host-state,keys,backups,workspaces}`；`/var/log/forme`；`/run/forme` sockets。 |

路径由安装 manifest 固定并规范化为绝对路径，不能依赖调用 shell 的 cwd。分区磁盘、外置 workspace 可由 owner 选择；必须防 symlink/reparse-point 跳转，验证身份/ACL/容量和最终真实路径后才接管。

程序版本由管理员拥有，Web/brain/tool 不能写；Web 认证库不允许工具/brain 读取；brain DB 和 keys 不允许 Web/worker 读取。不能把多个服务放在同一个普通用户下，再把不同进程误称为隔离。默认 workspace 对工具可写，管理目录、旧备份和其他项目不可写。

Windows `.exe` 采用 Inno Setup 构建并签名；macOS `.pkg` 使用签名和公证；Linux `.deb/.rpm` 使用可信软件包签名。统一下载入口选择平台包并先验证来源，不执行未验证远程脚本。原生支持目标与证据按 requirements/17 §3、18 §3，不扩大到所有 Linux。

安装程序只负责管理员确认、解包、目录权限、服务注册/启动与打开调用者浏览器。程序与静态 UI 同一 release manifest；没有全局 Node runtime。可选工具 runtime 使用受校验的 managed dependency manifest，许可/版本/下载来源/卸载归属明确，不改变宿主已有 Python/Node。

## 3. 产品状态与初始化事务

以下枚举是**产品状态**，不是 Run/Terminal/PendingKind 的替代。`HostStatus` 同时提供 product state、core health、config revision、release id、blocking issue refs 与可用操作。

| `ProductState` | 含义 | 可用入口 |
|---|---|---|
| `Unclaimed` | 尚未完成本机安装认领。 | 最小公开状态、认领；不暴露路径/owner。 |
| `ConfigurationRequired` | 已认领，但必需配置/key/doctor 未完成。 | 已认证配置/检查/历史数据接管。 |
| `Starting` | 正在按固定配置启动唯一 core。 | 状态、诊断、明确取消启动。 |
| `Ready` | ProductionRuntime ready 且 reader/writer/身份检查通过。 | 全工作台。 |
| `Degraded` | 核心或部分能力受损，可定位限制。 | 依实际能力开放；禁止静默替代脑/模型。 |
| `Maintenance` | 正在排空、升级、恢复或离线迁移。 | 登录、进度、诊断；正常 mutation 关闭。 |
| `RecoveryRequired` | 数据/密钥/版本/未知副作用需要 owner 裁决。 | 有限修复与恢复；不自动重跑动作。 |
| `Stopped` | owner 明确停止核心。 | 登录、维护、受控启动。 |

broker 管理安装/config/lifecycle 的版本化事实；core health 从其就绪/心跳和 OS 状态派生。Web 不得仅凭端口可连接设置 Ready；必须验证 owner/store binding、composition、doctor 和预期 config revision。

外部产品可达性与主脑就绪分开：固定 Product URL 在 Web 服务进入 `Running` 后应在 5 秒预算内先进入认证、初始化、维护或启动页面，达到秒级可达目标；`Ready` 仍只表示唯一 ProductionRuntime 完成全部就绪检查。模型加载、配置校验或主脑恢复较慢时，页面显示真实状态并继续可用的控制面，不阻塞在空白页或无限 spinner，也不把 Web HTTP 成功伪装成 `Ready`。

登录后的 Web shell 属于该 Product URL 的正式控制面，而不是外部桥接应用。它在同一认证会话内对正式 runtime manifest 做只读 readiness probe；主脑尚未 ready 时只允许有限的 `500ms -> 1s -> 2s -> 3s -> 5s` 退避读取，成功后再加载同一 ProductionRuntime 的会话/运行投影。该 probe 不产生脑事件、run、tick、模型调用、服务重启或配置写入；429、认证/协议错误与窗口耗尽直接进入真实的离线/维护状态。取消、登出和页面卸载必须阻断后续 probe 及过期响应，避免轮询风暴和跨会话污染。

Host 返回的 `issue_refs` 是固定、脱敏、面向诊断的机器引用，不是内部错误正文；Web 只把已知引用映射为用户可理解的产品状态，未知引用统一显示为“存在待处理产品状态”。内部 `*Bridge` 类型名、loopback 地址和服务凭据不得进入页面、公开 API 文案或用户操作路径。

### 3.1 OS 服务监管契约

长期服务只有一个 supervisor，并且它属于目标操作系统的服务管理器。forme 不在 Host、Web 或 Brain 进程内再创建崩溃重启 loop；Host 只验证、报告和消费 OS 已观察到的服务状态。规范目标是所有已支持平台都表达同一有限策略：失败后最多按 `5s -> 30s -> 120s` 执行三次自动重启，之后停止自动重启并进入 `Degraded`/`RecoveryRequired` 的可诊断状态；连续 24 小时无新失败时由 OS 重置失败计数。没有能力表达有限失败阈值的平台不能被标成已支持，不得用无限 `KeepAlive` 或无界重启替代。

当前模板的实现边界必须保持诚实：Windows SCM 已直接表达并核对该序列；Linux 模板只有有限的 systemd 启动次数保护和固定 5 秒退避，macOS 模板故意不使用无限 `KeepAlive`，两者都不能据此宣称已支持规范目标。它们在取得目标平台的原生恢复适配和 IP 证据前保持 `release_ready: false`。

该策略只控制服务进程的启动生命周期，不改变脑任务的恢复语义。服务崩溃后的启动扫描仍按既有恢复契约处理 `Unknown`、未决审批、worker receipt 和 lease；副作用不明时只能读取原 receipt、执行只读 probe 或等待 owner 裁决，不能因为 OS 重新启动进程就重放动作。Web 展示 OS 状态、失败计数/诊断引用和核心 readiness 的分离结果；进程处于 `Running` 不等于 `Ready`。

Windows Host 的正式 `--config` 入口只在 SCM 绑定后装配，不能以已存在的 Service SID 授权前台进程。配置验证后的失败诊断落在 manifest 的 Host 私有日志分区，只有固定阶段/错误码与摘要引用，单份不超过 4 KiB；不记录原错误正文或创建替代运行事实。诊断失败不改变服务失败结果，也不充当第二个 supervisor。

初始化流程：安装创建 `InstallId` 与 256-bit 随机一次性证明（30 分钟、可经本机管理权限轮换）→ 只在受保护文件/本机终端交给安装者 → 浏览器 POST 证明并原子预留 claim → 获得 15 分钟的有限 setup session → 检查现有脑/可验证恢复候选或选择新脑 → 按已验证数据绑定 stable OwnerId 并创建 password hash → 提交 claim/消耗 setup session → 生成 owner 会话 → 保存/校验模型与 workspace 配置 → 启动 core → 核对 ready manifest。

setup session 只允许检查本机已识别的安装数据、准备受限备份候选和完成认领，没有普通 task/维护权限。claim 完成前不写新 brain；已有数据/恢复候选的 OwnerId 由其完整性和解密验证得出，不能由浏览器填写。已认领 installation 不允许用恢复另一 owner 的备份暗换身份；需独立安装/明确重新接管流程，不提供 SetOwner API。

证明不进 URL/query/日志/页面 HTML/剪贴板自动同步。匿名页面不能获取它。所有认领 CAS 到同一 InstallId，事务中断可按 claim operation 恢复，不能出现两个 owner 或“已认领却永远无法登录”。无桌面主机使用 `hostctl` 从本地/SSH 管理终端取证明，并通过 SSH tunnel 访问 loopback 初始化；未认领前不默认开启 LAN。

发现历史数据时先只读检查 owner/store/schema/key resolver/明文保护状态与独占锁；可验证备份后才显式选择接管/迁移。不匹配、无法解密、明文未迁移或库正被使用时停在可修复状态。不能为绕过错误新建另一个空 store 并宣称迁移成功。首次认领的三类候选、candidate digest/verification epoch、setup 绑定、claim journal v2 和 `Committed`/`Activated` 分界以 [首次认领旧脑与备份候选协议](proposals/installed-bootstrap-legacy-brain-claim.md) 为准；浏览器不能提交路径或 owner，历史候选失败不得降级为空新脑。

旧脑首次初始化按[已批准的数据激活与运行确认分界](proposals/installed-bootstrap-data-activation-composition.md)分开两种确认：Host 在 revision 0 config/data CAS 后，以固定离线 verifier 实际重验目标、owner/store/manifest、恢复授权水位和配置快照，持久化 `BootstrapDataBindingConfirmationV2` 后才追加 `ClaimActivatedV2`。保持未配置，不提前启动 Brain 或伪造 runtime ack。Web 仅在安装器预置公钥核验 `SignedBootstrapClaimActivationV2`、原 receipt 与 activation 及原暂存账号承诺后提交账号。后续模型配置触发原有自动启动，真实 runtime ack 才决定 BrainReady。各中断点只核实原 operation，不能重派数据操作或换账号。

## 4. 三种持久状态的界限

| 状态域 | 写者与恢复方式 | 不允许包含/完成的事 |
|---|---|---|
| brain facts | 既有 forme-store 唯一 writer，EventKind/stream_seq + projection/replay。 | Web、broker、认证库不写脑表，不创造新认知事实源。 |
| 产品管理 facts | broker 的 append 管理 journal + CAS config/release manifest；`product_seq` 单调。 | 不记录隐藏 CoT/明文秘密；不冒充 EventKind 或单独推进 run。 |
| Web 认证/session | Web 的独立受保护认证库单写者，transaction/credential revision/revocation epoch。 | 不存模型 key/brain memory，不通过认证库修改 policy。 |

管理记录统一 `schema_version, operation_id, product_seq, expected_revision, actor_class, kind, safe_refs, outcome, timestamp`。这些是安装/登录/生命周期的操作记录，**不扩充 99 个大脑 EventKind**。只存 hash/ref 的敏感变更使用受保护配置作为恢复输入，journal 不保存 password hash、token 或 SecretRef identifier。完整核对用安全 operation/run refs；大脑的事实交换仍只走既有事件。

config 的 staged、validated、active revision 和 core 的 acknowledged revision 分离；active 切换必须有 journal intent/commit，可在断电后判断下一动作。产品管理记录不能代替 core 已接受配置/已完成动作的证据。

## 5. 认证、配置与内部传输

### 5.1 Owner 登录

单 owner 账号使用 Argon2id（初始最低 64 MiB、3 iterations、parallelism 1；参数随 hash 保存，可升级）。口令接受 12–128 个字符且 UTF-8 不超过 1024 bytes，不静默 trim/改变口令；统一错误反馈。限制密码计算并发和登录速率，不以永久锁住唯一 owner 作为防护。

网页登录只有一个产品账户，它的产品角色固定为 `SuperAdmin`，并与唯一 `OwnerId` 绑定。登录后该账户拥有当前 Web 产品控制面的完整权限：配置、workspace、任务/会话、主脑生命周期、维护、备份恢复和数据管理均不再分普通管理员/普通用户。重新认证只是在高风险 operation 上绑定本次操作，不是第二套角色或权限等级。

该角色仍不等于 Agent 的无限行动权限、Windows `SYSTEM`/Linux `root` 或任意 shell。所有 Agent 真实动作继续由固定内核、Harness、最终 plan、policy、permission/envelope、能力门、审批/nonce、Unknown 恢复和 OS 隔离共同约束。

登录成功生成 256-bit 随机 opaque session；服务端只存摘要。默认 idle TTL 30 分钟、absolute TTL 12 小时，可调整；注销/改密码/恢复/全会话撤销使对应 epoch 失效。Cookie host-only、HttpOnly、SameSite=Strict，HTTPS 时 Secure；仅严格 loopback 的本地 HTTP 开发/安装模式允许无 Secure 的独立 cookie 名，不可沿用到 LAN。

改网络、改口令、导出/恢复数据、升级/卸载等高影响操作要求 5 分钟内重新认证，并将凭据绑定具体 operation digest；不授予一个可被任意复用的“管理员模式”。OS 管理员可本机恢复登录，必须记录维护事实、撤销旧会话，保留 OwnerId 和数据 keys；它不是远程匿名重置接口。

### 5.2 配置来源

已安装服务默认从 broker 管理的版本化 typed service config 加载。普通字段与 SecretUpdate 分离；密钥写入 resolver 后只返回 `configured=true` 和安全状态。有效来源、revision、是否待 restart 必须可见；敏感 endpoint/path 只在已认证设置界面按必要范围展示，不进入公共 health/trace。

服务模式不继承交互 shell 环境。开发命令仍兼容 `FORME_*`；显式 environment override 模式必须在有效配置中显示每项来源，不能出现网页显示“已生效”而旧 env 实际生效。禁止运行时修改全局 process env 假装 typed config 热更新。

启动/模型/工具集/网络等变更先 validate，生成影响报告，再以 expected_revision 提交；有效配置保存后由 Host 自动启动或受控重启 Brain，浏览器不再为正常路径再次输入密码或手动点击启动。需要重启则受控排空；Host/系统服务启动恢复先使 Host Running 且内部请求可服务，再执行一次同代次去重的协调检查。代次绑定 Host 独占打开 journal 时的 product_seq；上代已提交回执和本代实际服务状态分别核对，未知/未安装/恢复中的状态不换号重试。已提交的显式 StopCore 保留到 owner 明确 StartCore/RestartCore，Running 且同配置已有成功激活时仅等待 ack。具体约束见 prd/24 §5.1。进行中的 run 保持原快照，不热换 provider/toolset/policy。运行前实际绑定 provider 和 SessionBound/composition 的行为仍服从 canonical §28。

### 5.3 产品 Web 控制面与 Runtime Ingress

浏览器只持 Web session + CSRF nonce，不持内部 Runtime bearer、provider key、master key 或 helper credential。Web 作为 ForMe 的统一产品控制面，在严格授权的本机 IPC/loopback 通道调用同一 ProductionRuntime；core 认证 Web 服务身份，并验证服务端生成的短时登录会话 assertion，绑定不可由 payload/header 伪造的 `AuthContext/VerifiedPrincipal`。该通道是内部最小权限与身份绑定边界，不是另一个产品或外部 Agent 的桥接服务。

assertion 至少绑定 InstallId、OwnerId、session 摘要、auth epoch、audience、request digest、expiry 与 nonce，签名/验证材料只由本机受保护通道配置。core 不接受公网转发头作为身份，也不把“来自 127.0.0.1”视为认证；Agent worker 不能读 Runtime Ingress credential。Web 被攻陷属于认证边界失守，不能宣称内部通道能抵御持有其有效凭据的同权限恶意进程。

内部 Gateway 保持 loopback-only；private discovery descriptor 由服务保存以支持当前动态端口。CLI 在安装模式发现并使用它，不能同时 embedded 打开同一 store；无 active service 时 embedded 仍遵守同一独占锁。

## 6. 网络入口与公共 API 边界

默认 Web 绑定 loopback，固定持久端口 **18765**；占用时返回可修复问题，由 owner 选择新端口并持久化，不静默漂移。LAN 是显式设置：选择网卡/监听地址、允许 Host/origin、HTTPS certificate 和 firewall 范围；不默认监听公网，不自动开路由映射。

配置接缝按 `prd/25 §11.8–11.9`：Host 的 typed network 设置与已发布 overlay 分离；普通保存/core 启动/restore 不切换 Web 网络，`ConfigureLan` 绑定 revision 与材料校验摘要，经独立产品 journal。首次接纳先关闭 HTTP 回执流，再由同一受监督 Host worker 切换 Web，避免服务排空等待自身请求；原号查询/重启不重新派发。防火墙由管理员配置，ForMe 不自动创建、修改或删除规则；原生适配只读核实旧/新绑定，包含旧规则已撤销证据。`network_active` 只描述配置投影一致，不证明 listener、证书信任或 IP09。没有真实平台 adapter 或精确规则尚未满足时在 plan 前阻断 LAN 激活，不写假事务。

证书可由 owner 导入、使用本地 CA，或展示自签名证书指纹并指导客户端建立信任。自签名成功不等于另一设备已信任；在信任完成前明确阻断或显示未就绪。mDNS 名称仅用于发现，不是认证。反向代理必须精确配置 trusted proxy/forwarded origin，默认拒绝任意 forwarded headers。

| 外部 Web 路由域 | 权限/行为 |
|---|---|
| `/api/v1/bootstrap/status`、`/api/v1/bootstrap/prove`、`/api/v1/bootstrap/data`、`/api/v1/bootstrap/claim` | 最小公开状态；一次性证明换有限 setup session，准备/选择已验证数据后完成 claim，严格限流/Host/CSRF；无匿名数据读。 |
| `/api/v1/auth/*` | login/session/logout/reauth；CSRF、cookie 与 epoch 校验。 |
| `/api/v1/product/*` | 已认证 host 状态、typed config、lifecycle commands 和进度；离线维护也可用。 |
| `/api/v1/brain/*` | 转为既有 `/v1/*` 或对应正式 Gateway 操作；核心不可用时返回明确状态。不是任意 URL proxy。 |
| `/api/v1/artifacts/*` | 按 owner/run/scope 授权解析 opaque ref；禁止任意路径读取。 |

brain 路由的 command/control/approval 都保留既有 idempotency/CAS/final-plan 语义。公共 API 新增的是 transport adapter，不能修改冻结 Harness/Store trait。具体 API DTO、错误及 stream cursor 见 prd/25。

`POST /api/v1/brain/runs` 是产品化 Web 对话的唯一正式提交通道：Web 使用已认证 owner/session 从 identity DB 读取 session→workspace 关联，并在该 DB 以 command key/request digest 原子固定首次绑定；随后通过产品内部认证 Runtime Ingress 调用专用 `/v1/workbench/runs`。core 只接受有效的内部 assertion，将 versioned envelope 中的 request/session/workspace 一致性校验后交给现有 `ProductionRuntime::submit_workspace_run`。该路径不接受浏览器给出的 workspace，不由 Web 打开 brain DB，也不增加 EventKind、公开 RunRequest 字段或冻结 trait。Web/core 响应不明时以原 binding 和原幂等 key 核实；workspace 关联只对后续新 command 生效。

限流分为 login、mutation、read/event、artifact 四类；SSE 使用每会话/连接数和背压，不按每个读取 chunk 算一次 mutation。客户端尊重 Retry-After，指数退避带抖动，停止盲轮询。高频状态读取不能耗尽正常对话/审批额度。

用户轮次的模型传输支持 Chat Completions SSE 和同次请求返回的完整 JSON。仅在该次同步 drive 中绑定运行私有、限长、易失的正文缓冲，离开作用域即清空。通过现有签名桥的运行事件页显式请求 live=1，附加无事件序号的 forme-preview 快照帧，关联原运行和已受理会话。它不推进游标，不写入事件源或记忆。正式事件仍由原单写者提交。浏览器仅在读取进行中运行时拉取连续事件页，重连复用水位，终态读回已提交答案。

## 7. 执行、特权与桌面会话

现有 Shell/File 等 backend 即使通过 policy，若以 brain 账户直接运行任意代码，仍可能读到脑/keys；**服务账户分离必须覆盖实际工具进程**。产品模式将可执行动作接到现有 backend driver 边界后的隔离 worker，使用原 ExecutionPlan/ActionResult，不增加 cognition owner。

worker 仅获得 scoped workspace、临时目录、显式 credential slots/代理能力和必要输入；不继承 brain/Web/admin env。按 OS 能力采用独立账户、进程组/job/cgroup、受限句柄、文件 ACL 与网络范围。同一低权限执行账户仍不足以隔离并发项目，必须逐 job 限定实际文件/网络访问，防止读取其他 worker 的 workspace/credential；隔离要求无法满足时对应工具能力不可用，不能悄悄降为 brain 用户 shell。

Windows scoped workspace 使用 owner 已选择的 per-job 私有副本/overlay（prd/24 §4.1.3），只有副本设置 Low integrity；原根不授予 worker。Host 按 baseline、原文件句柄、最终计划/permit 与完整变更集验证后才回写，冲突在写前拒绝；回写 intent 后失败保留证据为 Unknown，恢复不得清理副本或重复回写。单 worker 子进程在 OS 层拒绝，不能以可改写的文件 ACL 单独证明 writable-but-not-executable；该限制和原生安装/IP 证据分别验收。

broker 有两个隔离接口：

1. **OwnerMaintenance**：只信任本机管理身份或已验证的近期 owner operation；操作仅有配置提交、内置服务启停、固定签名 release staging/切换、网络设置、指定备份/恢复等。无任意 shell、SQL、路径覆盖或字符串命令。
2. **AgentExecution**：只接受 core 服务，经 Harness 生成的 exact final plan/permit；拒绝 Web 直接调用。permit 绑定 plan/action/resources/owner/authority epoch/nonce/expiry/job target；消费前重查当前授权并原子 claim。结果不明复用原 receipt 或只读 probe，不换 job 重做。

broker 不签发新 permission；安装权限、登录、trust 或能力安装都不能替代授权。维护操作若影响正在执行的计划，先关闭接入、排空或明确标 unknown；离线修复期间只有工具式 exclusive store maintenance，不允许与在线 writer 同时存在。

### 7.1 Core 到 AgentExecution 的 typed driver

正式 core driver 通过当前 schema 1 的 `WorkerDispatchRequest` 兼容新增字段发送可选的 `WorkerExecutionSpec`：它绑定最终 `ExecutionPlan` 的 digest、`ActionIntent`、backend、scope、affected resources、timeout 与 output budget。它不携带解析后的 secret、任意环境、程序路径或新的授权字段；Host 必须逐项核对 `WorkerJob`/`WorkerPermit`，并在隔离器之前重新验证 digest、expiry、authority epoch 与当前 worker 配置。没有 spec 的旧请求仅保留控制面兼容，不构成已接入 core driver 的证据。

Host 把经过验证的 spec 写入该 job 专属、受保护的运行目录，通过固定的 `FORME_WORKER_EXECUTION_PATH` 交给已注册 launch profile；子进程不得读取兄弟 job、brain、keys、管理 journal 或 Web 凭据。写入、启动或回执不明均保留原 job 为 `Unknown`，probe/cancel/result-read 只查原 job，不能换号重做。`WorkerBrokerTransport` 只负责 AgentExecution 的 admission/probe/cancel/result manifest/chunk wire 调用，不拥有 permission、不重新规划、不调模型。

#### 7.1.1 结果读取通道

worker 的 stdout/stderr 不是结果事实源。受管 Host 为每个 job 提供固定的、不可由 worker 改写的 `FORME_WORKER_RESULT_PATH`；worker 只能向该受限文件写有界正文。Host 在观察到终态后按以下顺序执行：读取并校验实际文件、按 `WorkerResultBinding` 封存不可变工件、追加 `WorkerResultManifest` 到产品 worker journal，最后追加原 `WorkerReceipt`。任何读取、摘要、绑定或持久化失败都保持原 job `Unknown`，不能用 worker 自报的 `safe_result_ref` 合成成功正文。

结果 DTO 是 `WorkerResultBinding`、`WorkerResultManifest`、`WorkerResultRead` 和 `WorkerResultChunk`，均带 `schema_version`、`deny_unknown_fields` 和 owner/job/action/scope/plan/permit/authority/nonce 绑定。manifest 明确区分 `Available`、`Empty`、`Pending`、`Missing`、`Corrupt`、`Cleaned`，并同时记录真实 `WorkerOutcome`；正文总量同时受最终 output budget 与 64 MiB 上限约束，单次 chunk 不超过 256 KiB。读取只接受 opaque binding 与 manifest digest，不接受路径、URL、程序、环境或新的授权参数；Host 每次读取都复核文件长度和整体摘要，跨 chunk 由 offset/next_offset/finished 重组。

AgentExecution 只读路由为 `GET /v1/agent/workers/{job_id}/result`（manifest）和 `POST /v1/agent/workers/{job_id}/result/read`（chunk）。两者只允许 AgentExecution credential/peer，Web、OwnerMaintenance、worker 均不能直接访问；Web 若需要展示产物，必须通过既有 core/产品授权投影。未知副作用只能读取原 job 的 manifest/probe，不能因结果缺失、超时或响应丢失新派发。

#### 7.1.2 ProductionRuntime worker adapter

显式 worker binding 的版本、endpoint、epoch、profile、backend 集合纳入既有 composition capability snapshot 的规范化摘要；credential 值/路径不入摘要，缺 binding 时保留原算法。恢复审批仍核对原 composition，不把旧计划静默改绑到另一 Host。真实 transport 按自身 credential 对应的安装 authority ref 拒绝外来 manifest/read。

安装 binding 的 `backend_kinds` 是显式支持集合，缺省为空；它是能力注册的必要条件，不代替 permission、Host admission 或真实平台证据。最终计划 `timeout` 不随传输改变：spec/journal 以 `deadline - permit.issued_at` 校验原时间窗，准入仍拒绝已过 deadline 的请求，执行只使用 `min(timeout, deadline - now)`，不因传输/排队延长许可。core 读取结果时同时核对原 observation 的 receipt/result ref、最终 output budget、每个 chunk 的 manifest digest/offset/长度/终止位置；整份正文验证之前不发输出或完成事件。

结果组装以单调时钟限制 manifest/chunk 的整体预算（最终 plan timeout 与 30 秒的较小值），在每次有界 transport 调用前后核对，并限制最多 4096 个 chunk。单次在途调用受原 transport 超时约束；预算用尽保持原 job Unknown，不接受迟到正文、不重派，也不启动无法收束的 IO 线程。

受管产品的 `ProductionRuntime` 通过一个受保护的 managed worker binding 装配 `WorkerBrokerClient`，再以既有 `ExecutionBackendRegistry` 注册按 backend kind 分派的 worker adapter。binding 是安装配置的一部分，至少包含 `schema_version`、endpoint、AgentExecution credential 文件、`authority_epoch` 和 `sandbox_profile_ref`；它不接受模型、Web 或 `ActionIntent` 提供的 endpoint、credential、程序路径或 profile。Windows managed 只能使用安装派生的 named pipe；loopback TCP 只用于明确标记的开发/协议验证和当前有限 POSIX 路径。

adapter 在 Harness 已完成最终 plan/policy/approval/nonce 检查之后，生成确定性但一次性的 `WorkerJob`、同 digest 的 `WorkerPermit` 和 `WorkerExecutionSpec`。`WorkerExecutionSpec` 只复制最终 plan 的 intent、backend、scope、resource set、normalized-action digest、timeout 和 output budget。dispatch 是唯一可能产生副作用的提交；成功后只对原 job 做 bounded probe、owner cancel 和 result manifest/chunk read。dispatch 响应不明、probe/read 失败、manifest 与 job/permit 不匹配、正文缺失或 `Completed` 没有可验证结果时返回既有 `ActionOutcomeUnknown`，不改成空成功、不创建新 job。

受管 binding 缺失、endpoint/credential 无法验证、epoch/profile 与 Host 不一致，或目标 backend 没有对应的真实隔离/结果能力时，相关 capability 在 composition manifest 中标记为 `Unavailable/Blocked`；绝不在受管模式降级到 brain 账户的进程内 `FileBackend`、`ShellBackend`、`McpBackend` 或其他执行器。开发 `ProductionRuntimeConfig` 仍可使用原进程内 backend 做单元和协议测试，但该路径不能作为安装产品或原生平台通过证据。

当前实现使用 Host 私有结果目录和独立 manifest/data 文件，journal 只保存绑定和 manifest，不复制正文。应用层加密必须接入产品执行数据域的真实 key resolver 后才能宣称完成；私有目录权限不是应用层加密的替代品。开发 Process worker 已提供受限结果文件和真实分块读取证据；该证据不提升 Windows/Linux/macOS 原生隔离、ProductionRuntime 或 IP10/IP24 的状态。

结果保护使用已锁定 ChaCha20-Poly1305，为每个 manifest 分配独立随机 key/nonce，AAD 绑定完整 manifest digest。Host 执行数据域的 key resolver 与 result store、worker runtime、workspace 和 backup 分离；读取不分配 key，旧明文、缺 key、密文篡改或绑定替换均拒绝。文件 resolver 的安装 ACL、OS 密钥密封和原生服务身份仍分别取证，应用层加密不替代它们。

隔离器在 `observe` 返回终态后保留结果源；Host 加密封存并持久化 manifest 后调用内部 `result_sealed` 完成隔离清理，最后才追加 worker receipt。AppContainer 使用独立低完整性结果目录，不把输出混入 workspace 回写；封存、清理或 journal 任一阶段不明都保留原 job 的 Unknown 恢复边界。

Host 工件和未核验正文不直接成为脑事实；完整核验后的执行观察继续通过既有 Untrusted `ActionOutputDelta`/完成事件进入主脑内容保护与生命周期治理，不能把“产品事实分域”解释成丢弃正式运行所需的观察。取消结果引用绑定原 job/取消回执，保留真实 Cancelled/Unknown outcome。AppContainer 在 Drop/启动恢复时仍先终止树并撤销 ACL/profile；pending/sealed 交接未闭合则保留源目录、阻断准入，不重派或清掉未知现场。

这条接缝闭合的是 core→broker 的协议和数据边界，不等于平台级沙箱。Windows `WindowsJobWorkerIsolation` 现在提供了真实 Job Object adapter，并以 kill-on-close 和进程首次执行前接管证明进程树生命周期；Windows managed Host 还会在加载 worker 配置前证明固定 SCM 入口与当前 `LocalSystem` 身份，再组合 AppContainer、Job Object 和 per-job workspace overlay。缺少受管配置、SCM 绑定或 `LocalSystem` 身份时仍 fail closed；该代码接入不等于真实安装、服务账户/peer、ACL、逐 job 文件/网络/credential scope 或桌面会话的完整产品证据。Linux 已加入 `LinuxSystemdWorkerIsolation`：受管 Host 先验证 root、固定 `forme-host.service`、systemd 控制面和 `forme-exec`，每个 job 使用私有 workspace 副本并由 Host 核验回写；当前仅有目标交叉检查和通用回归，尚无 Linux 原生服务/账户/回写运行证据。macOS 已接入 `MacOsLaunchdWorkerIsolation` 的代码路径：受管 Host 先验证 root、固定 `com.forme.host` LaunchDaemon、`launchctl`、`sandbox-exec` 和 `_formeexec`，每个 job 使用私有 workspace 副本，由 Host 核验回写，网络 shell 在当前无 scoped adapter 时拒绝；当前没有 macOS 主机上的 LaunchDaemon、账户、sandbox、TCC、安装包或回写运行证据，IP10/IP24 仍需原生验收。

24.2 控制面原型将维护与执行放在不同的 loopback listener，路由与凭据跨域使用均拒绝。受管 Windows service 只有在固定 SCM/`LocalSystem` 身份和受保护 worker 配置同时成立时才进入 AppContainer/Job/overlay composition；缺少任一条件或仍处于前台开发模式时保持原有 fail-closed/测试边界，不能回退到普通高权限子进程。该 composition 仍不替代原生安装、core peer、服务账户/ACL、网络/credential/session 和 Linux/macOS 平台证据。配置/路由细节见 prd/24 §4.1。

Windows managed Host 的 AgentExecution 不使用 loopback bearer-only 接口，而使用由 `install_id` 确定性派生的 `\\.\pipe\forme-agent-execution-v1-<install_digest>`。named pipe 的受保护 ACL 只允许 LocalSystem 与 `NT SERVICE\\forme-brain`，并拒绝远端客户端。Host 在 HTTP framing 之前绑定连接的 client PID、Brain Service SID 和安装清单当前 active release 的 `forme-gatewayd.exe` image path；这三项不能由请求内容自报或替换。应用层 bearer 仍保留，作为第二道校验。named pipe peer 证明失败时只拒绝该连接，不能降级到 TCP 或普通子进程；只有显式 `--development-config` 的非受管前台运行可以继续使用 loopback HTTP 做协议测试。该原生接缝只闭合 Brain→Host 的 OS peer 身份，不单独证明 IP10/IP24 或完整 worker sandbox。

Brain 也必须在发送任何 HTTP/bearer/job 字节前验证服务端。管道使用 identification-only SQOS 打开，服务端 PID 必须等于只读 SCM 所见的固定 `forme-host` Running own-process/LocalSystem 服务 PID，实际 image 必须位于当前 core 的同一 release 目录并名为 `forme-hostd.exe`。同名管道被占、SCM/进程查询失败或身份不符时零凭据发送，不回退 TCP。Host 校验 Brain Service SID 时先将 primary token 复制为 identification token，再检查 membership；不扩展既有 Win32 审计文件或引入新的安装授权。

Computer/交互 PTY 需要特定 OS 登录会话 helper。helper 绑定 session id、OS user、desktop grant 和 TTL；不从 Web payload 指定任意桌面。锁屏/注销/TCC/Wayland 能力缺失会改变可用性；在另一台常开服务器上运行大脑，不自动赋予操作用户电脑的权限，跨机继续复用 M4 executor 治理。

#### 7.1.3 有限文件 worker

`forme-file-worker --installed-file-worker` 是现有执行 crate 内的一次性、无模型/网络/子进程的独立文件镜像，直接编译共有文件模块而不链接整个执行库；桌面/截图等 DLL 不进入该镜像的初始化链。`forme-executord` 的既有 M4、桌面 helper 和历史文件入口兼容保留。Host 从 exact plan 的 overlay `WriteScope` 派生 versioned `WorkerFileTarget`，绑定 job、plan/normalized-action digest 和安全相对路径，写入本 job 只读输入并通过固定环境项传递。worker 只对私有副本执行 Read/Write/Delete，不能重规划或用原逻辑绝对路径直接打开 owner workspace。Host 的原变更集核验、回写、结果 AEAD/manifest/receipt 和 Unknown 边界保持不变。完整输入/资源/拒绝与验收细节见 prd/24 §4.1.1d；入口存在不等于安装自动配置或平台/IP 通过。

#### 7.1.3a 受管输入与生产 PTY

安装 worker 的 `ContentRef`/`SecretRef` 输入沿 `WorkerExecutionSpec.input_grants` 的独立 `WorkerInputGrantV1` 接缝传递。grant 必须绑定原 job/permit/plan/nonce/deadline 和 closed input path；Content 通过 AgentExecution peer 有界分块读取并核对原始 digest，Secret 通过 Host executor-local opaque slot 在最后一跳解析。Host 不向 worker 暴露 `SecretRef` identifier、key、owner 环境或原始内容目录；取消、撤销、过期和删除先阻断读取，再按数据 fence 清理副本。输入读取结果不明或清理不明保持原 job Unknown，不新建替代 job。

生产 PTY 使用固定 `sandbox:installed-pty-v1`，仅在真实 worker isolation、固定程序/cwd、无环境继承、Low AppContainer/Job/ConPTY 进程树 custody 和输入 grant 全部就绪时注册。stdin/environment 不接受 Literal；secret redaction、输出 budget、取消、后代收束和可信退出状态必须逐项取证。PTY 不获得网络、代理、brain/Host journal/key、桌面用户或任意 child 权限，生产 Linux/macOS 继续不发布。

安装侧装配沿 PRD24 §4.1.1e：新 Windows 安装仅 provision 当前 release 的有限文件 profile 与默认 workspace 映射；Host 核验后通过原配置 revision/journal 持久化私有 state 9，物化现有 worker binding 和独立的只读 policy roots。旧配置/历史物化字节保持，只有新的 owner 配置命令提交投影；未映射 workspace 不启用 File，真实 SCM 连通另验。此路径不新增公开设置、脑事件、依赖边或进程内 fallback。

#### 7.1.4 恢复静止的资源守卫

恢复 callback 只能在 Host operations → `WorkerIsolation::with_quiescent_resources` → 原 worker journal 核验之后执行，实际资源守卫贯穿 callback。新方法缺省拒绝，不能从空日志或调用者回执取得静止证明。AppContainer 保持空 children registry 与原 lease writer 排他，拒绝 recovery-required、poisoned、原件/内存水位不符或未 cleanup lease；其他 adapter 持自身 children 排他且仅接受空 registry。原件重放有界、保留原锁/字节/位置，异常拒绝后续变更；startup lease gate 沿用同一核验。callback 不得重入控制方法。细则与签名按 PRD24 §4.1.4 及[已确认协议](proposals/installed-worker-native-quiescence.md)，不改变历史证明、POSIX 发布或 IP 边界。

### 7.2 交互会话 helper 协议

交互 helper 是 `AgentExecution` 的一个 placement adapter，不是第四个服务大脑。Host 负责创建、绑定、撤销和回收；helper 不拥有 policy、model、brain store、keys、EventStore 或安装管理能力。协议对象均为产品侧 DTO，带 `schema_version`，由 Host 的 session journal 单写者保存，不新增 brain `EventKind`。

一次桌面动作的完整链路固定为：

1. Harness 根据当前 `Computer`/交互 PTY intent 生成最终 plan，并执行 policy、permission、AutonomyEnvelope、CompetenceGate、approval/nonce 和 `plan_digest` recheck。
2. Core 通过现有 `WorkerJob`/`WorkerPermit` 向 Host 发出 exact dispatch；其中附加的 session binding 只能引用已验证的 `desktop_grant`，不能携带浏览器自报 OS session 或替代参数。
3. Host 校验 `owner_ref/action_ref/plan_digest/authority_epoch/nonce/deadline`、grant、OS peer、真实用户 session、session generation、liveness、锁屏/注销/TCC/portal 状态和 helper capability allowlist，然后才向 helper 发 exact one-shot action。
4. helper 只执行已允许的有限动作并返回 `Committed/Failed/Cancelled/Unknown` receipt；Host 将其绑定到原 job。任何写入/启动/回执不明均保留原 job 和原 session journal，core 看到的是既有 Unknown 语义。

`DesktopSessionBinding` 至少包含 `schema_version, grant_ref, owner_ref, os_user_ref, os_session_ref, session_generation, desktop_ref, action_ref, plan_digest, authority_epoch, nonce, capability_set, issued_at, expires_at`；`DesktopSessionObservation` 至少包含 `state, liveness, observed_os_user, observed_session_generation, receipt_ref, reason_ref, observed_at`。不传 secret、任意程序路径、环境变量、原始 cookie、brain path 或可扩大 scope 的字符串。

状态迁移是受约束的：`Absent -> Starting -> Ready -> Revoked/Expired/Unavailable -> Stopped`；动作则是 `Pending -> Started -> terminal`，`Started` 后若 helper/Host/OS 失去可信终态，只能是 `Unknown`。`Unknown` 不可由 lease 到期、服务重启或重新登录自动改成 `Cancelled`/`Completed`，也不可自动重新 dispatch。新登录会话产生新 generation，旧 grant/nonce 全部失效。

平台实现边界：Windows 用真实登录用户的 session/token 与受保护 desktop peer；LocalSystem Host 不能直接输入用户桌面。macOS 由登录用户会话中的 helper 承担 GUI/TCC，LaunchDaemon 不越权操作 GUI。Linux 绑定用户 session，并明确 Wayland portal 或 X11 display/authority；无桌面、锁屏、注销、会话切换、TCC/portal 不满足时，交互能力是 `Unavailable`，非交互任务继续。helper 启动/注册、liveness、grant/revoke 和 receipt 记录在产品 journal，脑事件仍只由 core EventStore 写入。

IP11 的正向证据必须同时证明真实 OS 用户/session、真实 peer、exact plan/permit、桌面动作和 receipt；反向证据必须覆盖注销、锁屏、会话切换、TCC/portal 拒绝、过期/重放 nonce、参数/digest 替换、helper 失联以及 `Started` 后无终态。受控 fixture 或服务运行截图不能单独关闭 IP11。

Windows 原生实现只允许拆成两个独立的受审计边界：`windows_desktop_session_native.rs` 负责由 LocalSystem Host 查询 WTS session、用户 SID、AuthenticationId/logon generation、连接/锁屏状态，并以真实用户 token 启动固定活动发布的 helper；`windows_desktop_helper_peer_native.rs` 负责 helper 私有 named pipe 的受保护 peer 身份核验和有界 IPC。两文件都只能返回 safe Rust 的 typed session/observation/receipt，不向上层暴露裸句柄或任意路径、命令、环境。当前生产装配代码已接入该 adapter；缺少固定 SCM/活动发布/真实用户会话/peer 证据时，运行能力继续 blocked/Unavailable，不能回退到 LocalSystem 直接操作桌面。

## 8. 数据、密钥与已有数据接管

首次认领已有加密脑/备份时，数据复制到安装派生的新空目标，先保留绑定原 operation/候选/账号承诺的 durable intent，再取得独立复验的准备回执。revision 0 配置 CAS 后，固定离线 verifier 重读实际目标、配置快照和恢复授权水位；Host 持久化 `BootstrapDataBindingConfirmationV2` 后才追加 activation 并签发 `SignedBootstrapClaimActivationV2`。Web 的原暂存账号事务只接受该签名结果。具体字段、签名域、过期后的原号只读重取及中断拒绝规则按[已批准的衔接协议](proposals/installed-bootstrap-data-activation-composition.md)；此离线数据激活不宣称 ProductionRuntime 已启动或 BrainReady。

数据保护复用 architecture/09 §11 与 canonical §28.7：成熟 AEAD、内容引用、安全 resolver、真实删除和一致性备份。Windows 使用适于服务身份的 OS 密钥保护与 ACL；macOS 使用服务可访问的系统级 key protection；Linux 基线为 root/brain 限定的 key storage，可选 TPM/硬件密封。单纯文件权限不应宣传成抵御 root 或整机磁盘被盗，相关风险与全盘加密建议必须如实显示。

登录口令不作为唯一解密材料，否则无人登录重启无法工作。密码恢复不重新生成 brain master key。备份不包含原始 resolver/private key；首次设置提供独立恢复材料的导出/托管选择，需近期认证或本机管理确认，使用成熟加密封装并与备份分开保管。跨主机恢复必须先验证 key 可用；没有恢复材料时明确不可解密，不自动创建新 key 当成功。

历史 plaintext 迁移仍先备份、在新目标完成加密/完整性核对并显式 authority 切换；原件保留状态与擦除限制照实报告。日志/认证库/临时上传/浏览器缓存也必须纳入 retention 与泄漏检查，不能只保护 brain 表。workspace 原始文件的保留/删除范围由 owner 指定，不能把 crypto-shred 误报成外部资料全删除。

## 9. 升级、恢复与卸载

统一操作阶段：`Planned -> Validated -> Quiescing -> BackedUp -> Switching -> Checking -> Committed`；失败进入 `RecoveryRequired` 或在可验证安全边界回退。每阶段先记 journal intent、再执行有限动作、核对实际状态后记 receipt；操作幂等 key 与 expected revision 不因 Web 重连更换。

签名验证覆盖包、UI 和 managed dependencies；兼容性检查覆盖 OS/CPU、disk、schema read/write 范围、config 版本、数据 keys 和 worker 能力。默认提示 owner 在维护时段更新，模型不能自行替换产品程序。更新源不接受聊天内容提供的任意地址。

排空先停止接收新 run/tick/worker claim，已有动作等待已知终态或 explicit unknown，取得一致性备份并释放唯一 writer。Web 保持显示维护状态；必要的 Web/broker 自更新由 OS/安装事务完成，短暂不可达如实报告，恢复后同 operation 可查询。Windows 文件占用需 staging/受控重启或标记 reboot required，不能覆盖正在运行的文件。

Binary rollback 只在 schema/config 兼容时允许；不兼容进入新路径恢复流程。restore 从 manifest/checksum/event continuity/replay 验证，到 owner 明确切换 active data ref；原库保留。任何恢复都不能抹去外部已发生动作，旧计划/nonce/authority fencing 必须失效并经既有恢复扫描处理。

恢复后的执行授权边界与活动数据配置按 `prd/24 §4.8`：store 封存每 run 的恢复水位，不改历史事件/旧 lease；旧 run/intention/route 只读核对、取消和重新规划，不能复活旧执行。Host 将新路径、原 vault 与期望边界一同写入 revision/CAS 配置事务；保存模型不能退回旧脑。完整切换仍须走全部生命周期阶段，离线候选不等于 CommitRestore 完成。

卸载默认移除产品 binaries/services/session helpers/firewall 与注册项，保留 owner brain/备份/workspaces/恢复说明。主动删除数据是另一项显式确认、范围预览和可验证生命周期操作；不递归删除 owner 自选的项目根或其他程序目录。

### 9.1 备份/切换前的独立恢复裁决

`AbortBeforeSwitch` 不属于普通 MaintenanceKind，也不能经通用 stage transition 把升级改成成功。版本化的 `ProductReleaseRecoveryRequest/View/Verification` 使用独立配置域路由和 owner 密码重认证；Host 在配置→worker→产品 journal 的一致互斥顺序下核实原操作、过期接管、源基线、SCM/updater、完整固定程序和配置摘要、原数据独占检查。原数据 worker 在 receipt 落盘前保持原库锁，恢复通道只 Inspect/Release，绝不 Backup。

在原接管进入 Quiescing 前，只有 Brain 已停止且 worker 已静止时，才可保存 `ProductReleaseRecoveryBaseline`：原 takeover/command、六个固定程序、固定配置、三个服务登记与 updater、worker journal 水位、实际 owner/store/schema/数据库摘要/事件水位。Brain 仍运行的正常升级不伪造可离线基线；没有基线的历史/该类中断不在自动裁决范围。当前观察必须逐项等于原基线，不能把状态为 Stopped 本身当零副作用。

产品 journal 的 schema 2 新事实为 `ReleaseRecoveryBaselinePrepared`、`ReleaseRecoveryIntent`、`ReleaseRecoveryCommitted`；新 reader 逐行验证历史原 hash，首次 v2 后不得降回 v1。一次 committed fact 原子使原升级 Aborted、新恢复决定 Committed，历史原记录不改；原操作不再占管理互斥，工作准入仍需正式启动和 readiness。恢复 intent 自身占互斥；同义重发只查，专用 verify 才能重核原决定，任何核实失败保留未决。旧 reader/updater 不支持新事实；实际安装程序迁移、旧操作缺基线的处理需另备精确管理员计划，不现场补造历史。

### 9.2 缺基线旧安装的独立历史审查

按 owner 已批准的[精确历史协议](proposals/installed-legacy-release-recovery-review.md) §6–9 实施。它不复用正常恢复的 evidence/baseline 含义：原 journal 与历史档案、原代码审计、服务/程序/配置/worker 连续性、已签名管理修复和当前独占检查分别核实，报告分 Verified/Rejected/Unverifiable。报告签名使用受保护预置的独立审查公钥，不接受包或 Web 自带信任根。实际原生 collector 未完成时不产生 Verified。

新 intent/commit 只进入产品 journal schema 3；旧 reader 拒绝，历史原记录不回写。只读报告与 owner apply/verify 分离，执行前重查、原号幂等、CAS、全局维护互斥和 Unknown 边界与正常路径同等严格。管理程序修复与业务 active release 分开绑定，不能暗改初始安装清单。协议和隔离验证不授权本机 Apply。

## 10. Web 状态与交互架构

前端采用 React + TypeScript + Vite，构建静态资源，版本绑定整个产品 release。布局借鉴 DeepSeek，复用须符合 [frontend-reuse-policy](../compliance/frontend-reuse-policy.md)；不带 Cordis/上游 RPC、内核、插件架构或服务端。

五个工作面由同一个 Web API client、认证/session store、event reducer 和错误处理驱动：对话；工作空间；收件箱；记忆与认知；设置。细节由 prd/26 固定。共享对象只从安全 DTO 生成，不把 Rust 内部对象或 raw SQLite 暴露到页面。

认知文字纠正由 prd/26 §5.6.3 的 closed 产品适配进入同一 Harness。来源密文、原候选降级/稳定对象撤回、传递重评及低置信纠正候选由 authority store 一次本地多 stream CAS 事务提交，再从既有事件 fold；Web/认证库不参与脑事务。该受限本地原子实现不借用 peer 同步接口、不新增 EventKind 或冻结 trait。纠正是 owner 反馈与认知失效，不是结构化权限/信任补丁或稳定认知直接覆盖。

前端状态区分 optimistic/pending 与 server-acknowledged。只允许本地保存无秘密草稿和 UI 偏好；脑数据不作为可继续执行的离线私有副本。event reducer 按 run 内 `stream_seq` 与 event_id 去重，跨 run 列表使用服务端 opaque page cursor，不能把 ULID 或 ts 当全局顺序。

浏览器提交普通主动建议处置后，Web 身份库在转发主脑前持久化 owner-scoped 的封闭原命令恢复记录，绑定原 command key 与规范化命令摘要。登录后的收件箱可读取当前 owner 的未决命令并与 inbox item 按 run/proposal 关联；若对应建议已不在当前投影中，仍显示安全的待核实条目。用户必须显式选择“核实原处置”，按原命令原 key 重发；页面加载不自动执行。只有主脑返回绑定一致的明确终态，或原命令收到该建议入口确定的执行前冲突（HTTP 409），才条件删除记录；Unknown、其他 HTTP 错误、超时、断线和服务不可用均保留。此 409 例外不能扩展到其他业务动作。记录不含自由文本或凭据，不写脑事件/脑表；脑事件仍是建议处置结果的唯一事实源，浏览器不持久化该恢复队列。

SSE 重连使用权威 cursor；gap/retention 时重新取 snapshot + watermark，不能漏掉审批/终态。未确认提交用原幂等 key 查询/重试；不能以 UI timeout 推断 core 未执行。页面只展示模型公开输出、已记录 decision rationale、动作、证据和结果，不索取或伪造隐藏 CoT。

项目状态来自主脑的固定事件视图，包含权威 project digest、checkpoint、活跃路线、长期监管开关/版本与有界 review 判定；Web 不推断主脑已经思考或生成新路线。监管开关以既有 DecisionTraceRecorded 的 typed orchestration 事实保存，历史默认启用、空新增投影不改变旧 digest；背景快照和最终 route append 都检查暂停状态。owner 暂停只阻止后续自动规划，当前运行取消仍走原 control。工作空间选择、charter/项目修订与 jobs 列表均使用正式 API，不构造项目私有脑或浏览器 scheduler。具体协议见 PRD26 §4.7。

#### 目标工作区与角色

报告摘录由 owner 从已完成的 UserTurn 或 Schedule 运行选取连续原文。主脑核实会话、工作范围、终态、来源正文和全文摘要后，通过同一单写事务保存受保护材料、工作记忆、判断框架候选与无正文回执。候选保留 owner 选取的证据，模型文字不能充当独立核验。来源指向原始 RunComplete，工作台将核实后的 origin_run 与本角色运行清单比对，审阅仍绑定主脑记忆认知流。重复命令严格匹配原绑定，禁止重放造成第二个候选。

普通动作入口拒绝远端后端。联邦入口按已登记会话限制查找唯一适用的章程，核对范围、放置和能力，批准前与领取租约前复查。派发标记和租约联合查询必须按租约主键验证并打开受保护内容，重复写回保留既有证据依赖关系。派发之后的撤权不改变已发生的事实，恢复沿原租约核对回执与独立观测。

新增 owner 专用 POST `/v1/brain/workbench/remote-check`，Web 桥核对命令号，主脑从原运行的 SessionBound、ActionStarted、ActionOutcomeUnknown 和受保护恢复记录核对归属、意图及租约。请求不得携带执行参数、执行端地址、观测或结果。仅对已尝试派发的原动作进入既有联邦恢复流程，使用主脑配置的回执源与独立观测源，已结束时不联系执行端。响应仅返回核对对象和已观测事件序号，不返回驱动内部数据。查询可重复，结果以刷新后的主脑事件为准，不引入新的脑事件或执行通道。

新角色会话 ID 由 `session:bot-v1:`、角色键、冒号与原命令摘要的十六进制部分组成。角色键是 workspace、目标 ID、角色名和十进制起始修订字符串组成的 JSON 字符串数组对 UTF-8 求 SHA-256 的小写十六进制值。键只用于匹配限制。沿用工作区章程 constraints，`bot-run:<键>:blocked|local|peer:<执行端>` 选定限制，`bot-allow:<键>:<能力>` 声明子集，`bot-map:<键>:<旧会话>` 绑定已验证的历史交办。无独立授权表。明确限制不得使主脑放宽任何一条规则。旧会话编号不变。执行前读回当前章程，未获许可、执行位置不符或范围不符时不能派发。远端沿用原联邦放置、租约、回执和未知结果处理。

多目标排队只使用现有 WorkspaceCharterChanged 与项目编排台账。工作台通过原有章程 CAS 维护队列容量、总预算和各项目优先级。监管周期对各范围的到期候选按优先级、截止时间和引用排序。基于当前台账检查容量、占用预算和范围冲突，单写者在写入 RouteDeclared 时用当时有效的章程与台账重查。未设置 queue 的旧章程保持原有容量行为。排队和限额均不自动执行外部动作。

档案扩展只承载 owner 主动填写的角色风格和工作偏好，使用工作区命令的版本检查与去重。角色没有独立的长期记忆存储。资料由既有 ArtifactCatalog、记忆由 Memory 和 Cognition 投影提供。Bot 的活动视图把连续有效的交办会话与 UserTurn、已登记的 Schedule 运行相交，再用确切运行编号和范围关联主脑证据。审核与撤回沿用主脑的 WorkbenchReview 和 EvolutionGovernor。无归属、失效范围、未知版本或不一致的分页快照不允许据此处置。

周期计划由有限个独立的 At 意图组成。每条沿用原任务编号去重、领取租约、到期、取消与运行结果，主脑保留同一角色交办的完整时间表快照。网关核对重复方式、日历间隔、时区偏移和命令编号，拒绝错序、跨次错配和越界。Web 只在用户提交时登记各次，查询时按系列 ID、会话和相同内容核对归属，不写第二份状态。每次独立提交，不承诺跨次事务。重读只显示实际已登记的事实。补齐与停止均显式操作，先读最新状态，不改写已领取、过期或已终止的次数。

定时分析复用 ScheduleCommand、原子意图存储、常驻调度器与 ProductionRuntime，Web 没有定时执行器。网关读取当前 owner 的交办和目标快照，生成以 bot-plan: 开头的固定命令编号、原会话、实际范围、用户输入来源和限定的分析模板。能力和权限集为空、动作预算为零、仅允许分析、风险上限 Low。主脑在安排和触发时校验全局自治范围。提交时冻结职责与要求，后续变更不回写旧命令。对已发出的命令，先按原编号、时间、会话与内容查询并核实，不按新编号自动重试。普通 Web 计划入口不得写保留编号或挪用 Bot 交办会话。报告读取核对 Schedule 来源、范围、会话和运行编号，不挂接到普通 UserTurn 的成功状态。

Bot 能力页只读现有产品设置、工作台归属和主脑事件。设置按来源分别读取，精简为范围、名称、启用状态及 MCP 工具清单，保留各自修订与待重启标记。未读取或版本无法校验时不推断已关闭。交办选择复用 owner 会话和最近提交关联，按目标、角色、起始修订与范围过滤。读取前重新检查运行摘要，事件必须完整覆盖该摘要的序列上界，按 stream_seq 排列。审批与动作各自报告原事件，禁止按相邻位置推断二者因果关系。只在当前面板内存中保留精简投影，不能写入第二份权限账本。

角色设置与目标共用修订、命令摘要和事务。缺省字段不参与旧命令序列化。服务端按名称连续出现的起始修订核对身份，忽略写入方提供的起始值。同名已有设置不可通过省略字段清空。绑定新运行命令时在同一事务内读取归属和当前目标，校验 owner、范围、角色连续性、接单状态、项目关联与预算。命令已绑定时仅允许完整原请求核实，禁止将新配置套用到已受理操作。只有明确发生在命令绑定之前的角色拒绝才能解除前端待核实状态。

动作预算复用 RunRequest 与 Harness 的 ActionPlanned 计数。对带预算的 UserTurn，Harness 在自生成的运行编号内使用带版本的受限命名空间，保留原命令键和去重语义。恢复时从受理事件所属运行读取原始上限，按已计划动作数饱和扣减。损坏的受限标记不得回落为无限额。客户端始终将运行编号当不透明引用。此约束只收紧本轮调度，不扩展审批、权限或调度器的授权范围。

身份库 v12 增加每个交办会话一条不可改写的归属记录。关联只保存 owner、会话、实际范围、目标 ID 与修订、当时的角色名和项目引用。它与会话在相同事务创建，重用原命令表并独立区分普通会话与交办请求的摘要。角色更名、项目移出和会话归档均不重写历史。追问复用原会话和原范围，禁止重绑至其他范围。关联不产生运行、权限、审批或脑事件。运行引用从原 Web 提交记录按受理顺序取最新一项，结果和待决状态仍归主脑。旧版会话保持未关联。

目标工作区是 Web 工作台的 owner 组织设置。工作区按独立 ID 标识，显式绑定一个已登记的 WorkspaceRef。同一范围可用于多个目标，界面必须显示共享的实际范围。已保存的名称、目标简述、工作流、角色职责和项目引用由 Web identity 独立管理。工作区可引用多个既有项目。项目有效性通过主脑项目快照与范围精确匹配，失联引用暂停使用。长期监管、运行、记忆、能力和审批仍分别由原有权威维护。保存设置时只更新工作台元数据。

主脑规划在既有正式会话中执行。结构化导入只接受角色名称、职责和流程，绑定范围、目标和项目一律由 owner 选择。对话内的建议绑定编辑中的工作区 ID、范围和目标文本，变动后应重新规划。交办生成可见草稿，首条消息或首个附件创建会话时传入选定 workspace，后续提交沿用服务端会话解析、请求绑定与 Harness 检查。只有实际路线节点能报告执行角色和进度。工作区中的 Bot 模板本身不签发 grant，不申请后台执行，也不声称 Codex 或 Claude Code 已运行。

身份库 v11 存储工作台设置和命令摘要。该库可独立于主脑工作，负责字段格式、owner、版本和范围不可变性，不具备签发项目归属证明的能力。工作台在保存和初次交办前读取相同修订的账本与监管快照，逐项校验项目引用和所属范围。主脑仍在真实运行入口检查范围和所有授权。附件沿用会话级加密目录，显式范围须为默认范围或具备已登记的约束。目标组织层不会将项目描述变成可执行路线。

Markdown/HTML、附件、产物预览按不可信内容渲染。严格 CSP、无任意 script/raw HTML、链接协议校验、iframe sandbox/独立下载授权；artifact 只能通过授权 ref 访问。provider key/内部 bearer/数据 key 不进入 JS bundle、localStorage、诊断包或前端 telemetry。

## 11. 联合实施与不漂移约束

1. prd/24 先建可安装/可恢复的宿主底板、OS 服务、隔离与 journal。
2. prd/25 建认领、账号、配置、内部认证与 Web API；清洁安装不依赖预先配 env。
3. prd/26 建五个工作面与真正的协议交互；联调复用同一 DTO/config/owner。
4. IP24 从正式安装包验收；历史 S/C gates 与当前 release audit 同时保留。

允许 additive product DTO/bin/OS 或前端依赖；每项依赖须许可与供应链检查，但不改变内部 18-crate 图。若需要新大脑 EventKind、冻结 trait、依赖边或突破 core-offline 管理边界，先形成显式架构兼容变更，不能夹带在 UI/安装实现中。完成当前文档不表示这些实现已经存在。

## 12. 已批准的消费者、桌面授权与结果补充

2026-11-09 owner 明确批准三项协议补充并实施。配置 v3 的字段、版本、摘要、事务、边界与拒绝表以[受管设置契约](installed-managed-settings-contract.md)为规范性补充；旧协议保持兼容。桌面授权与截图结果按已批准提案先补齐正式契约，再实施。批准状态不代替组件或安装验收。

桌面授权的正式实施细节见[独立契约](installed-desktop-authority-contract.md)，包括 DTO 精确类型、有界独立 journal、先消费意图后 worker admission 的恢复拒绝表与固定锁顺序。目录观察和执行 helper 启动分离；缺少原签发事实的 binding 不具备准入权。

## 13. 已批准的截图原件输出

原 Screenshot 的 v2 有界输出、Host AEAD/descriptor、core 幂等保护登记及认证工具产物目录按[截图结果实施契约](installed-desktop-output-contract.md)执行。旧桌面/worker/上传协议保持；未完成正式消费者和原生验证前不得报告截图可用或 IP 通过。


## 14. 受管 MCP 的显式发现动作

owner 已批准[显式发现动作契约](proposals/installed-managed-mcp-discovery-action.md)。`ActionParameters::McpDiscovery(ManagedMcpDiscoverySpec)` 单独表示受管 metadata discovery，复用原 BackendKind::Mcp、job/permit、审批与恢复；旧 Mcp 工具调用形状不变。Host 来源和当前设置绑定、有限 catalog、保护原件及重启恢复按该契约执行。安装版不使用 Brain 进程内 discovery，未配置或缺原生隔离时保持 unavailable；不新增依赖边、EventKind 或 unsafe 边界。开发 stdio 的既有协议保持，不能作为受管 fallback。


受管程序来源、owner 注册/撤销、实际文件 custody 和 Host journal 按[程序注册实施契约](installed-managed-mcp-programs-contract.md)落实。该契约细化已批准的受管接入范围；缺实际执行消费者时仍不开放 MCP 启用。
