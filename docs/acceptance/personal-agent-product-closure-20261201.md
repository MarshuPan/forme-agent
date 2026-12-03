# forme Personal Agent 产品闭合当前验收

## 2026-12-03 当前 HEAD `5636251a`

本节覆盖当前树 `5636251aded6a31974a1d84f6b7526ee0a6f36f8`，此前日期的记录保持为历史证据。

| 检查 | 当前结果 | 证据 |
| --- | --- | --- |
| 工作树与质量门 | `PASS` | `cargo fmt --all -- --check`、`cargo check --workspace --all-targets`、`cargo test --workspace --all-targets -j 1`、strict Clippy、`py -3 tools/code-quality.py`、`bash tools/compliance-doctor.sh` |
| Windows pipeline candidate | `PASS` | `target/product-bundles/windows-5636251aded6-69f859fc0ff7-pipeline/pipeline-receipt.json`，`release_digest=sha256:425b05abbed05d4da5436c3b1173648cae3b02644326d9591d3c264e36590755`，Authenticode=`Valid` |
| 当前设备只读预检 | `BLOCKED_EXISTING_FIXED_INSTALLATION` | `target/device-acceptance-5636251/current-device-preflight.json` |
| 当前设备服务 | `UNVERIFIABLE` | Host/Web 运行，Brain/updater 停止，受保护 installation manifest、active release 和 pending operation 仍需管理员 Host evidence |
| C24 LiveConfigured | `UNVERIFIABLE` | `target/core-waves-5636251-managed-a29cc258f772434282cf241dfc9dbd77`、`3c6c26d0ed9f458f9bbe793d281eb327`、`04d79db2fa784210998a78fa71f5d130` |
| C24 failure classification | `provider_error` / `supervision_tick_unavailable` | 真实 Provider 普通对话可用，ComplexTools、LongWorkspace、FailureRecoordination 未形成完整重复通过，typed verifier 未返回 `Pass` |
| P0–P4 | `P0 BLOCKED`、`P1–P3 BLOCKED`、`P4 NOT_RUN` | `target/device-acceptance-5636251/closure-final/product-closure-receipt.json` |

C24 运行使用产品 Web 已生成的受管 profile，provider 为 `compatible`，model 为 `gpt-6.1-sol`，base URL 为受管配置中的 HTTPS 地址。密钥正文没有写入日志、回执或仓库。独立 runner 只支持当前进程环境变量映射，不能通过 Web 或 Host 代理读取受管凭据。下一次重跑需要管理员 PowerShell 执行 `C:\Users\shu\ego\forme-closure-20261203\run-managed-c24.ps1`，完成后由独立 `forme-core-brain-d-artifact-verify --require-pass` 复核。

当前设备没有执行安装、升级、停服、覆盖、迁移、卸载、Owner 认领或 Brain 启动。旧安装的服务和 pending operation 未被盲目终止。管理员 C24 读取和受保护 Host evidence 取得前，不提升 P0 或任何 IP01–IP24。

日期为 2026-12-01。本台账按 `docs/prd/27-personal-agent-product-closure-program.md` 记录当前树的可审计事实。状态只取 `PASS`、`FAIL`、`UNVERIFIABLE`、`NOT_RUN` 和 `BLOCKED`。旧 receipt、组件测试和开发服务不提升产品阶段状态。

## 2026-12-03 当前设备上的候选 d7b96597

Windows 原生验收使用当前 Windows 11 x86_64 设备。[原生验收计划](installed-product-windows-native-acceptance-plan.md)给出可重复执行的预检命令及已认领实例的升级路径。

| 检查 | 本次结果 | 本机证据 |
| --- | --- | --- |
| 候选打包 | `d7b965974c791378a352043c9f60f1ef2adb05c0` 的 release 流水线通过，M5 通过。安装包采用本机开发证书，SHA-256 为 `053bae83b808e766138be3fa512346a26b2b5ae65b247fdca0317b8d8f313f5f` | `target/product-bundles/windows-d7b965974c79-b29961c7a028-pipeline/pipeline-receipt.json` |
| 本机预检 | 已有固定目录与四个 SCM 服务，Host/Web 运行，Brain/updater 停止。首装前置为 `BLOCKED_EXISTING_FIXED_INSTALLATION`。下一项为从受保护 Host 核对安装身份、活动版本与待处理操作 | `target/product-closure-d7b96597-local/current-device-preflight.json` |
| 产品阶段 | P0–P3 `BLOCKED`，P4 `NOT_RUN`。Core 审计报告 C24 真实 Provider 证据不可验证及四波证据清单失效。候选安装、BrainReady 与 IP01–IP24 L3 仍待执行 | `target/product-closure-d7b96597-local/product-closure-receipt.json`、`target/core-audit-d7b96597/` |

