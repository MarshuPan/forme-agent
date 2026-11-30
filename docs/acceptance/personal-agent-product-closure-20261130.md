# forme Personal Agent 产品闭合当前验收

日期为 2026-12-01，延续 2026-11-30 台账。本文记录 `docs/prd/27-personal-agent-product-closure-program.md` 在当前源码树上的实测状态。产品闭合仍按 P0 到 P4 顺序推进，历史 receipt 不参与当前结论。

## 2026-12-01 当前树刷新

本次刷新提交为 `87292f0`。`NOTICE` 已同步当前锁定依赖 `xcap 0.9.11` 和 `rustix 1.1.6`。独立 `core_brain_release_audit.py` 已确认 `release_tree`、`license_notice`、`direct_dependencies`、`borrowing_records`、`upstream_copy`、`acceptance_artifacts` 和 `ecosystem_threat_profile` 通过。`vulnerability_audit` 在一次审计运行中因 `cargo-audit` 输出未被解析为 JSON 而失败，随后直接执行 `cargo audit --json` 返回 0 且报告 0 vulnerabilities。C24 源码匹配与闭合证据仍按 fail-closed 处理。

已基于当前工作树的现有 release binaries 生成新的 Windows 本地候选。bundle 为 `target/product-bundles/forme-windows-x86_64-20261201-87292f0`，18 个产品文件的 content digest 为 `sha256:63ae787d939ccc828b3b34250a4b4e11e46144d39b7e2aa401996bd8a3fac75a`。Inno Setup 6.6.1 编译回执为 `target/product-bundles/forme-windows-x86_64-20261201-87292f0-package/native-build-receipt.json`，安装器 SHA-256 为 `sha256:97197590f85cf97f8b672f6acaf170f11e797a18cce39545390638e7188128ac`。该候选仍未正式签名、未安装，`release_ready=false`，不能关闭 IP01 或任何安装后 IP。

`925734a` 完成 BrainReadiness 协议与正式 Web probe。当前树的 `cargo fmt --all -- --check`、`cargo check --workspace --all-targets --locked`、workspace test（1150 passed，15 ignored）、strict Clippy、protocol readiness 单测 2/2、Gateway 单测 104 passed/1 ignored、Web TypeScript/Vite build 和开发 Web lifecycle readiness 负向场景均通过。该实现只收紧状态判定和产品入口，没有新增 crate、依赖或脑事件。

随后发现嵌入式 Web 资源仍引用旧的前端 JS 哈希。`d92e800` 重新生成了 Gateway embedded assets，`npm.cmd run verify` 现为 100/100 前端测试通过，Vite 构建和 `build-web --check` 均通过。

当前完整 core release audit 工件为 `target/product-closure-p0-current-head/core-brain-audit-current-363fd73/release-audit-52aadf9f6f355d696f2e807b014149d5ecd0df391901b6f2fd1b7624865b35ae.json`。本次 `release_tree`、`license_notice`、依赖、借用、原创性、验收工件、漏洞和生态威胁检查全部通过，`core_brain_closure` 仍因 C24 source mismatch 与 closure evidence invalid fail-closed。该审计退出码为 1，不能写成 core closure 或产品发布通过。

## 当前源码输入

| 项目 | 当前值 |
| --- | --- |
| 分支 | `main` |
| P0 evidence source | `6306fbbfe8505a7bcd59b8cd018119636ba60247` |
| Repository HEAD (source baseline) | `6306fbb` |
| Product code commit | `735cb82` |
| Last clean audit tree | `cbfb79e`，工件路径见下文 |
| P0 采集时工作树 | clean |
| crate 图 | 18 crates |
| EventKind | 99，前 97 个保持严格前缀 |
| workspace contract | PASS |
| Windows bundle | `20261130-735cb82` |
| bundle 状态 | unsigned，native installation not performed，release_ready false |
| Windows native installer candidate | `target/product-bundles/forme-windows-x86_64-20261130-735cb82-package/artifacts/forme-0.1.0-windows-x86_64.exe` |
| native compilation | PASS，pinned Inno Setup 6.6.1，artifact SHA-256 `0b05b76489e1e9a3599186036437771cf736c0dc29f60ec5c83b1ffbfc4a0ae8` |
| local-dev Authenticode installer | `target/product-bundles/forme-windows-x86_64-20261130-735cb82-package/artifacts/forme-0.1.0-windows-x86_64-local-dev-signed.exe` |
| local-dev Authenticode | PASS，`Valid/trusted`，signed SHA-256 `00a93f73b6654ae753aeca26ac6160ba7ca2df57b0106cdfda452fcf52642b23`，独立观察 `target/product-closure-p1p2-baseline-20261130/windows-signed-bundle-head-735cb82.json` |
| local-dev signed bundle | `target/product-bundles/forme-windows-x86_64-20261130-735cb82-signed-local-dev-20261130` |
| local-dev 离线验签 | PASS，release digest `sha256:d9544dd47e7262d81deb9a08421db9d5748656739fce2f4d0289e06fd961e2f1` |

