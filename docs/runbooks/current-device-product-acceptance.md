# 当前设备产品验收规约

本阶段在当前 Windows 11 x86_64 设备安装和验证 ForMe。每次功能更新使用同一份候选完成预检、服务观察、浏览器回归和安装后取证。CI 可以构建或签名候选。签名输入由仓库外的本机 profile 或 CI secrets 提供。

## 1. 生成候选

在仓库根目录运行。日常功能更新只需一条命令，入口会先检查构建空间并复用已有工具链。

```powershell
py -3 packaging/package_windows.py
```

正式安装验收使用签名候选。在干净工作树中执行下列命令，将配置路径和版本号换成本次发布的值。`--result-file` 保存本次构建的回执路径，可在同一 PowerShell 会话直接用于预检。已有 CI 或本机候选时可以跳到第 2 节。

```powershell
$runDir = Join-Path (Get-Location).Path ('target/product-closure-current/' + [guid]::NewGuid().ToString('N'))
$packageResult = Join-Path $runDir 'package-result.json'
py -3 packaging/package_windows.py --release-config C:\secure\forme-release.json --version 1.2.3 --result-file $packageResult
if ($LASTEXITCODE -ne 0) { throw '打包失败，查看本次 pipeline 日志。' }
$receiptRef = (Get-Content -LiteralPath $packageResult -Raw | ConvertFrom-Json).pipeline_receipt
$candidate = (Resolve-Path -LiteralPath $receiptRef -ErrorAction Stop).Path
```

## 2. 在当前设备预检

如已执行第 1 节的签名打包，直接运行下方的预检命令。复用已有候选时，将完整产物目录放在本机，然后执行以下两行选择回执并创建本轮路径。

```powershell
$candidate = (Resolve-Path -LiteralPath (Read-Host '本次 pipeline-receipt.json 路径') -ErrorAction Stop).Path
$runDir = Join-Path (Get-Location).Path ('target/product-closure-current/' + [guid]::NewGuid().ToString('N'))
```

在当前设备运行只读预检。每次复测使用新的输出路径，保留上一次结果。

```powershell
$preflight = Join-Path $runDir 'current-device-preflight.json'
pwsh -NoProfile -NonInteractive -File tools/current-device-preflight.ps1 -Candidate $candidate -Out $preflight
if ($LASTEXITCODE -ne 0) { throw '设备预检失败，查看本次错误后重新采集。' }
(Get-Content -LiteralPath $preflight -Raw | ConvertFrom-Json).first_install_precondition
```

根据 `first_install_precondition` 选择后续步骤。

| 预检值 | 当前设备上的处理 |
| --- | --- |
| `READY` | 两个固定根均为 `MISSING` 或 `EMPTY_ACL_VERIFIED`，四项 SCM 服务均未注册，loopback 端口 18765 可用，当前会话已提权。通过管理员安装器执行首装并采集安装后证据。 |
| `BLOCKED_EXISTING_FIXED_INSTALLATION` | 发现非空根、异常占位文件或已注册服务。先通过受保护 Host 核对 installation id、active release、服务 image 和原 operation。确认是现有实例后使用 Host/updater 的升级或恢复流程。 |
| `BLOCKED_PRODUCT_PORT_UNAVAILABLE` | 记录端口占用情况。端口恢复可用后生成新预检。 |
| `BLOCKED_ADMIN_REQUIRED` | 在管理员/UAC 会话中重新运行本节预检。 |
| `UNVERIFIABLE` | 从 `fixed_roots`、`services`、`installer_port_available` 定位未读出的前置条件，核实后生成新预检。 |

预检以 `source_commit` 和 `pipeline_receipt_sha256` 绑定候选。内容签名回执提供 `candidate_release_digest`。只有包含 Authenticode 安装器的候选才会得到 `installer_sha256`，脚本重算该文件摘要并与签名回执核对。未签名 fast 安装器的摘要见对应 `native/native-build-receipt.json`。预检的 `authenticode_status` 摘自已有签名回执，`formal_signing_acceptance` 固定为 `NOT_ASSESSED`。

`installation_manifest` 在可读取时报告 `installation_id` 和清单中的可选 `active_release`。`active_release_host_evidence` 和 `pending_operation` 在只读预检中均为 `UNVERIFIABLE`，已有安装的实际活动版本和待处理操作由受保护 Host 单独核实。发生中断时沿原 operation 查询并保存回退证据。[原生验收计划](../acceptance/installed-product-windows-native-acceptance-plan.md)

## 3. 安装后验收顺序

