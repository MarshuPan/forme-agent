# forme Personal Agent 产品闭合当前验收

日期为 2026-12-01。本台账按 `docs/prd/27-personal-agent-product-closure-program.md` 记录当前树的可审计事实。状态只取 `PASS`、`FAIL`、`UNVERIFIABLE`、`NOT_RUN` 和 `BLOCKED`。旧 receipt、组件测试和开发服务不提升产品阶段状态。

## 当前源码和产品候选

| 项目 | 当前值 |
| --- | --- |
| branch | `main` |
| source HEAD | M5 gate source `d2673fdf87f59a598a86bd52b15eb1add5a014ad`; this ledger is a docs-only commit on top, with a clean tree; `main` is ahead of `origin/main` by 121 commits and behind by 1 |
| crate graph | 18 crates |
| EventKind | 99，前 97 项保持严格前缀 |
| M5 current-tree receipt | `docs/acceptance/m5-release-audit-artifacts/` 中的唯一 receipt，以独立 `--verify` 与 `--compare` 结果为准 |
| M5 receipt directory | `docs/acceptance/m5-release-audit-artifacts/` |
| M5 receipt verification | `PASS`，独立 `--verify` 和 `--compare` 已通过 |
| Windows bundle | `target/product-bundles/current-fast-pipeline/bundle` |
| Windows candidate | 本地开发签名回执见 `installed-product-windows-local-dev-signing-20261201.md` |

完整 `verify-m5.ps1` 在当前 clean tree `d2673fdf` 上退出 0。S1–S99、18-crate 图、97 EventKind 前缀、M4/M5 golden、workspace check/test、strict Clippy、Python gate、合规和 clean-tree receipt comparison 全部通过，终线为 `M5 FINAL ACCEPTANCE: PASS`。完整日志为 `target/product-closure-p0-current-head/verify-m5-after-config-count-fix-pass.log`。Gateway bootstrap typed-error fixture 已改为先读完整 HTTP 请求，避免 Windows 连接关闭竞态，精确测试连续 50 次和完整 Gateway 测试均通过。之后仅封存台账和回执，当前树又独立运行 M5 `--verify` 与 `--compare`，没有把文档变更误报成再次运行全量 Rust 测试。fast 统一流水线 receipt 绑定实现提交 `08a217c1f4394746d2b4a3aedc48e15da812a697`，未改变 bundle 输入，Web 检查、release binaries、bundle 和 Windows native installer 均通过。

## P0 当前树证据

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| M5 release audit | `PASS` | `m5-release-audit-artifacts/`，`py -3 tools/m5_release_audit.py --verify` 与 `--compare` 均 PASS |
| M5 audit source/release tree | `PASS` | `py -3 tools/m5_release_audit.py --verify docs/acceptance/m5-release-audit-artifacts` |
| M5 audit comparison | `PASS` | `py -3 tools/m5_release_audit.py --compare <final-current-tree-output> docs/acceptance/m5-release-audit-artifacts` |
| Full `verify-m5.ps1` | `PASS` | `target/product-closure-p0-current-head/verify-m5-after-config-count-fix-pass.log`，退出 0，终线 M5 FINAL ACCEPTANCE PASS |
| Unified release pipeline fast smoke | `PASS` | `target/product-bundles/current-fast-pipeline/pipeline-receipt.json`，pipeline source `08a217c1f4394746d2b4a3aedc48e15da812a697`，后续仅为 receipt 封存提交，Web check、release binaries、bundle、unsigned native Windows installer 四步通过 |
| Failed gateway test targeted rerun | `PASS` | `target/product-closure-p0-current-head/gateway-bootstrap-targeted-3bc661cb.log`，1 passed、0 failed |
| focused P2 replay regression | `PASS` | `cargo test -p forme-execution --lib --locked`，182 passed，1 ignored |
| release compilation | `PASS` | `cargo build --locked --release --workspace --bins`，37 crates compiled |
| Installed host foundation component gate | `PASS` | `target/product-closure-p0-current-head/verify-installed-host-current.log`，所有命名宿主/worker/recovery/readiness cases 通过，脚本明确 IP01–IP24 NOT_RUN |
| Web identity component gate | `PASS` | `target/product-closure-p0-current-head/verify-web-identity-current.log`，25 named tests 通过，IP01–IP24 NOT_RUN |
| Web workbench component gate | `PASS` | `target/product-closure-p0-current-head/verify-web-workbench-current.log`，8 named cases 通过，真实 Provider、claimed browser session 和 IP01–IP24 NOT_RUN |
| Web ingress component gate | `PASS` | `target/product-closure-p0-current-head/verify-web-ingress-current.log`，15 named tests与4项多进程 smoke 通过，IP01–IP24 NOT_RUN |
| Product configuration component gate | `PASS` | `target/product-closure-p0-current-head/verify-product-configuration-current-fixed.log`，81 Rust tests、network fence、brain preferences、managed skills 与4项多进程 smoke 通过 |
| Workbench correction component gate | `PASS` | `target/product-closure-p0-current-head/verify-workbench-correction-current.log`，纠正、撤回、重启和认证桥接通过，真实 Provider与IP20/IP24 NOT_RUN |
| C24 live | `UNVERIFIABLE` | `target/product-closure-p0-current-head/c24-live-2835be4`，runner exit 2，六类任务均 `unverifiable=1` |
| core release audit | `BLOCKED` | `target/product-closure-p0-current-head/core-brain-audit-final-e72e897/`，8 项供应链检查 PASS，C24/Evidence 按预期 fail-closed |