最近一次 clean tree `cbfb79e` 上的 release/M5 audit 已通过 release tree、license/NOTICE、依赖、借用、原创性、验收工件、漏洞和威胁画像检查。随后只有本验收台账发生文档更新。core brain closure 仍受真实 Provider C24 Unavailable 和 D 波历史 live inventory 阻断。

当前代码质量门回执为 `cargo fmt --all -- --check`、workspace check、workspace test（1148 passed，15 ignored）、strict Clippy、`py -3 tools/code-quality.py`、`bash tools/compliance-doctor.sh` 和 `cargo audit` 全部 PASS。workspace test 包含本轮新增的 opaque recovery transport 边界测试。当前基线将 xcap 固定到 0.9.11、rustix 固定到 1.1.6，并刷新 xcb/Wayland/sha2 传递依赖，M2 18-crate/no-new-edge 门同步通过。

当前阶段只更新 A/B/C 的正式证据工件和本验收台账。D 的旧 live 工件保留原样，避免把 RuntimeOnly 结果冒充 C24。

当前 HEAD 的 bundle 与安装候选回执分别位于 `target/product-closure-p1p2-baseline-20261130/windows-signed-bundle-head-735cb82.json`、`target/product-bundles/forme-windows-x86_64-20261130-735cb82-package/native-build-receipt.json` 和 `target/product-bundles/forme-windows-x86_64-20261130-735cb82-package/artifacts/forme-0.1.0-windows-x86_64-local-dev-signed.exe.signing-receipt.json`。签名使用本机开发证书和信任根，安装状态仍为未执行，候选的 `release_ready` 仍为 false。

当前 clean-tree audit 工件位于 `target/product-closure-p0-current-head/release-audit-clean-cbfb79e` 和 `target/product-closure-p0-current-head/m5-audit-clean-cbfb79e`，两个工件均已独立 `--verify`。

## P0 当前证据

A、B、C 和 D RuntimeOnly 已在当前源码基线重新采集，A/B/C 工件已经写回正式 acceptance 目录并通过独立 `verify-wave`。统一源码输入为 `6306fbbfe8505a7bcd59b8cd018119636ba60247`，输入摘要为 `sha256:657bd01527117b21d0be666146f288779d8ac2aac60e04179c4e0c02aec8754e`。

| 波次 | 场景数 | 通过 | 失败 | 证据目录 |
| --- | ---: | ---: | ---: | --- |
| A | 47 | 47 | 0 | `docs/acceptance/core-brain-a-artifacts` |
| B | 50 | 50 | 0 | `docs/acceptance/core-brain-b-artifacts` |
| C | 36 | 36 | 0 | `docs/acceptance/core-brain-c-artifacts` |
| D RuntimeOnly | 71 | 71 | 0 | `target/product-closure-p0-current-head/d` |

四波共 204 个场景均为零失败、零忽略。D RuntimeOnly 只证明实现、治理和恢复场景可重放，不能代替 C24 真实 Provider 任务，也不能覆盖安装后产品链路。

当前 C24 真实任务命令为：

```powershell
cargo run -p forme-harness --bin forme-core-brain-d-golden -- --live --out target/product-closure-p0-20261130-r2/core-brain-d-live-current --repeats 2
```

本次结果为 `Unavailable`，进程退出码为 2，六类任务均 `unverifiable=1`，实际试验次数为 0。原因是当前验收进程没有可用的真实 Provider 配置。该结果被保留为不可验证证据，没有升级为通过。

最新一次真实 Provider 不可用工件仍位于 `target/product-closure-p0-current-head/c24-live-a3488f6`，其中 `product-golden.json`、`score.json` 和 `report.txt` 的 `source_commit` 为 `a3488f62198249b7a63c88786da67405271061f4`。本次新基线只重封 A/B/C/D RuntimeOnly，未把 C24 unavailable 升级为通过。

## P1 到 P4 台账