后续各节保留相应日期与源码提交的历史记录。

## 2026-12-01 源码和产品候选

| 项目 | 当前值 |
| --- | --- |
| branch | `main` |
| source baseline | `e0a845922799c4b65c59cd618d8862bf3a04092d`，最近一次产品闭合回执捕获的 clean tree；M5 receipt 已验证，core/C24 receipt 尚未重新封存 |
| crate graph | 18 crates |
| EventKind | 99，前 97 项保持严格前缀 |
| M5 current-tree receipt | `docs/acceptance/m5-release-audit-artifacts/` 中的唯一 receipt，以独立 `--verify` 与 `--compare` 结果为准 |
| M5 receipt directory | `docs/acceptance/m5-release-audit-artifacts/` |
| M5 receipt verification | `PASS`，独立 `--verify` 和 `--compare` 已通过 |
| Windows bundle | `target/product-bundles/windows-b4ad87165e93-d11fedba3a42-pipeline/bundle` |
| Windows candidate | source `b4ad87165e93` 的本机开发候选，unsigned、未安装、`product_acceptance=not_performed` |

历史 clean tree `d945c00` 上的完整 `verify-m5.ps1` 曾退出 0。该日志和对应 core/C24 工件属于历史源码输入，不能作为最近产品闭合基线 `e0a845922799c4b65c59cd618d8862bf3a04092d` 的 core/C24 通过依据。该基线的 M5 release audit 已独立验证，core/C24 复核因缺少可用 `FORME_MODEL_*` 配置而未完成。fast 统一流水线和新的单命令 Windows 入口已通过本机候选构建，候选仍未安装或发布。后续仅更新本台账的提交不改变上述产品证据输入。

## P0 当前树证据

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| M5 release audit | `PASS` | `m5-release-audit-artifacts/`，`py -3 tools/m5_release_audit.py --verify` 与 `--compare` 均 PASS |
| M5 audit source/release tree | `PASS` | `py -3 tools/m5_release_audit.py --verify docs/acceptance/m5-release-audit-artifacts` |
| M5 audit comparison | `PASS` | `py -3 tools/m5_release_audit.py --compare <final-current-tree-output> docs/acceptance/m5-release-audit-artifacts` |
| Full `verify-m5.ps1` | `PASS` | `target/product-closure-p0-current-head/verify-m5-live-d945c00.log`，退出 0，终线 M5 FINAL ACCEPTANCE PASS |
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
| C24 live | `BLOCKED` | 当前 HEAD 重新运行 `forme-core-brain-d-golden --live` 返回 `Unverifiable (Unavailable)`，当前环境缺少可用 `FORME_MODEL_*` 配置；`c24-a260a75d` 属于旧源码输入 |
| core release audit | `BLOCKED` | 当前 HEAD 的 core receipt 尚未重新封存。`core-brain-audit-live-a78b6fe-retry/` 属于旧源码输入，不能提升当前 P0 |

旧 C24 runner 曾使用本机模型配置并绑定 source `a260a75d33f4b542f69347ecc4b1c89a09274a1f`。该结果仅作为历史证据保存，不能代表当前 HEAD。当前重新生成需要可用模型配置，并在资源门通过后重新运行 D runtime 和 core audit。

## P1–P4 事实台账

| 阶段 | 状态 | 当前事实和剩余门 |
| --- | --- | --- |
| P0 | `BLOCKED` | 当前 HEAD 的 M5 current-tree audit 已通过，但 core/C24 未在同一源码输入上重新封存。历史完整 `verify-m5.ps1`、旧 C24 和旧 core audit 不关闭当前 P0。 |
| P1 | `BLOCKED` | 已有 Host/Web 服务可达，Brain/updater 停止，当前候选未安装。正式签名信任、安装后 SCM、Owner、配置 acknowledgement、BrainReady 和真实 Provider 缺失 |
| P2 | `BLOCKED` | legacy replay binding 修复已提交。主线默认 collector 仍 fail-closed。已有历史 reader 需要与主线冻结 DTO、schema nullable 规则和 held journal checkpoint 重新适配，当前没有可接受的历史实例输入。安装 updater/worker/helper、备份密钥和 L3 恢复证据仍缺失 |
| P3 | `BLOCKED` | Web 五面有组件门，未在 BrainReady、真实 Provider 和 claimed browser session 上联合回归 |
| P4 | `NOT_RUN` | IP01–IP24 没有可由当前 L3 证据关闭的项目 |

