# 统一发布流水线

`tools/release-pipeline.mjs` 是 bundle、原生安装包、内容签名和 Windows Authenticode 步骤的统一入口。底层的 `build-product-bundle.mjs`、`build-native-package.mjs`、`sign-product-release.mjs` 和 `sign-windows-package.mjs` 继续负责各自的闭合集合与验签规则。

## Windows 功能更新后打包

在仓库根目录运行一行命令即可生成本机 Windows x64 安装候选：

```powershell
py -3 packaging/package_windows.py
```

If a feature update changes the Web source and the generated assets are not
committed yet, use the explicit fast-candidate refresh path:

```powershell
py -3 packaging/package_windows.py --refresh-web
```

The refresh path is unavailable for formal releases. Commit the generated
assets, then run the formal profile from a clean checkout.

入口会检查构建空间，准备锁定的前端依赖，复用已有 Cargo target，校验 Inno Setup 6.6.1 并调用 fast 流水线。第一次需要安装的开发工具为 Python 3.11+、Node/npm、Git 和项目指定的 Rust/MinGW。依赖尚未缓存时需要网络。

每次运行会在 `target/product-bundles/` 下为当前 commit 创建独立的尝试目录。并发本机调用会排队。成功时终端给出未签名 EXE 和回执的绝对路径，并显示打包前后的 dirty 状态。流水线执行失败后按输出的尝试目录查看 `pipeline.log` 与 `pipeline-receipt.json`，修复后可直接重跑同一命令。经校验的编译器压缩包保存在 `target/packaging-cache/archives/`，本机与 Actions 使用同一个包摘要和 ISCC 摘要。

该入口适合每次功能更新后的快速候选。它不会读取发布私钥，也不会安装包或注册服务。

## 日常快速候选

功能提交后先用 `fast` profile 生成一个可复用候选。它校验已提交的 Web 资源、构建 release Rust binaries 和 bundle，输出目录必须是新目录。需要更新嵌入资源时先显式使用 `--refresh-web`，提交生成结果后再运行 fast profile。

```powershell
node tools/release-pipeline.mjs `
  --profile fast `
  --target windows-x86_64 `
  --release-id windows-x86_64-<commit> `
  --version 0.1.0 `
  --output-root C:\code\forme\target\product-bundles\windows-x86_64-<commit>-pipeline
```

输出包含 `pipeline.log`、`pipeline-receipt.json` 和 `bundle/`。receipt 记录源码 commit、工作树状态、步骤顺序、每一步输出摘要和候选状态。该 profile 不运行安装、不写入服务、不调用 Provider，也不产生发布信任结论。

本地需要 Windows 安装候选时，给 `fast` 增加 `--toolchain C:\path\to\toolchain.json`。Inno Setup 会生成 `native/artifacts/forme-<version>-windows-x86_64.exe`，相应的大小、SHA-256 和输入 bundle 摘要见 `native/native-build-receipt.json`。

## 正式 Windows 候选

`release` profile 只接受 clean Git tree，并要求审查过的 Inno Setup toolchain、Ed25519 内容签名材料、兼容性文件和 Authenticode 证书指纹。

本机正式模式使用一个仓库外的 JSON 绑定这些输入。路径必须是绝对路径，文件必须位于仓库外并且不能经过链接或重解析点。入口先验证输入和 clean tree，再准备依赖和编译器，因此错误配置不会触发昂贵构建。

```powershell
py -3 packaging/package_windows.py `
  --release-config C:\secure\forme-release.json `
  --version 1.2.3
```

配置对象包含 `key_file`、`key_id`、`compatibility_file`、`trust_config` 和 `certificate_thumbprint`。`store_location` 可取 `CurrentUser` 或 `LocalMachine`，默认是 `CurrentUser`。`schema_version` 可省略，省略时按 `1` 处理。私钥文件只由 Node signer 读取，Python 入口不会读取或打印私钥内容。

```powershell
node tools/release-pipeline.mjs `
  --profile release `
  --target windows-x86_64 `
  --release-id windows-x86_64-<commit> `
  --version 0.1.0 `
  --toolchain C:\path\to\toolchain.json `
  --key-file C:\path\outside\repo\release-key.pem `
  --key-id <key-id> `
  --compatibility-file C:\path\to\compatibility.json `
  --trust-config C:\path\to\administrator-trust.json `
  --certificate-thumbprint <40-hex-thumbprint> `
  --output-root C:\code\forme\target\product-bundles\windows-x86_64-<commit>-pipeline
```

