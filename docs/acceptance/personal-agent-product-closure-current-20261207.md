# 2026-12-07 本机产品验收记录

| 项目 | 实测结果 |
| --- | --- |
| M5 与 Windows 候选 | 在干净提交 4d5831bb 上通过。本机开发证书 Authenticode 为 Valid。发布摘要为 sha256:7019e6a0db1e00d44a575a1c9390eca8cbb857c598d16ac1ee80f37faa105eb4。 |
| Core | A、B、C 和 D 运行时重新执行通过。第一次 Final 在 D 的证据清单校验处退出 1。 |
| C24 | 12b345d0 的六类模型记录属于历史执行。bc50bf6e 曾错误地更改该记录的来源并据此报告通过，现已撤回结论并恢复原始字节。当前提交需要取得实际模型执行的独立结果。 |
| 本机 | Host 和 Web 运行，Brain 和 updater 停止。普通权限预检发现已安装实例。 |
| 产品闭合 | P0 尚缺当前 Core 审计。P1–P3 缺少本次安装后 L3 证据，P4 未运行。 |

构建回执位于 target/product-bundles/windows-4d5831bb6917-faa4ec2f32f5-pipeline/pipeline-receipt.json。设备预检位于 target/product-closure-current/device-4d5831bb6917-17539ae9/current-device-preflight.json。