最近一次 C24 runner 实测使用正式 runner，三个文件摘要如下：`product-golden.json` `sha256:fce526ac6b05d355307b1fbde1bfb6743e430f1b475b67659dc36b896be58d3a`、`score.json` `sha256:f761575e6b75a5be8bb6c9e5c3bb50f2b4b550e881f474c445c1c0828715aafd`、`report.txt` `sha256:1ff14e405616a69dc5a5abe164bdbff3e8bf5192737b6afb2e9a6b7aa9f355dd`。该 runner 发现 Process、User 和 Machine 层均没有可用 `FORME_MODEL_*` 配置，因此保持不可验证，没有伪造成功。core audit 也拒绝了该 artifact 的 source mismatch。

## P1–P4 事实台账

| 阶段 | 状态 | 当前事实和剩余门 |
| --- | --- | --- |
| P0 | `PARTIAL` | 当前 clean HEAD 的 A/B/C 为 47/50/36 Pass，D RuntimeOnly 为 Unverifiable。M5 current-tree audit 8/8 Pass，完整 `verify-m5.ps1` 通过，core closure 仍因 C24 live Unavailable 和 D RuntimeOnly 保持 fail-closed。 |
| P1 | `BLOCKED` | 已有 Host/Web 服务可达，Brain/updater 停止，当前候选未安装。正式签名信任、安装后 SCM、Owner、配置 acknowledgement、BrainReady 和真实 Provider 缺失 |
| P2 | `BLOCKED` | legacy replay binding 修复已提交。真实历史档案 reader、安装 updater/worker/helper、备份密钥和 L3 恢复证据缺失 |
| P3 | `BLOCKED` | Web 五面有组件门，未在 BrainReady、真实 Provider 和 claimed browser session 上联合回归 |
| P4 | `NOT_RUN` | IP01–IP24 没有可由当前 L3 证据关闭的项目 |

当前安装实例只读状态为 `forme-host=Running/Automatic`、`forme-web=Running/Automatic`、`forme-brain=Stopped/Manual`、`forme-release-updater=Stopped/Manual`。实例 image 为旧的 `forme-windows-x86_64-20261109-36f8662-dev`，与当前候选不同。Product URL `http://127.0.0.1:18765/` 可达并显示登录页，登录、Provider key 和安装器操作仍待 Owner 在同一实例中完成。

## P2 运行恢复结论

本轮修复 `b0b8a59` 让已有 legacy review 的 Apply replay 绑定完整原始请求。重放现在同时校验 request digest、review id、original operation id、idempotency key、expected revision、requested deadline、owner 和 evidence digest，并先校验已存 request 自身 digest。focused execution library tests 为 182 passed、1 ignored。

生产 legacy collector 仍是 `UnavailableLegacyRecoveryEvidence`。仓库没有可受信任的历史档案 reader、输入 archive schema/path、publisher 或当前安装实例兼容证明。正式 reader 设计还必须保留首次 evidence 采集时的 journal checkpoint，不能在 intent 后简单重读 current head。IP14、IP15 和 Unknown 恢复矩阵继续保持 `BLOCKED`。

## 下一步顺序

1. 在正式产品设置入口完成 Owner 登录、真实 Provider profile、配置 acknowledgement、Brain start 和 BrainReady。
2. 由受保护 Host 读取 installation binding、active release、pending operation 和 updater capability 后，绑定当前签名候选并取得一次性操作确认。
3. 在同一 release、Provider、owner 和安装实例上逐项执行 IP01–IP24，保存事件序列、stream watermark、反向场景、OS 服务状态、浏览器结果和证据 hash。

在正式信任、安装后身份、真实 Provider、历史档案 reader 和 L3 联合证据到齐前，产品状态保持“核心内核已闭合，产品化进行中”。