当前安装实例只读状态为 `forme-host=Running/Automatic`、`forme-web=Running/Automatic`、`forme-brain=Stopped/Manual`、`forme-release-updater=Stopped/Manual`。实例 image 为旧的 `forme-windows-x86_64-20261109-36f8662-dev`，与当前候选不同。Product URL `http://127.0.0.1:18765/` 可达并显示登录页，登录、Provider key 和安装器操作仍待 Owner 在同一实例中完成。

## P2 运行恢复结论

本轮修复 `b0b8a59` 让已有 legacy review 的 Apply replay 绑定完整原始请求。重放现在同时校验 request digest、review id、original operation id、idempotency key、expected revision、requested deadline、owner 和 evidence digest，并先校验已存 request 自身 digest。focused execution library tests 为 182 passed、1 ignored。

生产 legacy collector 仍是 `UnavailableLegacyRecoveryEvidence`。同仓另有历史档案 reader 和 native Host 装配实现，但它与主线冻结 DTO 存在 schema nullable、历史/当前 release identity 和 held journal checkpoint 差异，不能直接折算为主线 Verified。当前没有可接受的历史实例输入，正式 reader 适配仍需保留首次 evidence 采集时的 journal checkpoint，不能在 intent 后简单重读 current head。IP14、IP15 和 Unknown 恢复矩阵继续保持 `BLOCKED`。

## 下一步顺序

1. 在正式产品设置入口完成 Owner 登录、真实 Provider profile、配置 acknowledgement、Brain start 和 BrainReady。
2. 由受保护 Host 读取 installation binding、active release、pending operation 和 updater capability 后，绑定当前签名候选并取得一次性操作确认。
3. 在同一 release、Provider、owner 和安装实例上逐项执行 IP01–IP24，保存事件序列、stream watermark、反向场景、OS 服务状态、浏览器结果和证据 hash。

在正式信任、安装后身份、真实 Provider、历史档案 reader 和 L3 联合证据到齐前，产品状态保持“核心内核已闭合，产品化进行中”。

## 2026-12-02 当前发布工作流收口

当前源码为最终 clean HEAD。本轮把功能更新后的 Windows 候选打包收敛为同一条入口，代码提交为 `a2650833`、`945e049c`，流程文档提交为 `b4ad8716`、`1220a17c`，M5 receipt 已按最终树重新封存。

- 日常候选入口为 `py -3 packaging/package_windows.py`。它检查构建资源、准备锁定的 Inno Setup 工具链、复用 Cargo target、调用统一 `tools/release-pipeline.mjs --profile fast`，并在新的 attempt 目录写入 `pipeline.log`、`pipeline-receipt.json` 和原生构建回执。
- Web 资源尚未提交时，日常候选使用 `py -3 packaging/package_windows.py --refresh-web`。正式模式会拒绝该选项，要求先提交生成资源，再从 clean tree 生成正式候选。
- 正式候选入口为 `py -3 packaging/package_windows.py --release-config <仓库外 JSON> --version <major.minor.patch>`。入口先校验 clean tree、外部签名输入、信任配置和证书指纹，再进入统一 release profile。私钥不进入仓库、日志或回执。
- GitHub Actions 的 Windows workflow 复用同一 release pipeline。`main` push 走 fast，版本 tag 或手动 release 走 release，并上传候选和完整回执。流水线不执行安装、服务切换、Owner 认领或 Provider 配置。
- 本机实际候选回执为 `target/product-bundles/windows-b4ad87165e93-d11fedba3a42-pipeline/pipeline-receipt.json`，source commit 为 `b4ad87165e93e09c7b5f33b19e877483eb4ad7a3`，pipeline 状态为 `pass`，Windows x64 安装器 SHA-256 为 `0ae474c7163970e6107c8f391ab568255a26989191c055831be4d241b385a95e`。该候选保持 unsigned、未安装和 `product_acceptance=not_performed`。
- focused 回归为 `python -m unittest tools.tests.test_package_windows` 6/6，以及 `node --test tools/tests/release_pipeline.test.mjs` 9/9。它们只证明打包入口和回执校验，不能提升 P1–P4 或 IP01–IP24。
- 产品闭合汇总入口 `py -3 tools/product_closure.py --out target/product-closure-current` 已在 clean source `51886b211025314911bdd751ec89b67b4d42dd1d` 上运行并生成 `target/product-closure-current/product-closure-receipt.json`。该回执 digest 为 `sha256:f44ac8ec0489a49f9732d4db02c3fe4f4968dd04c936492113b0fe96aef9920a`，把 build resources 标为 `BLOCKED`、M5 标为 `PASS`、P0 标为 `BLOCKED`、P1–P3 标为 `BLOCKED`、P4 标为 `NOT_RUN`，没有使用旧候选或组件门提升产品状态。新增闭合编排器与既有打包测试共 11/11 通过，`py -3 tools/code-quality.py` 通过。

