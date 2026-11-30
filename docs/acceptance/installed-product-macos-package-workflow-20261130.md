# macOS 原生安装包工作流（2026-11-30）

本文件记录 macOS 原生 `.pkg` 的构建入口。Windows 工作站不能伪造 macOS 原生编译，因此本仓库新增 GitHub Actions 工作流 `.github/workflows/macos-package.yml`，在 macOS 15 arm64 和 Intel runner 上分别生成 arm64 和 x86_64 包。macOS 15 满足项目要求的 macOS 14 或更高版本。

## 构建范围

工作流执行以下固定步骤：

1. 使用 stable Rust 为 `aarch64-apple-darwin` 或 `x86_64-apple-darwin` 编译六个产品二进制。
2. 通过 `tools/build-product-bundle.mjs` 生成目标架构 bundle。
3. 记录 runner 上 `/usr/bin/pkgbuild` 和 `/usr/bin/productbuild` 的 SHA-256。
4. 通过 `tools/build-native-package.mjs` 调用真实 `pkgbuild` 和 `productbuild`。
5. 上传 `.pkg`、bundle 清单、工具链清单和 `native-build-receipt.json`。

工作流使用 `macos-15` 和 `macos-15-intel`，x86_64 目标通过 x64 Node 运行打包器，使仓库的精确 OS/CPU 检查继续生效。安装脚本仍会在目标机器上检查 macOS 版本和实际架构。

## 当前状态

| 目标 | 当前状态 | 证据 |
|---|---|---|
| macOS arm64 | `PERFORMED`，Actions run #5 成功 | [`forme-0.1.0-macos-arm64.pkg`](../../target/installer-delivery/20261130-three-platform-r65/macos/arm64/forme-0.1.0-macos-arm64.pkg) |
| macOS x86_64 | `PERFORMED`，Actions run #5 成功 | [`forme-0.1.0-macos-x86_64.pkg`](../../target/installer-delivery/20261130-three-platform-r65/macos/x86_64/forme-0.1.0-macos-x86_64.pkg) |
| Developer ID 签名 | `NOT_PERFORMED` | 当前工作流仅生成原生未签名候选 |
| notarization | `NOT_PERFORMED` | 未配置 Apple notarization 凭据 |
| 原生安装 | `NOT_RUN` | 需要目标 macOS 机器执行安装和服务观察 |

Actions run #5 使用提交 `5a54af13b4593d431a04279e8c9edbc8bf47a8f1`，两个矩阵 job 均为 `success`，构建回执保存在三平台交付目录的 `macos/arm64` 和 `macos/x86_64` 子目录。

`.pkg` 生成成功只证明 macOS 原生编译器完成了固定输入的打包。按照 `requirements/18` 和 `packaging/README.md`，签名、公证、安装、LaunchDaemon 观察及 IP01–IP24 仍需独立回执，不能从 CI artifact 自动推导。