| 阶段 | 当前状态 | 可审计事实 |
| --- | --- | --- |
| P0 | 部分通过，receipt open | 当前 HEAD 的 A/B/C 已 sealed 并写回，D 仍只有 RuntimeOnly，core closure 仍受 C24 和正式 D inventory 阻断 |
| P1 | BLOCKED | 当前源码已完成 Inno Setup 编译和本机开发证书 Authenticode 观察，正式信任、原生安装、BrainReady 与真实 Provider 尚未取得 |
| P2 | BLOCKED | Host-only legacy recovery seam 已实现并通过拒绝测试，安装 updater、worker、desktop helper、历史档案 reader 和真实恢复链尚未取得 L3 证据 |
| P3 | BLOCKED | 正式 Web 工作台尚未在 BrainReady 和真实 Provider 条件下完成联合回归 |
| P4 | NOT RUN | IP01 到 IP24 尚无一项可由当前证据关闭 |

已安装实例基线保留在 `target/product-closure-p1p2-baseline-20261130`。该实例的业务 image 早于当前源码基线，Host 和 Web 可达，Brain 与 updater 停止。产品组件门和 Web 组件门的结果只作为中间证据，不提升为 IP 通过。

本轮组件门已重新收口。`target/product-closure-p0-current-head/web-ingress-latest.log` 为 Web ingress 15/15 命名测试和进程 smoke PASS，`web-identity-latest.log` 为 25/25 PASS，`web-workbench-latest.log` 为 8 个组件场景 PASS，产品配置与 installed-host foundation 组件门 PASS。它们都明确标记 native installer、真实 Provider、claimed-session browser 和 IP01–IP24 为 NOT_RUN。Web ingress 验证脚本此前漏列 1 个 opaque legacy recovery 测试，已补齐并重跑通过。

HostStatus 的 `Ready` 仍只表示 Host 控制面服务运行且当前配置已 acknowledgement，尚未把 BrainReady 映射回 Host 状态，也没有读取 AgentExecution peer、managed worker binding、notification backend 或真实 Provider 的安装后证据。当前已在 canonical contract、protocol、Gateway 和 Web 中落地版本化 `BrainReadiness` DTO 及认证只读 `/api/v1/brain/runtime/readiness`。该 probe 绑定 owner、store、composition、doctor、config revision 和 model profile，Web 只有在 `state=ready` 时才读取完整 runtime manifest。开发 runtime 的负向生命周期测试已验证未 acknowledgement 时返回 `state=unavailable`，真实 managed core、Provider、worker/helper 和浏览器联合回归仍未闭合。

本轮已完成 legacy recovery 的 Host-only evidence seam、生产 checkpoint/history digest 读取、Host route、Gateway typed client 和 Web Apply/verify route。默认运行时仍注入 `UnavailableLegacyRecoveryEvidence`，因此没有历史档案 reader 时会 fail closed，不能生成 `Verified` evidence 或提交 review。相关 journal focused test 为 5 passed，Host unavailable collector test 为 1 passed，证明的是边界和拒绝行为。Web 工作台的五面和 typed routes 已有组件测试，唯一真实运行预览仍是 ignored 的受控本地模型 fixture，当前没有真实安装包、真实 Provider、worker/helper 和浏览器断线回归的 L3 入口。上述结果分别记录为 P2/P3 的剩余证据缺口，不能关闭 IP14、IP15、IP17–IP24。

## 下一步闭合顺序

1. 在正式 Web 中完成 Owner 登录并读取 installation、active release、pending operation、Brain 和 Provider 状态。
2. 通过正式设置入口配置一个真实 Provider，完成 config acknowledgement、Brain start 和 BrainReady。
3. 使用当前 `20261130-735cb82` bundle 走签名、安装或升级维护链，重新取得安装后 Host、Web、Brain、worker 和 helper 证据。
4. 在同一源码、同一 Provider 配置下重跑 C24，只有六类任务各两次且独立 verifier 通过时才关闭 C24。
5. 将当前 A、B、C、D 和新的 C24 工件捕获到正式 `docs/acceptance/core-brain-{a,b,c,d}-artifacts`，重新 assemble、verify 和 release audit。
6. 按 IP01 到 IP24 逐项记录 source commit、release digest、OS、服务状态、事件序列、stream watermark、反向场景和证据摘要。

登录、Provider、签名安装和真实 OS 服务证据缺失时，P1 到 P4 与 IP01 到 IP24 保持阻断状态。
