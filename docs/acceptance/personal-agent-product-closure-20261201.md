# forme Personal Agent 产品闭合当前验收

日期为 2026-12-01。本台账按 `docs/prd/27-personal-agent-product-closure-program.md` 记录当前树的可审计事实。状态只取 `PASS`、`FAIL`、`UNVERIFIABLE`、`NOT_RUN` 和 `BLOCKED`。旧 receipt、组件测试和开发服务不提升产品阶段状态。

## 当前源码和产品候选

| 项目 | 当前值 |
| --- | --- |
| branch | `main` |
| source HEAD | `c313781e` (`docs(acceptance): reseal m5 receipt after ledger update`) |
| crate graph | 18 crates |
| EventKind | 99，前 97 项保持严格前缀 |
| M5 current-tree receipt | `sha256:f36a6cfd3a80347ddffeb8d551413cf928fe36cbcb5d65f6da1a66b4eb365877` |
| M5 receipt directory | `docs/acceptance/m5-release-audit-artifacts/` |
| M5 receipt verification | `PASS`，独立 `--verify` 和 `--compare` 已通过 |
| Windows bundle | `target/product-bundles/forme-windows-x86_64-20261201-b0b8a59` |
| Windows candidate | 本地开发签名回执见 `installed-product-windows-local-dev-signing-20261201.md` |

`verify-m5.ps1` 在 clean HEAD `3bc661cb` 已执行到 workspace tests，但一次并发运行出现 `web::bootstrap::tests::setup_transport_preserves_typed_errors_and_rejects_unknown_reply_versions` 断言 `Unavailable` 而非 `InvalidInput`，脚本退出码为 1。对该精确测试立即重跑为 1 passed、0 failed，日志见 `target/product-closure-p0-current-head/gateway-bootstrap-targeted-3bc661cb.log`。因此本轮不宣称完整 M5 Final acceptance，需在修复或解释该非确定性失败后重跑整套脚本。

## P0 当前树证据

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| M5 release audit | `PASS` | `m5-release-audit-artifacts/release-audit-f36a6cfd3a80347ddffeb8d551413cf928fe36cbcb5d65f6da1a66b4eb365877.json` |
| M5 audit source/release tree | `PASS` | `py -3 tools/m5_release_audit.py --verify docs/acceptance/m5-release-audit-artifacts` |
| M5 audit comparison | `PASS` | `py -3 tools/m5_release_audit.py --compare <final-current-tree-output> docs/acceptance/m5-release-audit-artifacts` |
| Full `verify-m5.ps1` | `FAIL` | `target/product-closure-p0-current-head/verify-m5-final-3bc661cb.log`，workspace gateway bootstrap test 1 项失败 |
| Failed gateway test targeted rerun | `PASS` | `target/product-closure-p0-current-head/gateway-bootstrap-targeted-3bc661cb.log`，1 passed、0 failed |
| focused P2 replay regression | `PASS` | `cargo test -p forme-execution --lib --locked`，182 passed，1 ignored |
| release compilation | `PASS` | `cargo build --locked --release --workspace --bins`，37 crates compiled |
| C24 live | `UNVERIFIABLE` | `target/product-closure-p0-current-head/c24-live-2835be4`，runner exit 2，六类任务均 `unverifiable=1` |
| core release audit | `BLOCKED` | 当前正式 core audit 仍要求 current-source C24 和完整 closure inventory |

C24 的当前 HEAD 实测使用正式 runner，三个文件摘要如下：`product-golden.json` `sha256:fce526ac6b05d355307b1fbde1bfb6743e430f1b475b67659dc36b896be58d3a`、`score.json` `sha256:f761575e6b75a5be8bb6c9e5c3bb50f2b4b550e881f474c445c1c0828715aafd`、`report.txt` `sha256:1ff14e405616a69dc5a5abe164bdbff3e8bf5192737b6afb2e9a6b7aa9f355dd`。该 runner 发现 Process、User 和 Machine 层均没有可用 `FORME_MODEL_*` 配置，因此保持不可验证，没有伪造成功。

## P1–P4 事实台账

| 阶段 | 状态 | 当前事实和剩余门 |
| --- | --- | --- |
| P0 | `PARTIAL` | 当前 HEAD `c313781e` 的 A/B/C 为 47/50/36 Pass，D RuntimeOnly 为 Unverifiable。M5 current-tree audit 8/8 Pass，但完整 `verify-m5.ps1` 在 workspace gateway bootstrap 测试出现一次失败，core closure 仍因 C24 live Unavailable 保持 fail-closed。 |
| P1 | `BLOCKED` | 已有 Host/Web 服务可达，Brain/updater 停止，当前候选未安装。正式签名信任、安装后 SCM、Owner、配置 acknowledgement、BrainReady 和真实 Provider 缺失 |
| P2 | `BLOCKED` | legacy replay binding 修复已提交。真实历史档案 reader、安装 updater/worker/helper、备份密钥和 L3 恢复证据缺失 |
| P3 | `BLOCKED` | Web 五面有组件门，未在 BrainReady、真实 Provider 和 claimed browser session 上联合回归 |
| P4 | `NOT_RUN` | IP01–IP24 没有可由当前 L3 证据关闭的项目 |

当前安装实例只读状态为 `forme-host=Running/Automatic`、`forme-web=Running/Automatic`、`forme-brain=Stopped/Manual`、`forme-release-updater=Stopped/Manual`。实例 image 为旧的 `forme-windows-x86_64-20261109-36f8662-dev`，与当前候选不同。Product URL `http://127.0.0.1:18765/` 可达并显示登录页，登录、Provider key 和安装器操作仍待 Owner 在同一实例中完成。

## P2 运行恢复结论

本轮修复 `b0b8a59` 让已有 legacy review 的 Apply replay 绑定完整原始请求。重放现在同时校验 request digest、review id、original operation id、idempotency key、expected revision、requested deadline、owner 和 evidence digest，并先校验已存 request 自身 digest。focused execution library tests 为 182 passed、1 ignored。

生产 legacy collector 仍是 `UnavailableLegacyRecoveryEvidence`。仓库没有可受信任的历史档案 reader、输入 archive schema/path、publisher 或当前安装实例兼容证明。正式 reader 设计还必须保留首次 evidence 采集时的 journal checkpoint，不能在 intent 后简单重读 current head。IP14、IP15 和 Unknown 恢复矩阵继续保持 `BLOCKED`。

## 下一步顺序

1. 复现并解释 workspace 并发下的 gateway bootstrap 非确定性失败，再运行无外部 Git 配置变量的完整 `verify-m5.ps1`。
2. 在最终 M5 tree 确定后重跑 core release audit。现有 `target/product-closure-p0-current-head/core-brain-audit-current-008a18bf-r1/release-audit-4024da130591492f996608169b4a847eea38d3dfa7f175b2e4d213ff964f.json` 早于 `3bc661cb` receipt 提交，仅作为 fail-closed 诊断证据。
3. 在正式产品设置入口完成 Owner 登录、真实 Provider profile、配置 acknowledgement、Brain start 和 BrainReady。
4. 由受保护 Host 读取 installation binding、active release、pending operation 和 updater capability 后，绑定当前签名候选并取得一次性操作确认。
5. 在同一 release、Provider、owner 和安装实例上逐项执行 IP01–IP24，保存事件序列、stream watermark、反向场景、OS 服务状态、浏览器结果和证据 hash。

在正式信任、安装后身份、真实 Provider、历史档案 reader 和 L3 联合证据到齐前，产品状态保持“核心内核已闭合，产品化进行中”。
