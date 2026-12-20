# Missher DSH Context Manager

**Supports DSH prerelease [0.3.0-rc.4](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.4), and retains support for 0.3.0-rc.3 and rc.2.**

Version 1.0.19 improves historical fee estimates. Empty sessions show ¥0.00, and branches count only their own requests. The context view reuses parsed history to reduce repeated work in long sessions.

If the latest task, system instructions or attachments are too large and no history can be safely compacted, the plugin keeps the original task and stops the request. Shorten the input, reduce attachments or choose a model with a larger context window.

![Context Manager · 上下文管理（品牌插画）](docs/images/cover-v2.png)

**Quality compaction that keeps long conversations moving.**

[中文](./README.md) · English · [Download / Releases](https://github.com/Missher12/Missher-DSH-Context-Manager/releases/tag/v1.0.19) · [Feedback](https://github.com/Missher12/Missher-DSH-Context-Manager/issues)

![Context overview: capacity, trends, compaction results and summary](./docs/images/context-compaction-overview.png)

<sub>Local app screenshot with fictional acceptance material, shown in Chinese. Capacity, trends, compaction results and summary in one view. Reduction varies with content.</sub>

| Pre-request check | Idle after completion | Inspect anytime |
| :---: | :---: | :---: |
| **80%** by default | **15 minutes** by default | **Summary + original sources** |

After a normal task finishes, idle checks use the same session and model budget as pre-request checks. Automatic mode considers recent growth, expected space savings and available cache receipts. With room to spare, it can skip a summary or wait for a verified lower rate. New input cancels the wait.

Summary requests can combine repeated log lines or refer to identical tool output within the same span. Originals and errors stay intact. Manual compaction and pre-request safeguards run without waiting for off-peak pricing.

## Session cost

Official DeepSeek routes show the current period and an estimated session cost. An asterisk marks a partial estimate. Select the amount for details and rates.

Branch fees exclude inherited calls. The estimate uses the recorded model and route. Matching summary receipts and ledger entries count once.

Sessions with only setup events show ¥0.00. When Tencent Cloud rejects the only request for an invalid tool schema and reports no output or usage, the estimate shows approximately ¥0.00 with an asterisk. Timeouts and network failures still have unknown usage. Check the provider bill for actual charges.

For `tencent-tokenhub`, the estimate uses [Tencent Cloud Guangzhou online list rates](https://cloud.tencent.com/document/product/1823/130055) for Flash 1214, Flash 1017, MiniMax M4, GLM-5.4 and Kimi K3.1 Pro from December 17, 2026 Beijing time. The December 18 reference is separate from daily DeepSeek updates. Check the route against your region and plan. Discounts, subscriptions and cache writes of unknown duration are excluded.

While DSH runs, the plugin checks [DeepSeek’s public pricing page](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) once per Beijing day for peak hours and Flash and Pro rates. It catches up at launch. If verification fails, it keeps the previous rules and retries in an hour. Changes apply to estimates from verification onward. The provider’s bill is authoritative.

The plugin includes the 2026 and 2027 holiday calendars. It looks up missing years in [State Council notices](https://www.gov.cn/zhengce/zuixin/), checking for the next year from October onward. Unverified years remain unpriced. Neither request sends credentials, session contents or usage.

## What survives compaction

```mermaid
flowchart LR
    A["Earlier history"] --> B["Task summary<br/>Goal · Constraints · Completed · Pending<br/>Evidence · Next steps · Uncertainties"]
    B --> C["Summary + recent messages<br/>Continue the task"]
    A -.-> D["Originals retained<br/>Trace back when needed"]
    classDef summary fill:#eef2ff,stroke:#4D6BFE,color:#1e3a5f
    classDef retained fill:#ecfdf5,stroke:#52a36a,color:#14532d
    class B summary
    class C,D retained
```

<details>
<summary><strong>See the summary and original-source view</strong></summary>

![Structured summary and original sources](./docs/images/context-summary-details.png)

</details>

When space permits, new work is summarized separately. Up to three consecutive checkpoints can stay in place before consolidation. A correction, limited space or a required check of the preceding operation may bring consolidation forward.

The plugin checks short, recognizable restrictions, decisions and pending tasks against original user messages. If the model omits one and space permits, it can add up to eight quotes with message sequence numbers under Evidence. Later corrections take precedence. Check the source for complex changes.

Viewing and local checks make no model calls. Generating a summary incurs model usage. Failed validation leaves the original history intact.

## Start in three steps

1. Download the [1.0.19 installation package](https://github.com/Missher12/Missher-DSH-Context-Manager/releases/download/v1.0.19/missher-dsh-context-manager-1.0.19.tgz).
2. Once current tasks finish, install and enable it in the **DSH plugin manager**. Quit DSH normally and reopen it to load the new compaction module.
3. Adjust the policy in **Settings → Context Manager** and inspect results in the session's **Context** view.

<details>
<summary>Build from source</summary>

Use standard Node.js 24 and the pnpm version specified in `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run build
pnpm test
pnpm pack
```

</details>

[MIT](./LICENSE) · [Third-party notices](./THIRD_PARTY_NOTICES.md)

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