本段只记录当前发布路径的实现和 focused 回归。M5 当前树 receipt 的 `--verify` 与 `--compare` 已通过。core receipt 仍需在可用模型配置和足够构建空间下重跑 D runtime 与 C24 复核后封存，当前 P0 因此保持 `BLOCKED`。P1/P2/P3 继续为 `BLOCKED`，P4 继续为 `NOT_RUN`，直到取得正式安装后 L3 证据。

### 当前树复核结果

- 当前唯一 M5 release audit receipt 已重新生成并写回仓库。对该目录执行 `--verify` 与针对本轮输出的 `--compare` 均为 `PASS`，receipt digest 以目录中唯一文件为准。
- 同一 HEAD 的 core release audit 仍为 `FAIL`。现有 C24 product-golden 和四波 portable evidence 与当前源码证据不一致，重新生成 LiveConfigured C24 需要可用的 `FORME_MODEL_*` 配置。当前运行 `forme-core-brain-d-golden --live --out ... --repeats 2` 返回 `Unverifiable (Unavailable)`，退出码为 `2`。
- 因此 core receipt 未重新封存，P0 的 M5 子门已通过，core/C24 子门保持 `BLOCKED`。没有使用旧 core receipt 或失败现场提升 P0，也没有改写已提交的 C24 工件。

## 2026-12-02 闭合编排复核

在 clean source `ab1d694967e8e9f63f47531d35cc7f65a2a735df` 上运行 `py -3 tools/product_closure.py --package --out target/product-closure-current`，生成回执 digest `sha256:22fe3a17b2b8d305d24be21814f31aa99a8216c8e5033986db4757e754960399`。标准 Windows 打包入口在构建资源门处停止，结果为 `LOW_SPACE`，没有产生新的当前 HEAD 候选。编排器自动发现的最近候选仍绑定旧 source `b4ad87165e93e09c7b5f33b19e877483eb4ad7a3`，因此保持 `BLOCKED`。P0–P3 和 P4 状态未提升。

## 2026-12-02 闭合工作流硬化

- `tools/product_closure.py` 在请求的输出目录已有内容时，自动创建 `attempts/<source>-<utc>-<nonce>` 子目录并写入新的回执和日志。旧回执保留原路径，重复运行不会覆盖审计证据。首次使用空目录时仍写入该目录，现有 CI 产物路径保持兼容。
- Windows Actions 的 `release` profile 在闭合步骤前生成新的 M5 artifact set，并把它显式传给 `product_closure.py --m5-current`。因此 release workflow 的 P0 比较使用同一运行的 fresh 工件。`fast` profile 不伪造 M5 当前树证据，仍会保持相应阶段为 `BLOCKED`。
- 本轮 focused 验证为 `py -3 -m unittest tools.tests.test_product_closure tools.tests.test_package_windows`，14/14 通过；`node --test tools/tests/release_pipeline.test.mjs`，9/9 通过；`py -3 tools/code-quality.py`，`PASS`。本机重新运行闭合编排器后生成的 attempt 回执仍正确判定 P0 `BLOCKED`、P1–P3 `BLOCKED`、P4 `NOT_RUN`，没有把流程硬化误报为产品验收。

