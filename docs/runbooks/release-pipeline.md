# 统一发布流水线

`tools/release-pipeline.mjs` 是 bundle、原生安装包、内容签名和 Windows Authenticode 步骤的统一入口。底层的 `build-product-bundle.mjs`、`build-native-package.mjs`、`sign-product-release.mjs` 和 `sign-windows-package.mjs` 继续负责各自的闭合集合与验签规则。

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

## 正式 Windows 候选

`release` profile 只接受 clean Git tree，并要求审查过的 Inno Setup toolchain、Ed25519 内容签名材料、兼容性文件和 Authenticode 证书指纹。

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
  --certificate-thumbprint <40-hex-thumbprint> `
  --output-root C:\code\forme\target\product-bundles\windows-x86_64-<commit>-pipeline
```

私钥只能来自仓库外的受保护输入。流水线 receipt、日志和上传目录不会保存私钥内容或私钥路径。原生签名和内容签名仍要分别验证。Windows Authenticode 只有独立观察为 `Valid` 且证书链受信时才可形成受信任状态。

正式 profile 的顺序固定为 Web、Rust binaries、bundle、M5 永久门、native package、内容签名和 Authenticode。输出仍是候选交付物，安装、SCM、Owner、BrainReady、真实 Provider 和 IP01–IP24 需要后续安装后证据。

## GitHub Actions

`.github/workflows/windows-package.yml` 提供 `workflow_dispatch` 的 `fast` 与 `release` profile，以及 `v*` tag 的 release 入口。Actions 使用固定 Node、Python、Rust 和 Inno Setup 6.6.1 输入，分别核对 NuGet 包摘要和 `ISCC.exe` 摘要。release profile 从 Actions secrets 临时导入内容签名私钥和 Authenticode PFX，完成后清理临时文件，只上传 pipeline receipt、日志、bundle、安装包和签名回执。

Actions 只产生可审计候选，不执行安装、服务切换、Owner 认领或 Provider 配置。正式产品验收继续按 `docs/prd/27-personal-agent-product-closure-program.md` 的 P1–P4 和 IP01–IP24 证据门执行。

## 失败恢复

输出目录和中断文件保留用于诊断。重新运行必须使用新的 `--release-id` 或先由人工审查并清理未采用的候选目录。receipt 缺失、步骤失败、摘要不匹配、dirty tree、toolchain 不匹配和签名状态不受信时，流水线保持失败状态。
