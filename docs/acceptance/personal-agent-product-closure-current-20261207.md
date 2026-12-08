# 2026-12-07 本机产品验收记录

以下结果绑定表中列出的历史源码提交。合并时仓库保留的 D 工件来自 `7dcfe049`，等级为 `Unavailable`。本页的真实模型回执对应 `c4cff85a`。

| 项目 | 实测结果 |
| --- | --- |
| M5 与 Windows 候选 | 在干净提交 4d5831bb 上通过。本机开发证书 Authenticode 为 Valid。发布摘要为 sha256:7019e6a0db1e00d44a575a1c9390eca8cbb857c598d16ac1ee80f37faa105eb4。 |
| Core | A、B、C 和 D 运行时证据已按当前源码输入重新封存。旧的 Final 在 D 证据清单校验处退出 1，本轮已完成独立 D/C24 校验，Core release audit 仍需在本轮干净树上重算。 |
| C24 | 本机现有模型配置已实际运行六类任务各 2 次。`product-golden.json` 的 `source_commit` 为 `c4cff85a1f74c199a8e118492b024f46ee7d4227`，`grade=LiveConfigured`，`score.verdict=Pass`，六类 quality/baseline/workflow 均为 2/2，`unverifiable=0`，独立 typed verifier 返回 0。产品工件 digest 为 `sha256:80b86ff3148cc1a6e203f609e877b952f77850c351acf310a99f1950878eabab`。 |
| 本机 | Host 和 Web 运行，Brain 和 updater 停止。普通权限预检发现已安装实例。 |
| 产品闭合 | P0 的 D/C24 证据已补齐，Core/M5 release audit 和最终候选仍在本轮推进。P1–P3 缺少本次安装后 L3 证据，P4 未运行。 |

构建回执位于 target/product-bundles/windows-4d5831bb6917-faa4ec2f32f5-pipeline/pipeline-receipt.json。设备预检位于 target/product-closure-current/device-4d5831bb6917-17539ae9/current-device-preflight.json。
