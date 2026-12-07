# Personal Agent 产品闭合当前回执

日期为 2026-12-07。当前源码门、正式 Windows 候选和当前设备预检已分别取证。

## 当前树

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| HEAD | `4d5831bb691774e24560aef33a992b07606d1892` | `git rev-parse HEAD` |
| M5 | `PASS` | `tools/verify-m5.ps1`，退出码 0 |
| Core A–D | `PASS` | `docs/acceptance/core-brain-closure-artifacts/manifest.json` |
| Core evidence digest | `sha256:a627daa78f273035a05aa8d8ab331a2c1ca37063d0b4709fa55028ecbb8351a1` | 四波清单独立重建通过 |
| D evidence grade | `LiveConfigured` | `docs/acceptance/core-brain-d-artifacts/product-golden.json`，六类各 2/2 |

四波清单的输入摘要为 `sha256:328f989729c257f1e0de9baf64ffa09ad66a82395e4ea2d3ec328f98d2c56cc4`。A、B、C 为 `ControlledRuntime`，D 为 `LiveConfigured`。

## 正式 Windows 候选

| 项目 | 结果 |
| --- | --- |
| pipeline receipt | `target/product-bundles/windows-4d5831bb6917-faa4ec2f32f5-pipeline/pipeline-receipt.json` |
| release id | `windows-4d5831bb6917-faa4ec2f32f5` |
| release digest | `sha256:7019e6a0db1e00d44a575a1c9390eca8cbb857c598d16ac1ee80f37faa105eb4` |
| pipeline | `pass` |
| Authenticode | `Valid` |
| 安装 | 尚未执行 |

候选在当前设备预检中被识别为已有固定安装。预检回执为 `target/product-closure-current/device-4d5831bb6917-17539ae9/current-device-preflight.json`。

## 当前设备状态

当前 shell 没有管理员令牌。`forme-host` 与 `forme-web` 正在运行，`forme-brain` 与 `forme-release-updater` 已停止。固定安装根、installation manifest、active release 和 pending operation 需要管理员 Host 读取。预检结果为 `BLOCKED_EXISTING_FIXED_INSTALLATION`。

## 产品阶段

P0 的当前树技术证据已具备。P1 需要管理员导入、Owner 维护认证、签名候选暂存、受管升级、真实 Provider 与 IP01–IP09 的安装后 L3 证据。P2、P3、P4 依赖同一安装实例的后续证据，目前分别为 `BLOCKED`、`BLOCKED`、`NOT_RUN`。

本回执不把组件门、旧 receipt、开发服务、截图或 unsigned 候选提升为产品通过。