私钥只能来自仓库外的受保护输入。流水线 receipt、日志和上传目录不会保存私钥内容或私钥路径。原生签名和内容签名仍要分别验证。Windows Authenticode 只有独立观察为 `Valid` 且证书链受信时才可形成受信任状态。

正式 profile 依次检查 Web、构建 Rust binaries 和 bundle、运行 M5、编译原生包、签署内容、由 bundle 中经过 inventory 校验的 `forme-hostd` 读取管理员独立分发的信任配置并核对 release digest，最后执行 Authenticode。安装、SCM、Owner、BrainReady、真实 Provider 和 IP01–IP24 需要后续安装后证据。

### 当前设备验收绑定

当前 Windows 11 x86_64 设备承载产品服务和安装后验收。将本次候选的 `pipeline-receipt.json` 用于设备预检，按结果走首装或核实现有实例的升级、恢复流程。使用 CI 签名时，`FORME_WINDOWS_RELEASE_RUNNER` 只选择构建位置。逐次输出目录、设备预检命令及携带 core/M5/L3 证据的最终汇总步骤见[当前设备产品验收规约](current-device-product-acceptance.md)。

## 产品闭合汇总

### 已安装实例的候选入库

已有 Windows 安装实例使用受管 Host/updater 路径。功能更新后的候选先由 release profile 完成当前源码 schema 兼容性检查，再由管理员入口核对安装身份、独立 trust、manifest、签名、闭合集内容和现有 inbox。该入口默认只读，`-Import` 才会在固定 `release-inbox/<release_id>` 下以同父目录临时目录复制并原子发布。它不提交 `StageSignedRelease`、不切换服务，也不生成 backup reference。

```powershell
$candidate = 'C:\code\forme\target\product-bundles\<attempt>\pipeline-receipt.json'
$digest = '<release manifest digest from signing-receipt.json>'
pwsh -NoProfile -NonInteractive -File tools/windows/release-inbox.ps1 -Candidate $candidate -ReleaseDigest $digest
pwsh -NoProfile -NonInteractive -File tools/windows/release-inbox.ps1 -Candidate $candidate -ReleaseDigest $digest -Import
```

只读结果为 `READY`、Owner 维护快照无待决操作、候选与摘要仍相符时，从管理员会话执行第二条命令并保存回执。在已登录的 Owner 工作台提交 `StageSignedRelease`，填写入库的 `release_id` 和 `release_digest`，记录该操作的 ID。暂存达到 `committed` 且 `pending_stage` 为空后，刷新维护状态，提交 `Upgrade`。升级使用同一候选和摘要、新的备份引用及本次密码重认证。Updater 排空并检查实际数据后按此引用创建和核验备份。保存升级操作 ID、备份引用和实际备份摘要。结果未知时使用「核实原操作」查询相应操作 ID。

### 更新验收回执后的正式打包顺序

1. 在已提交的源码上运行 A–D 的场景采集和真实 C24。保留 runner 原样输出的源码标识、试验数据和摘要。逐波生成 manifest，执行 `py -3 tools/core_brain_evidence.py --assemble --require-pass` 和 `--verify --require-pass`，然后提交验证通过的证据和本轮文档。
2. 在干净树上用 `py -3 tools/core_brain_release_audit.py --output <新的-core-目录>` 生成审计，通过同一工具的 `--verify` 后更新、提交仓库 core 回执。接着用 `py -3 tools/m5_release_audit.py --output <新的-m5-目录>` 生成并验证 M5 审计，再提交仓库 M5 回执。M5 会读取已提交的 core 回执。
3. 使用最后一个干净提交运行正式打包入口。该入口会运行 `verify-m5.ps1` 和导出本次 M5 工件。以这份候选执行设备预检、导入和安装后验收。P0 汇总使用最终提交上实际生成并核对的 core 审计及其完整提交号。

