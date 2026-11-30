# Windows 本地开发签名候选回执（2026-12-01）

本文只记录当前源码生成的本机开发签名候选。它不代表正式发布信任、原生安装或 IP01–IP24 通过。

## 输入和工件

| 项目 | 值 |
| --- | --- |
| source commit | `b0b8a59a6b68badb9583afb2b8f18613513029ad` |
| release id | `b0b8a59` |
| target | `windows-x86_64` |
| bundle | `target/product-bundles/forme-windows-x86_64-20261201-b0b8a59` |
| bundle content digest | `sha256:25b810f72fbff4a1c0c9591abe9aed4584a7b03841af3045a9b87afdafcc87e7` |
| unsigned installer | `target/product-bundles/forme-windows-x86_64-20261201-b0b8a59-package/artifacts/forme-0.1.0-windows-x86_64.exe` |
| unsigned installer digest | `sha256:26d39b41bad3f1331351e5ea0cce7a117c61d7f4efac29d1090781791ca5546d` |
| signed installer | `target/product-bundles/forme-windows-x86_64-20261201-b0b8a59-package/artifacts/forme-0.1.0-windows-x86_64-local-dev-v2.exe` |
| signed installer digest | `sha256:5c59372c9dd460b8245caa0332e92c6f6dcedab4ee1d687786b1c3a02f540ee4` |
| signature | Authenticode `Valid`, CurrentUser store, leaf `3A6241B8942F2CB07A342C76FB9A5D5CF68CB2B1` |
| native installation | `not_performed` |
| release ready | `false` |

Bundle compilation used the pinned Inno Setup 6.6.1 toolchain recorded in `target/native-toolchain-95b4b6a39c9a48d39819f6a262a07a3c/toolchain.json`. The compiler receipt is `target/product-bundles/forme-windows-x86_64-20261201-b0b8a59-package/native-build-receipt.json`.

The certificate is a local development chain. Its `Valid` status proves the local signing operation and certificate-chain check. It does not establish a production trust root or permit IP01. The package has not been installed, and no service or product data was changed by this run.
