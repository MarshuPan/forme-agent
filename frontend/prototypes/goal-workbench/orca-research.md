# Orca 交互研究与 forme 落地记录

2026 年 12 月 8 日核对了 [Orca 仓库](https://github.com/stablyai/orca/tree/8c7cb88abca80878de2421e99681869217b5f331) 的公开说明、界面和实现。下列来源均指向当时核对的内容，网页示例图可能随产品更新。

## 最值得借鉴的三点

1. **任务有去处。** 进入 Bot 后能看到待人决定的事项、执行进展、阻塞和交付记录。需要决定时，背景、选项和推荐理由放在一起。用户回答后还能回到原活动。参见 [界面示例](https://orca.dev/docs/bots/needs-you.webp)、[活动区实现](https://github.com/stablyai/orca/blob/8c7cb88abca80878de2421e99681869217b5f331/src/renderer/src/components/bots/BotActivityPanel.tsx) 和 [使用场景](https://github.com/stablyai/orca/blob/8c7cb88abca80878de2421e99681869217b5f331/docs/site/content/docs/bots/use-cases.mdx)。
2. **角色有边界。** Bot 绑定执行器和本机或远端主机，以文件展示角色说明与记忆。代码任务可以进入独立工作树，用户能回到那个现场检查成果。外部连接还需要明确使用谁的身份、能够访问什么。参见 [创建流程](https://github.com/stablyai/orca/blob/8c7cb88abca80878de2421e99681869217b5f331/docs/site/content/docs/bots/index.mdx)、[访问边界](https://github.com/stablyai/orca/blob/8c7cb88abca80878de2421e99681869217b5f331/docs/site/content/docs/bots/security.mdx) 和 [外部连接](https://github.com/stablyai/orca/blob/8c7cb88abca80878de2421e99681869217b5f331/docs/site/content/docs/bots/connectors.mdx)。
3. **主动工作能追溯。** 定时安排和外部事件都应能查到触发条件、目标、最近一次执行和结果。在 forme 里，这些状态应该取自主脑已有的意图、受管计划和运行记录。

## 在 forme 中如何使用

以自媒体工作室为例，用户只需说清每周要产出什么。主脑可以建议选题、撰稿、核验等角色，并写明何时需要本人确认。用户审阅分工后，可以独立交给其中一个角色，也可以选择某个专栏项目再交办。纯项目的小游戏产研工作区同样可以复用一套流程。

| 场景 | 这次已接入的工作台 | 仍待验证或开发 |
| --- | --- | --- |
| 创建目标 | 选择已登记范围，编辑目标、流程、角色和项目，按版本保存 | 真实模型生成方案的质量与成功率 |
| 交办 | 在主脑中审阅任务，设置动作上限、能力子集及允许的执行端 | 外部 Agent 接管、跨机器和原生桌面授权验收 |
| 追踪 | 角色活动时间线按交办归属核对报告、审批、结果和待核实事项，项目排队可查看监管与证据 | 长期真实负载下的等待与恢复 |
| 主动安排 | 单次和有限重复、逐次报告、摘录送审、资料和记忆维护 | 连续多周运行及第三方连接器实测 |

同一运行范围可以有多个目标工作区。它们共用主脑，目标分组本身没有隔离记忆和授予权限的效力。角色职责只在本次可见的交办正文中生效。参见 [工作台规范](../../../docs/prd/26-web-workbench.md)、[产品架构](../../../docs/architecture/10-installed-product-and-web-workbench-architecture.md) 与 [编排规划](../../../docs/planning/15-multi-agent-orchestration.md)。

## 预览与实际运行

本目录原有的设计原型保留了角色活动、自动化、连接器、对话、文件和设置等探索页面，使用静态示例数据。未使用第三方项目的实现、界面资源或测试样例。

另一个入口是正式工作台的[本机演示](http://127.0.0.1:4208/)，详见[启动说明](README.md)。演示只使用内存数据，重启后恢复示例。请使用虚构内容。正式运行通过网关认证，目标设置与交办关联在本机持久化。