release profile 会在编译前从当前源码读取配置写入版本和 SQLite 数据写入版本，并要求外部 compatibility 文件的 `write_version` 与两者一致且读取范围覆盖当前版本。fast profile 和通用签名器测试可以使用独立的协议夹具，不代表安装升级兼容性。

功能更新后的快速候选和当前阶段验收可以由同一个编排入口收口。它复用现有打包入口，并把当前树、构建资源、M5、core/C24、候选包和安装后 L3 回执汇总到一个机器可读文件：

```powershell
py -3 tools/product_closure.py `
  --package `
  --out C:\code\forme\target\product-closure-current
```

需要重建并提交 Web 资源时，显式增加 `--refresh-web`。正式候选继续传入仓库外的 `--release-config` 和 `--version`：

```powershell
py -3 tools/product_closure.py `
  --package `
  --release-config C:\secure\forme-release.json `
  --version 1.2.3 `
  --out C:\code\forme\target\product-closure-current
```

已有候选只需要汇总时，传入其 `pipeline-receipt.json`，不会重新打包：

```powershell
py -3 tools/product_closure.py `
  --candidate C:\code\forme\target\product-bundles\<attempt>\pipeline-receipt.json `
  --out C:\code\forme\target\product-closure-current
```

省略 `--candidate` 且不执行 `--package` 时，入口会读取 `target/product-bundles/` 中最近的候选并检查源码绑定。候选属于旧 commit 时会明确标为 `BLOCKED`，不会被当作当前产品包。

当前树的 core receipt 只有在独立 verifier 通过、显式提供同一完整源码 commit，并由闭合工具重新生成当前审计且逐项 compare 通过后才会计入 P0。闭合工具会把本次重新生成的审计写入当前 attempt 的 `core-current/`，并在最终写回执前复查 HEAD 和 clean tree：

```powershell
py -3 tools/product_closure.py `
  --candidate C:\code\forme\target\product-bundles\<attempt>\pipeline-receipt.json `
  --core-receipt C:\code\forme\target\product-closure-current\core-audit `
  --core-source-commit <exact-40-char-commit> `
  --out C:\code\forme\target\product-closure-current
```

正式候选在同一次 `verify-m5.ps1` 通过独立验证和仓库回执比对后，把生成的审计回执保存在该候选的 `m5-current/`。闭合命令会从当前源码的正式候选自动读取这份回执，再执行 `m5_release_audit.py --compare`。使用 fast 候选时可用 `--m5-current` 指定单独从本次源码生成的审计目录。

`--installed-evidence` 只接受 `artifact_type=forme-installed-product-l3`、`schema_version=1` 的结构化回执，并且必须同时传入 `inspect_candidate` 已判定为 `PASS` 的正式候选。回执顶层的 `release_id`、`release_digest` 和 `source_commit` 必须与该候选一致。回执还必须包含 `installation_binding` 对象，字段固定为 `schema_version`、`installation_id`、`release_id`、`release_digest`、`source_commit` 和 `binding_digest`。前五个字段分别绑定回执同名字段，`binding_digest` 是对该对象正文（排除 `binding_digest` 自身）的规范化 SHA-256 摘要。

每个阶段行必须绑定当前 `source_commit`、`release_id`、`release_digest`、`installation_id`，并列出完整 IP 集合。P1、P2、P3、P4 分别需要 IP01–09、IP10–16、IP17–23、IP24。每个 IP 都要有独立的文件证据对象，推荐放入阶段行的 `evidence_files` 数组。每项字段固定为 `path`、`bytes`、`sha256`、`ip_id`。`path` 必须是相对 L3 receipt 所在目录的普通文件路径，不能是绝对路径、链接、目录或包含 `..` 的路径。验证器会核对文件大小和 SHA-256，并要求 `ip_id` 与阶段 IP 集合一一对应。单 IP 阶段也可以使用同样字段的 `evidence_file` 对象。

回执的 `receipt_digest` 是对整个规范化 JSON 正文的 SHA-256 摘要，计算时排除 `receipt_digest` 自身。验证器会重新计算该摘要并拒绝正文被修改的回执。生成器必须在填充全部顶层字段、安装绑定、阶段 IP 集合和每个 IP 的文件证据后再计算摘要。

