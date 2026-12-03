# 当前设备产品验收规约

状态：Windows 首发产品的执行规约。验收设备固定为当前 Windows 11 x86_64 设备，设备数量为一个。功能更新后的候选、设备预检、安装或受管升级、服务观察、浏览器回归和 L3 回执沿同一设备与 installation id 记录。

## 1. 适用范围

本规约覆盖 P1–P4 的 Windows 安装后验收和 IP01–IP24 联合回归。内核 S1–S99、C1–C24、M5 和产品闭合 P0 仍按各自回执执行。

CI runner 负责构建、签名和上传候选工件。它的标签不改变安装后验收设备。正式签名 profile 可以来自仓库外的本机 JSON，或来自 CI secrets。私钥、证书密码、Provider key 和 Owner 凭据保留在受保护的本机或 CI secret store 中，验收回执只保存来源类型、key id、证书指纹和摘要。

## 2. 每次功能更新的执行链

### 2.1 生成候选

在仓库根目录执行资源检查和统一打包入口：

```powershell
py -3 tools/build_resources.py check
py -3 packaging/package_windows.py
```

需要正式签名候选时，使用仓库外的 release profile：

```powershell
py -3 packaging/package_windows.py `
  --release-config C:\secure\forme-release.json `
  --version 1.2.3
```

保存本次输出的 `pipeline-receipt.json` 绝对路径。候选的 source commit、release digest、target、签名状态和安装器 SHA-256 以该回执为准。

### 2.2 当前设备预检

预检只读采集当前设备和已有安装状态：

```powershell
$candidate = 'C:\code\forme\target\product-bundles\<attempt>\pipeline-receipt.json'
$runDir = 'C:\code\forme\target\product-closure-current'
New-Item -ItemType Directory -Force $runDir | Out-Null
pwsh -NoProfile -NonInteractive -File tools/current-device-preflight.ps1 `
  -Candidate $candidate `
  -Out (Join-Path $runDir 'current-device-preflight.json')
```

预检回执至少包含 OS/CPU、candidate source and digest、installation id、active release、固定根可见性、四项 SCM 服务的 image/状态、Product URL、监听端口和当前权限。受保护字段无法读取时保存 `UNVERIFIABLE`，不从服务名、HTTP 200 或旧回执推断。

### 2.3 选择安装路径

| 预检结果 | 执行路径 | 必须保存的证据 |
| --- | --- | --- |
| 固定根为空且四项服务未注册 | 首装 | 安装器 receipt、服务注册/账户/ACL、Product URL、未配置状态 |
| 固定根或服务已存在 | 受管升级或恢复 | active release、pending operation、candidate digest、operation receipt、回退引用 |
| 受保护字段或 active operation 无法核实 | 维护核实 | 原 operation 查询、失败分类、现场摘要、后续操作状态 |

已有安装实例沿 Host/updater 的 lifecycle 处理。候选安装器不接管非空固定根，服务停止、文件替换、卸载、数据迁移和恢复都绑定具体 operation、candidate digest、installation id 和回退证据。

## 3. 安装后验收顺序

在当前设备的管理员/UAC 会话中按以下顺序推进，并将每一步的命令、开始/结束时间、脱敏结果和证据摘要写入同一闭合目录：

1. IP01–IP04。核对签名、包完整性、服务账户、Service SID、ACL、唯一 Product URL、未配置可达和错误包拒绝。
2. IP05–IP09。完成本机证明、Owner 认领、登录恢复、配置 acknowledgement、Brain 状态、真实 Provider profile 和本地/LAN 边界。
3. IP10–IP13。核对 worker/helper 分权、数据密钥、备份、旧脑候选和显式 claim。逐 job 的权限、文件、网络和会话证据来自真实安装后服务。
4. IP14–IP16。按签名→预检→排空→备份→切换→健康→恢复执行升级、回滚、恢复和卸载。中断或副作用不明时保留原 operation 与 Unknown。
5. IP17–IP23。用真实登录浏览器验证对话、断线续接、附件、审批、后台任务、项目、收件箱、认知、设置和浏览器安全。
6. IP24。复跑完整产品链，并把当前 source commit、release digest、installation id、Owner、真实 provider profile、事件序列、stream watermark、OS 服务观察和反向断言写入 L3 receipt。

每项结果使用 `PASS`、`FAIL`、`UNVERIFIABLE`、`NOT_RUN` 或 `NOT_APPLICABLE`。组件测试、开发服务、旧回执、跨编译和截图只能作为对应的中间证据。

## 4. 闭合回执

候选、当前设备预检、M5/current-tree、core receipt 和安装后 L3 receipt 使用同一闭合目录汇总：

```powershell
py -3 tools/product_closure.py `
  --candidate $candidate `
  --installed-evidence C:\path\to\forme-installed-product-l3.json `
  --out $runDir
```

闭合工具要求安装后回执绑定一个已判定 `PASS` 的正式候选，并按 source commit、release id、release digest、installation id 和 IP 集合验证回执。回执的 `installation_binding` 必须包含 schema version、installation id、release id、release digest、source commit 和可重算的 binding digest。每个 IP 行还要提供独立 `evidence_file`，其中包含相对 receipt 目录的 path、bytes、sha256 和 ip_id。验证器会拒绝缺失、链接、目录、越界路径或摘要不一致的文件。缺少安装后真实证据时，P1–P3 保持 `BLOCKED`，P4 保持 `NOT_RUN`。设备策略本身不提升阶段状态。

## 5. 现场保护

验收目录保留 `pipeline.log`、`pipeline-receipt.json`、`current-device-preflight.json`、服务快照、浏览器结果和脱敏 operation receipt。报告不写入口令、cookie、bootstrap proof、Provider key、原始 session token、私有工作区正文或私钥路径。

构建或验收失败时保存现场并停止后续副作用。操作状态不明时只查询原 operation、读取原 receipt/probe 或执行已批准的恢复路径，保持旧 release、数据、密钥和 Unknown 证据可追溯。
