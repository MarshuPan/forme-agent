# forme Personal Agent 产品闭合当前验收

日期为 2026-11-30。本文记录 `docs/prd/27-personal-agent-product-closure-program.md` 在当前源码树上的实测状态。产品闭合仍按 P0 到 P4 顺序推进，历史 receipt 不参与当前结论。

## 当前源码输入

| 项目 | 当前值 |
| --- | --- |
| 分支 | `main` |
| P0 evidence source baseline | `4832e1783ef755168c28989521974bb71366cde4` |
| Product code HEAD | `735cb82` |
| Current repository HEAD | `7008018`，本次提交仅更新验收文档 |
| 采集时工作树 | clean |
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

当前产品代码对应的 release audit 已在 clean tree `cbd9261` 上生成，结果为 release tree、license/NOTICE、依赖、借用、原创性、验收工件、漏洞和威胁画像全部 PASS。core brain closure 仍受真实 Provider C24 Unavailable 和历史 closure inventory 阻断。P0 四波工件仍绑定 `4832e17`，本报告不把它们归因给当前产品代码。

当前代码质量门回执为 `cargo fmt --all -- --check`、workspace check、workspace test（1148 passed，15 ignored）、strict Clippy、`py -3 tools/code-quality.py` 和 `bash tools/compliance-doctor.sh` 全部 PASS。workspace test 包含本轮新增的 opaque recovery transport 边界测试。

当前工作树另有并发进程留下的 `docs/acceptance/installed-product-implementation-progress.md` 修改和 macOS workflow 文档，未纳入本次提交或当前证据。

当前 HEAD 的 bundle 与安装候选回执分别位于 `target/product-closure-p1p2-baseline-20261130/windows-signed-bundle-head-735cb82.json`、`target/product-bundles/forme-windows-x86_64-20261130-735cb82-package/native-build-receipt.json` 和 `target/product-bundles/forme-windows-x86_64-20261130-735cb82-package/artifacts/forme-0.1.0-windows-x86_64-local-dev-signed.exe.signing-receipt.json`。签名使用本机开发证书和信任根，安装状态仍为未执行，候选的 `release_ready` 仍为 false。

## P0 当前证据

四波运行证据均在 `4832e1783ef755168c28989521974bb71366cde4` 重新采集，统一输入摘要为 `sha256:36cb168e4c2452c4d935861191610c090b98ecfaa9e923743a500df150737b45`。随后加入 Host recovery seam 和 Gateway/Web boundary code，当前 HEAD 为 `735cb82`，因此这些 P0 波次不能作为当前 HEAD 的 release receipt。

| 波次 | 场景数 | 通过 | 失败 | 证据目录 |
| --- | ---: | ---: | ---: | --- |
| A | 47 | 47 | 0 | `target/product-closure-p0-20261130-r2/core-brain-wave-current/a` |
| B | 50 | 50 | 0 | `target/product-closure-p0-20261130-r2/core-brain-wave-current/b` |
| C | 36 | 36 | 0 | `target/product-closure-p0-20261130-r2/core-brain-wave-current/c` |
| D RuntimeOnly | 71 | 71 | 0 | `target/product-closure-p0-20261130-r2/core-brain-wave-current/d` |

四波共 204 个场景绑定旧源码基线。D RuntimeOnly 只证明实现、治理和恢复场景可重放，不能代替 C24 真实 Provider 任务，也不能覆盖本次新增的 recovery seam。

当前 C24 真实任务命令为：

```powershell
cargo run -p forme-harness --bin forme-core-brain-d-golden -- --live --out target/product-closure-p0-20261130-r2/core-brain-d-live-current --repeats 2
```

本次结果为 `Unavailable`，进程退出码为 2，六类任务均 `unverifiable=1`，实际试验次数为 0。原因是当前验收进程没有可用的真实 Provider 配置。该结果被保留为不可验证证据，没有升级为通过。

## P1 到 P4 台账

| 阶段 | 当前状态 | 可审计事实 |
| --- | --- | --- |
| P0 | 部分通过，receipt open | 当前质量与四波运行证据已重采，core closure 仍受 C24 和历史 inventory 阻断 |
| P1 | BLOCKED | 当前源码已完成 Inno Setup 编译和本机开发证书 Authenticode 观察，正式信任、原生安装、BrainReady 与真实 Provider 尚未取得 |
| P2 | BLOCKED | Host-only legacy recovery seam 已实现并通过拒绝测试，安装 updater、worker、desktop helper、历史档案 reader 和真实恢复链尚未取得 L3 证据 |
| P3 | BLOCKED | 正式 Web 工作台尚未在 BrainReady 和真实 Provider 条件下完成联合回归 |
| P4 | NOT RUN | IP01 到 IP24 尚无一项可由当前证据关闭 |

已安装实例基线保留在 `target/product-closure-p1p2-baseline-20261130`。该实例的业务 image 早于当前 HEAD，Host 和 Web 可达，Brain 与 updater 停止。产品组件门和 Web 组件门的结果只作为中间证据，不提升为 IP 通过。

本轮已完成 legacy recovery 的 Host-only evidence seam、生产 checkpoint/history digest 读取、Host route、Gateway typed client 和 Web Apply/verify route。默认运行时仍注入 `UnavailableLegacyRecoveryEvidence`，因此没有历史档案 reader 时会 fail closed，不能生成 `Verified` evidence 或提交 review。相关 journal focused test 为 5 passed，Host unavailable collector test 为 1 passed，证明的是边界和拒绝行为。Web 工作台的五面和 typed routes 已有组件测试，唯一真实运行预览仍是 ignored 的受控本地模型 fixture，当前没有真实安装包、真实 Provider、worker/helper 和浏览器断线回归的 L3 入口。上述结果分别记录为 P2/P3 的剩余证据缺口，不能关闭 IP14、IP15、IP17–IP24。

## 下一步闭合顺序

1. 在正式 Web 中完成 Owner 登录并读取 installation、active release、pending operation、Brain 和 Provider 状态。
2. 通过正式设置入口配置一个真实 Provider，完成 config acknowledgement、Brain start 和 BrainReady。
3. 使用当前 `20261130-4832e17` bundle 走签名、安装或升级维护链，重新取得安装后 Host、Web、Brain、worker 和 helper 证据。
4. 在同一源码、同一 Provider 配置下重跑 C24，只有六类任务各两次且独立 verifier 通过时才关闭 C24。
5. 将当前 A、B、C、D 和新的 C24 工件捕获到正式 `docs/acceptance/core-brain-{a,b,c,d}-artifacts`，重新 assemble、verify 和 release audit。
6. 按 IP01 到 IP24 逐项记录 source commit、release digest、OS、服务状态、事件序列、stream watermark、反向场景和证据摘要。

登录、Provider、签名安装和真实 OS 服务证据缺失时，P1 到 P4 与 IP01 到 IP24 保持阻断状态。