回执保存在 `product-closure-receipt.json`，命令日志在同目录的 `logs/`。缺少安装后真实证据时，P1–P3 会保持 `BLOCKED`，P4 会保持 `NOT_RUN`。组件门、旧 receipt、开发服务、截图和 unsigned 候选不会被提升为产品通过。安装、Owner 认领、Provider 配置、BrainReady、服务切换和 IP01–IP24 仍按产品闭合程序单独执行。

## GitHub Actions

`.github/workflows/windows-package.yml` 在 `main` push 上自动运行 `fast` profile，并提供 `workflow_dispatch` 的 `fast` 与 `release` profile，以及 `v*` tag 的 release 入口。每次功能更新会先检查 Web 资源、编译 release binaries、构建 bundle 和 unsigned Windows `.exe`，随后生成 `product-closure-receipt.json`，再上传 pipeline receipt、闭合回执、bundle、native receipt 和安装包候选。日常 fast 运行不读取签名 secret。

`main` 的每次 push 使用项目流水线默认包版本 `0.1.0`，完整 commit SHA 区分每次构建。推送 `v1.2.3` 标签会构建 `1.2.3` 正式候选。手动运行使用表单中的 profile 和版本。在 Actions → Windows package → 对应运行的 Artifacts 下载候选，解压后在 `forme-release-pipeline/native/artifacts/` 找到 fast `.exe`，正式 Authenticode 副本位于 `forme-release-pipeline/windows/*.signed.exe`，在 `forme-release-pipeline/pipeline-receipt.json` 核对 `source_commit`。fast CI 还用随包 `forme-hostd` 实测受信测试签名和内容替换拒绝。

下载 Actions 工件后，从各自 `product-closure-receipt.json` 所在目录解析 `checks[].log`，即可打开对应步骤的日志。正式候选的 M5 工件位于同一下载包的 `forme-release-pipeline/m5-current/`。

runner 使用 Node 24、Python 3.12、仓库指定的 Windows GNU Rust 工具链和 Inno Setup 6.6.1。workflow 会分别核对 NuGet 包和 `ISCC.exe` 的 SHA-256。正式候选需要配置 Actions secrets `FORME_RELEASE_PRIVATE_KEY`、`FORME_RELEASE_KEY_ID`、`FORME_RELEASE_COMPATIBILITY_JSON`、`FORME_RELEASE_TRUST_CONFIG_JSON`、`FORME_CERTIFICATE_PFX_BASE64`、`FORME_CERTIFICATE_PFX_PASSWORD` 和 `FORME_CERTIFICATE_THUMBPRINT`。信任配置通过管理员独立选定的公钥绑定 key ID。CI 在当前用户的证书存储中临时导入签名叶证书并清理该证书和临时密钥文件。签名 runner 账户用于隔离 CI 证书状态，和当前设备的安装后验收绑定无关。

正式 M5 合规门需要 `research/upstreams` 的私有比对语料，Git、Cargo、cargo-audit 版本及语料摘要会进入与已封存回执的逐项核验。两种 profile 默认使用 `windows-2022`。若使用自备正式发布机，设置 repository variable `FORME_WINDOWS_RELEASE_RUNNER` 为该 Windows x64 runner 的标签，`FORME_UPSTREAM_CORPUS_PATH` 为工作目录外的语料绝对路径。workflow 会复制该语料至本次 checkout，安装缺少的 cargo-audit 0.22.2，并执行原有 M5 门。更换工具版本或语料后应先在受控环境按 M5 规则更新回执。fast 构建始终使用托管 runner。

Actions 只产生可审计候选，不执行安装、服务切换、Owner 认领或 Provider 配置。正式产品验收继续按 `docs/prd/27-personal-agent-product-closure-program.md` 的 P1–P4 和 IP01–IP24 证据门执行。

## 失败恢复

输出目录和中断文件保留用于诊断。`product_closure.py` 发现目标目录已有内容时，会在 `attempts/<source>-<utc>-<nonce>` 下写入新的闭合回执和日志，旧回执保持不变。重新运行发布仍必须使用新的 `--release-id` 或先由人工审查并清理未采用的候选目录。receipt 缺失、步骤失败、摘要不匹配、dirty tree、toolchain 不匹配和签名状态不受信时，流水线保持失败状态。
