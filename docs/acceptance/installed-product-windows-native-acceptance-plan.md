# Windows 安装候选的原生验收执行边界

状态：执行计划，本阶段固定使用当前 Windows 11 x86_64 设备验收，不建立或切换到隔离验证机。2026-10-27 已按 owner 批准执行一次本机开发安装及一次限定恢复；安装已产生受保护目录和四个 SCM 注册，Host 启动失败后保留现场，不是 IP PASS 报告。实测与失败边界见[本机安装报告](installed-product-windows-native-install-20261027.md)。承接 requirements/18 与当前安装候选报告。候选必须先核对准确路径、SHA-256、六程序清单和编译回执，不能用旧候选覆盖新代码。

## 1. 当前设备预检与安装路径选择

每个候选先在当前设备执行只读预检，将结果写入本次闭合回执所在目录的 `current-device-preflight.json`。记录候选源码提交、包摘要、现有安装与 active release、四项服务的注册 image 和状态、监听端口、Product URL、固定根及当前权限。受保护字段无法读取时记为 `UNVERIFIABLE`。例如，候选 `c85e194e` 的本机记录位于 `target/product-closure-final-c85e194-release/current-device-preflight.json`。

本机预检是所有原生验收的唯一环境绑定。当前设备已有固定根或服务时，验收必须记录 installation id、active release、服务 image、数据根和待处理 operation，再进入受管升级或恢复流程。首装前置不满足时，预检只产生阻断证据，不能把旧安装或开发服务计为新候选通过。

功能更新后，从统一打包入口生成候选。以下 PowerShell 命令接收该次打包输出的 `pipeline-receipt.json`，将闭合回执与设备预检保存到同一新目录。在仓库根目录执行。

```powershell
$candidate = Read-Host '本次打包的 pipeline-receipt.json 路径'
$runDir = Join-Path 'target/product-closure-current' ([guid]::NewGuid().ToString('N'))
py -3 tools/product_closure.py --candidate $candidate --out $runDir
if ($LASTEXITCODE -ne 0) { throw '闭合回执生成失败，检查本次日志。' }
$preflight = Join-Path $runDir 'current-device-preflight.json'
pwsh -NoProfile -NonInteractive -File tools/current-device-preflight.ps1 -Candidate $candidate -Out $preflight
```

脚本只写 `-Out` 指定的证据目录。它不调用安装器、不停止或启动 SCM、不修改固定根或产品数据，也不读取口令、cookie、bootstrap proof、Provider key 或脑数据正文。受保护的 manifest、active release 和 ACL 在非管理员会话下必须保留 `UNVERIFIABLE`，不能用服务名、HTTP 200 或旧 receipt 推断安装后通过。

根据预检选择后续操作。

- **首装**。在 `C:\Program Files\ForMe` 和 `C:\ProgramData\ForMe` 均缺失或为空且已有目录 ACL 符合约定、四项固定服务均未注册、端口 18765 可用时，按已确认的候选摘要与授权范围，通过管理员/UAC 运行安装器。
- **已有安装**。保留现有服务、数据和 ACL。通过受保护 Host 核对安装身份、活动版本及待处理操作后，按第 2 节的升级或恢复步骤继续。需要停服、替换、卸载或迁移时，绑定具体实例、候选、授权操作及回退证据。首装条件冲突时停在预检，禁止用首装程序覆盖旧实例。
- **逐项记账**。按[验证策略](../requirements/18-installed-product-verification-strategy.md)记录实际覆盖的场景。IP01 中“无 Rust/Node 的目标系统安装”和 IP04 中“清洁、未配置安装”分别需要对应的实测记录。已有开发工具和旧安装的设备可以继续执行适用场景，未执行的首装子项记录为 `NOT_RUN`。

允许的安装副作用应明确限定为：该候选的程序/静态资源和受保护产品目录、固定四个 SCM 注册项 `forme-host`、`forme-web`、`forme-brain`、`forme-release-updater`，以及安装器已定义的服务账户/Service SID、ACL 与恢复策略。前三个是业务服务，updater 是按需维护服务，不增加第四个大脑。初始化阶段只启动 Host/Web，未认领/未配置的 core 不伪装 Ready。

不修改本仓库 `.forme`、现有个人 workspace、模型配置、用户凭据、Developer Mode、系统防火墙或证书信任。测试账号/数据须独立；provider 密钥由 owner 在本机产品界面配置，不进入聊天、源码、截图或报告。未签名候选只能用于本机受限开发验收，不能通过正式签名/IP01 发布门。

## 2. 按顺序保存的证据

1. 预检和包输入：`current-device-preflight.json`、源码提交、包/UI 摘要、签名状态、系统版本、服务/端口和目录前置状态；现有数据不作迁移。
2. 安装与未配置启动：安装器步骤回执；SCM 独立核对注册 image、账户、Service SID、恢复策略和实际 PID；在固定 Product URL `http://127.0.0.1:18765/` 验证初始化可达，core 尚未 Ready。
3. 认领与配置。未认领实例使用测试 Owner 验证首次认领、本地证明与重放拒绝。已认领实例使用原 Owner 登录，核对升级前后的安装身份、配置 revision、实际 Provider 与主脑 acknowledgement。首次认领场景单独记录为 `NOT_RUN`。
4. 非交互工具：经最终 plan/审批调用文件 worker，独立核对低权限 token、隔离文件/网络访问、私有副本、Host exact writeback、加密结果、真实脑事件和副作用计数；拒绝/重放必须为零新增副作用。
5. Web 与恢复：实际浏览器对话/项目/收件箱/认知/设置，断线与双 tab、Web/core 分别重启、core 离线备份核验、原命令核实；不以模型文本自报验证 memory/工具。
6. 服务生命周期：冷启动、注销和崩溃后仍常驻，按有限策略恢复；这些会影响当前桌面会话，执行前与 owner 协调，不能在无人确认时注销/重启系统。
7. 已批准的升级/恢复候选：签名和兼容性预检、排空/备份/一次性 updater 接管、活动程序与数据核验、健康后恢复准入；错误/中断保留原操作及 Unknown，不自动重做。
8. 卸载：另行确认准确目标；移除固定服务/程序并默认保留脑、备份和恢复说明，不把数据清除纳入默认卸载。

桌面 helper 未实现或未经原生验收时，IP11 保持 NOT_RUN/UNVERIFIABLE。完整 IP24 不能由上述部分成功、临时进程或前端模拟转成 PASS；Linux/macOS 保持既有不发布边界。

## 3. 回退与留存

任一步失败停止后续变更并保存安装/产品 journal、原配置、已观察 SCM 状态、包摘要和安全错误引用。写入或副作用不明时不重新运行安装器、不换 operation，也不自动删除目录；使用已经批准的显式诊断/恢复路径。移除本轮新增服务/程序、重试或卸载另需确认具体操作，原件和 Unknown 证据保留。

验收报告按 `PASS / FAIL / UNVERIFIABLE / NOT_RUN / NOT_APPLICABLE` 逐 IP、逐平台填写，记录哪些动作实际执行。报告不含口令、cookie、bootstrap proof、provider key、原始 session token、截图中的个人内容或私有数据正文。