## 2026-12-02 候选 `c85e194e` 的封存与当前设备验收安排

本节记录候选 `c85e194e` 的封存结果，对应 `target/product-closure-final-c85e194-release/product-closure-receipt.json`。查验后续候选时，按表中步骤核对其源码提交及同次回执。

| 项目 | 当前结果 | 证据 |
| --- | --- | --- |
| M5 current-tree receipt | `PASS` | `docs/acceptance/m5-release-audit-artifacts/` 中的唯一 receipt，使用 `py -3 tools/m5_release_audit.py --verify` 与 `--compare` 核对 |
| Core brain receipt | `PASS` | `docs/acceptance/core-brain-closure-release-audit-artifacts/` 中的唯一 receipt，使用 `py -3 tools/core_brain_release_audit.py --verify` 核对，9 项检查通过 |
| Windows candidate | `PASS` | `target/product-bundles/windows-c85e194eee27-695d916a9eba-pipeline/pipeline-receipt.json` 记录本次源码提交与构建产物 |
| Local development release candidate | `PASS` | 同一 pipeline receipt 的 release profile 记录 M5、signed release、离线 Host 验签和 Authenticode 结果 |
| Product closure | `P0 PASS` | 本次闭合回执记录匹配的源码提交及通过的 M5、core 和 candidate 检查 |
| Installed product stages | `P1–P3 BLOCKED`, `P4 NOT_RUN` | 当前没有可绑定的安装后 L3 receipt，IP01–IP24 未提升 |

该本机开发 release 的 release digest 为 `sha256:c4bc3d2e7535daf81ccd951dc295ebe340de5eadc463c691a2d0e0ac21e2ce1a`，signed installer 的 SHA-256 为 `ffdfc05a8b9bc4b082dd38a92d16428df860d6937266a23c98308696f3b31e54`。Authenticode 为 `Valid`，证书指纹为 `3A6241B8942F2CB07A342C76FB9A5D5CF68CB2B1`。该证书属于本机开发链，不能作为正式发布信任。正式发布 profile、正式证书和独立正式信任根仍未配置。

本机 profile 位于仓库外的 `C:\Users\shu\.codex\local-secrets\forme\release-local-dev.json`。私钥没有进入仓库、日志或回执。该 profile 只用于当前设备的可验证开发候选和签名链预检。

当前设备预检保存于对应 `target/product-closure-*/current-device-preflight.json`。固定安装目录 `C:\Program Files\ForMe` 和 `C:\ProgramData\ForMe` 已存在，`forme-host` 与 `forme-web` 为 Running，`forme-brain` 与 `forme-release-updater` 为 Stopped，Product URL 返回 HTTP 200。当前 shell 不是管理员，现有服务和固定目录属于旧安装实例，安装器的首装逻辑会在 Prepare 阶段拒绝接管已有服务或非空根目录。因此本轮没有覆盖安装、停止旧服务、删除目录或迁移个人数据。当前旧实例 image 与待验收 candidate 的 source 必须分别读取并绑定。

统一工作流现在固定为以下链路。功能更新后先运行 `py -3 tools/build_resources.py check`，再运行 `py -3 packaging/package_windows.py` 生成 fast candidate。需要 release candidate 时使用仓库外的 `--release-config` 和显式版本，入口会执行 M5、signed release、离线验签和 Authenticode。最后将 candidate、fresh M5 artifact set、core receipt 和当前 source commit 一起传给 `py -3 tools/product_closure.py`。该编排器只会把当前 HEAD 的 P0 证据标为 PASS，安装后 L3 缺失时保持 P1–P3 BLOCKED，并将 P4 标为 NOT_RUN。

下一次继续产品验收在当前设备完成管理员/UAC 会话。若固定根或服务与候选冲突，先执行明确批准的旧安装恢复或替换，并保存 preflight、回退和数据留存证据；不因当前设备已有安装而自动停止服务、覆盖目录或迁移数据。正式发布证书与独立信任根、Owner 认领、真实 Provider profile 和 BrainReady 仍是后续 L3 门。现有组件测试、旧安装服务和本机开发签名不能代替这些条件。

## 2026-12-03 当前设备候选与闭合结果