在当前设备运行正式产品入口，OS 安装和服务管理步骤使用管理员/UAC 会话。逐项保存操作、实际结果、独立观察与反向断言。[IP01–IP24 场景矩阵](../requirements/18-installed-product-verification-strategy.md)

1. IP01–IP04 核对签名、包完整性、服务身份、唯一 Product URL、冷启动和崩溃恢复。已装 Rust/Node 的本机不能证明 IP01 的无工具链安装子项。已有实例不能证明 IP04 的清洁未配置首装子项。这些未执行子项记为 `NOT_RUN`，继续当前实例上适用的场景。
2. IP05–IP09 在未认领安装上验证首次认领。已认领实例使用原 Owner 登录，核对身份、配置 revision、acknowledgement 和真实 Provider。IP09 的跨设备登录由同一局域网的另一台客户端（如手机浏览器）访问本机，对端只需浏览器。仅在同机访问时，跨设备子项记为 `NOT_RUN`。
3. IP10–IP13 通过已安装服务核对 worker/helper 身份和权限、数据密钥、备份、旧脑候选和接管记录。
4. IP14–IP15 执行受管升级、兼容回滚和恢复，核对候选摘要、备份、实际服务 image 和健康探测。所有后续证据注明实际生效的 release。
5. IP17–IP23 用已登录浏览器验证对话、断线续接、审批、项目、收件箱、认知、设置和安全边界。
6. IP24 在同一安装实例按场景矩阵验证完整产品链。依赖已安装服务的场景结束后执行 IP16 卸载，核实服务移除、脑数据和备份保留情况，再汇总本轮结果。

每项结果使用 `PASS`、`FAIL`、`UNVERIFIABLE`、`NOT_RUN` 或 `NOT_APPLICABLE`。组件测试、开发服务、旧回执、跨编译和截图只能作为对应的中间证据。

## 4. 闭合回执

安装后完整回执使用 `artifact_type=forme-installed-product-l3`、`schema_version=1`，顶层记录 `source_commit`、`release_id`、`release_digest`、`installation_id`、`owner_id`、`provider_profile`、`installation_binding`、`stages` 和 `receipt_digest`。每个通过阶段含 `status=PASS`、`evidence_level=L3`、对应的完整 `ip_ids` 和独立证据文件。`installation_binding.binding_digest`、阶段绑定和 `evidence_files` 的字段见[发布流水线](release-pipeline.md)。

在同一 PowerShell 会话运行下列命令。使用与签名候选同一干净提交生成的 core 审计目录，输入生成时记录的完整提交号。正式候选会从自身的 `m5-current/` 加载同次 M5 工件。阶段证据未齐时可以省略 `--installed-evidence` 参数及其路径，先查看阻断原因。

```powershell
$coreDir = (Resolve-Path -LiteralPath (Read-Host '本次 core release audit 目录') -ErrorAction Stop).Path
$coreCommit = Read-Host '生成该 core 审计时记录的完整 Git 提交号'
$closureDir = Join-Path $runDir 'closure'
$arguments = @(
  '--candidate', $candidate,
  '--core-receipt', $coreDir,
  '--core-source-commit', $coreCommit,
  '--out', $closureDir
)
$l3Input = Read-Host '安装后 L3 回执路径（尚未完成时直接回车）'
if ($l3Input) {
  $l3 = (Resolve-Path -LiteralPath $l3Input -ErrorAction Stop).Path
  $arguments += @('--installed-evidence', $l3)
}
py -3 tools/product_closure.py @arguments
if ($LASTEXITCODE -ne 0) { throw '汇总失败，查看本次命令输出。' }
```

打开工具打印的 `product-closure-receipt.json`，在 `stages.P0` 至 `stages.P4` 读取各阶段的 `status`，在顶层 `next_required_inputs` 查看尚缺的输入。卸载前可以先采集依赖服务在线的证据，待 IP16 等前序必测项齐备后再依次判定 P2、P3 和 P4。任一必测子项尚未执行时，该 IP 保留未完成状态。

## 5. 现场保护

验收目录保留 `pipeline.log`、`pipeline-receipt.json`、`current-device-preflight.json`、服务快照、浏览器结果和脱敏 operation receipt。报告不写入口令、cookie、bootstrap proof、Provider key、原始 session token、私有工作区正文或私钥路径。

构建或验收失败时保存现场并停止后续副作用。操作状态不明时只查询原 operation、读取原 receipt/probe 或执行已批准的恢复路径，保持旧 release、数据、密钥和 Unknown 证据可追溯。
