# Missher DSH Context Manager

**已支持 DSH [0.3.0-rc.4](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.4)（预发布版），同时保留 0.3.0-rc.3 和 rc.2 兼容性。**

1.0.19 改进了历史会话费用估算。空会话显示 ¥0.00，分支只统计创建后的请求。打开上下文时会复用已解析的记录，减少长会话的重复计算。

如果最新任务、系统指令或附件太长，且没有可安全压缩的历史，插件会保留任务原文并停止本次请求。可缩短输入、减少附件，或换用上下文窗口更大的模型。

![Context Manager · 上下文管理（品牌插画）](docs/images/cover-v2.png)

**高质量压缩，让长会话继续任务。**

中文 · [English](./README.en.md) · [下载 / Release](https://github.com/Missher12/Missher-DSH-Context-Manager/releases/tag/v1.0.19) · [反馈](https://github.com/Missher12/Missher-DSH-Context-Manager/issues)

![上下文总览：容量、变化趋势、压缩结果与摘要](./docs/images/context-compaction-overview.png)

<sub>本机实拍，使用虚构验收材料。容量、趋势、压缩结果与摘要一页可见；压缩比例随内容而变。</sub>

| 请求前检查 | 任务后空闲整理 | 随时回看 |
| :---: | :---: | :---: |
| 默认 **80%** | 默认 **15 分钟** | **摘要 + 来源原文** |

任务正常完成后开始计时。空闲检查与请求前检查共用当前会话、当前模型的额度。自动模式会考虑近期增长、预计腾出的空间和可核对的缓存费用。空间足够时可跳过，或等到已确认更便宜的低谷期再检查。新消息会取消等待。

生成摘要时可以合并重复日志，或引用同一段里完全相同的工具输出。会话原文和报错保留。手动压缩和请求前的容量保护无需等待低谷。

## 会话费用

官方 DeepSeek 线路在输入框旁显示当前时段和会话估价。星号表示只有部分用量能计价。点金额可查看明细和单价。

分支只算创建后的请求。旧记录按当时的模型与渠道补算，压缩账本与同次回执只计一次。无法核实的用量保留星号。

仅有初始化设置的会话显示 ¥0.00。若腾讯云明确拒绝唯一一次请求的工具参数，且没有输出或用量回执，费用显示约 ¥0.00 并保留星号。超时、断网等情况仍按未知用量处理。实际扣费以服务商账单为准。

`tencent-tokenhub` 的 Flash 1214、Flash 1017、MiniMax M4、GLM-5.4 和 Kimi K3.1 Pro 从北京时间 2026 年 12 月 17 日起按[腾讯云广州在线推理刊例价](https://cloud.tencent.com/document/product/1823/130055)估算。该参考表于 12 月 18 日核对，独立于 DeepSeek 每日同步。请确认渠道对应广州按量付费，套餐、优惠和无法确认时长的缓存写入未计。

插件按北京时间每天从 [DeepSeek 官网](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) 一起核对高峰时段和 Flash、Pro 单价。DSH 关闭时不联网，打开后补查。核对失败沿用上次规则，一小时后重试。新规则从核对成功时开始用于估算，历史费用保留原来的时段和单价。实际费用以官方账单为准。

2026 和 2027 年的放假安排已内置。缺少当年日历时，插件从[中国政府网](https://www.gov.cn/zhengce/zuixin/)查找国务院办公厅通知。每年 10 月起也会补查下一年，已核实的年份无需再查。未能核实的年份显示「时段待核对」。只请求公开资料，不发送密钥、会话内容或用量。

## 压缩后保留什么

```mermaid
flowchart LR
    A["较早历史"] --> B["任务摘要<br/>目标 · 约束 · 已完成 · 待办<br/>证据 · 下一步 · 未核实"]
    B --> C["摘要 + 近期原文<br/>继续任务"]
    A -.-> D["原文保留<br/>按需追溯"]
    classDef summary fill:#eef2ff,stroke:#4D6BFE,color:#1e3a5f
    classDef retained fill:#ecfdf5,stroke:#52a36a,color:#14532d
    class B summary
    class C,D retained
```

<details>
<summary><strong>展开看：摘要与原文界面</strong></summary>

![结构化摘要与来源原文](./docs/images/context-summary-details.png)

</details>

已有摘要且空间足够时，优先只整理新增内容。连续保留最多三段后再合并。遇到明确更正、空间不足或需要核对上次压缩记录时，可能提前合并。

对能识别的简短限制、决定和待办，插件会核对用户原文。模型漏写且预算允许时，在「证据与引用」补入最多八条带消息序号的原话。后续更正优先。复杂改口仍需回看原文。

查看和本地核对不调用模型。生成摘要会产生模型用量。摘要校验失败时保留原文。

## 三步开始

1. 下载 [1.0.19 安装包](https://github.com/Missher12/Missher-DSH-Context-Manager/releases/download/v1.0.19/missher-dsh-context-manager-1.0.19.tgz)。
2. 等任务结束后，在 **DSH 插件管理** 中安装并启用。正常退出并重新打开 DSH，让压缩模块加载新版本。
3. 在 **设置 → 上下文管理** 调整策略，在会话的 **上下文** 页查看结果。

<details>
<summary>从源码构建</summary>

使用标准 Node.js 24 和 `package.json` 指定的 pnpm。

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run build
pnpm test
pnpm pack
```

</details>

[MIT](./LICENSE) · [第三方声明](./THIRD_PARTY_NOTICES.md)

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