当前源码提交为 `adb83a4796d51b39c62978299d126dbfea89199d`。依赖锁已将被撤回的 `pin-project-lite 0.2.17` 更新为 `0.2.19`，M5 审计、S1–S99、18-crate 图、97 EventKinds 前缀和统一发布流水线均通过。P2 legacy recovery 还补充了 evidence cache、journal checkpoint、review time 和 committed replay 的完整绑定，`forme-execution` 全库为 184 passed、1 ignored。

当前 Windows x64 本机开发候选位于 `target/product-bundles/windows-adb83a4796d5-e691f2990c46-pipeline/`。pipeline 状态为 `pass`，release digest 为 `sha256:7fc408e9aad7c19a1e54c7a16db6bf669f4309014fda2f0a7ea8fa1cc40d7d6d`，签名安装包 SHA-256 为 `sha256:76bb0f05beccc8c0e5bf75b341a52a57fd3decf060da7c0c825abe4ec62fda6a`。Authenticode 为 `Valid`，证书仍是本机开发证书，正式发布信任没有配置。

当前设备只读预检位于 `target/product-closure-final-adb83a47-release/current-device-preflight.json`。固定根和四个服务属于旧安装，Host/Web 运行中，Brain/updater 停止，Product URL 返回 200，首装前置为 `BLOCKED_EXISTING_FIXED_INSTALLATION`。本轮没有安装、停服、覆盖目录、卸载或迁移数据。浏览器只观察到登录页，没有 Owner 工作台或 BrainReady 证据。管理员/UAC 运行 managed C24 runner 的请求被取消，D/C24 仍没有当前源码的 live 配置证据。

当前产品闭合回执为 P0 `BLOCKED`、P1–P3 `BLOCKED`、P4 `NOT_RUN`。P0 的唯一阻断是 `core-brain-d-artifacts/product-golden.json` 与当前源码来源不匹配，且闭合清单引用因此失效；没有用旧 C24 或组件门提升状态。正式发布证书、当前 Owner 会话、真实 Provider profile、BrainReady 和安装后 IP01–IP24 仍待在当前设备上取得 L3 证据。

## 2026-12-03 当前源码复核（b0cb6029d213f549f2bb3ec0ca6e2000e28dc455）

本轮修复了 `forme-execution` legacy recovery 文件的质量门超限，将生产文件拆为 464 行实现和 221 行测试模块，保持 public API、事件语义和恢复绑定不变。`cargo fmt --all -- --check`、`cargo check -p forme-execution --lib`、`cargo test -p forme-execution --lib`（184 passed、1 ignored）、strict clippy、`py -3 tools/code-quality.py` 和 `bash tools/compliance-doctor.sh` 均通过。

当前源码 A、B、C 波逐名证据已重新采集并通过独立校验，D runtime-only 也通过。当前 D 产品工件由本机缺少 `FORME_MODEL_*` 配置的 live runner 重新生成，分类为 `Unavailable/Unverifiable`，不计为 C24 通过。四波 manifest 和汇总清单已按当前源码重建，`tools/core_brain_evidence.py --verify` 返回 `Unverifiable`，原因仅为 D/C24 缺少真实 Provider 证据。

当前设备仍按既有预检结果处理。旧固定根和服务没有被覆盖，服务停止、安装、卸载、迁移和 Provider 配置均未执行。正式签名信任、Owner 认领、BrainReady、真实 Provider、历史档案 reader 及 IP01–IP24 L3 证据仍是产品闭合阻断项。新的 Windows candidate、M5 current-tree receipt 和 core audit 只在生成后写入对应 `target` attempt，并以其自身 source commit 和 digest 为准。

## 2026-12-03 当前设备验收决策

本轮将 Windows 安装后验收设备固定为当前 Windows 11 x86_64 设备，设备数量为一个。后续预检、打包、首装或受管升级、SCM/浏览器回归和 L3 回执都沿同一设备绑定执行，验收流程不再要求单独的验证机名称。CI runner 只负责构建和签名工件，`FORME_WINDOWS_RELEASE_RUNNER` 不改变安装后验收绑定。

本决策只调整执行环境记录，不提升 P0–P4 或 IP01–IP24 状态。正式签名材料仍从仓库外本机 profile 或 CI secrets 读取，已有安装实例继续通过 `current-device-preflight.json` 选择首装、升级或恢复路径。具体命令和证据顺序见[当前设备产品验收规约](../runbooks/current-device-product-acceptance.md)。
