---
description: "根据用户自己的请求计算评分和压缩大小，面向想调整上下文压缩的用户，以及展示或扩展这些数据的维护者。"
kind: "package-reference"
---

# @deepseek-ai/dsh-compaction-insights

[English](README.md) | 中文

## 概述

`dsh-compaction-insights` 衡量用户自己的对话用上下文窗口用得好不好。它在一个 Session 投影里记录每次请求的 token 数，并在后台为每个模型计算三样东西：满分 100 的评分、同样的请求换成其他压缩大小时的费用，以及以往压缩的结果。上下文压缩的设置页展示这些数据，并提供一个按钮来采用更划算的大小。设置页预览所用的估算和公开的模型价格也归本包所有。本包不保存对话文字，也不发送任何内容。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

发布的 `dsh` 基础组合以 `compaction-insights` 挂载这一行。数据显示在**设置 → 上下文压缩 → 你的用量**，由 [`dsh-client-ui-compaction`](../../client/ui-compaction/README.zh.md) 提供。从 profile 中移除这一行即可停止计算，这一部分也随之消失。

### 配置

```yaml
- id: compaction-insights
  name: '@deepseek-ai/dsh-compaction-insights'
  config:
    historyDays: 30
    refreshMinutes: 60
    minRequests: 50
    backfillSessions: 20
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `historyDays` | `30` | 最新一次请求在这么多天以内的 Session 计入 |
| `refreshMinutes` | `60` | 后台两次计算之间的分钟数，最多一天 |
| `minRequests` | `50` | 同一供应商下同一模型的请求达到这个数后才给出评分和大小；不足时页面只显示计数 |
| `backfillSessions` | `20` | 每次计算最多读取多少个早于本插件的 Session 日志；`0` 表示不读 |

<a id="read-the-score"></a>
### 看懂评分

评分把适用的各项相加，再换算成满分 100。每一项从满分均匀降到零分。

| 项 | 分值 | 衡量什么 | 满分 | 零分 |
|---|---|---|---|---|
| `cache` | 35 | 供应商从提示词缓存读取的输入占比。供应商不报告时不计 | 90% | 0% |
| `start` | 25 | 第一次请求大小的中位数，占窗口的比例。所有 Session 都延续自其他 Session 时不计 | 5% | 30% |
| `pace` | 20 | 每次请求让上下文增加的 token 数，占窗口的比例 | 1% | 6% |
| `size` | 20 | 当前大小的费用，与值得更换的最便宜大小相比 | 相同 | 多一半 |

### 看懂各个大小

估算按供应商和模型重放首次请求、请求增长和重读量。供应商报告了缓存命中时，每段历史按可复用输入的实测命中率校正重读价格；缺报不算命中，也不算未命中。比较包含当前阈值、可选上限，以及不超过上限的部署默认值和 256K、400K、800K。

每段模拟对话中，相邻两次写摘要必须至少间隔 20 次请求。只修剪工具结果不算写摘要。允许推荐高于默认值的阈值，但超过模拟未压缩峰值后只考虑第一档。取合格档中费用与最低值相差不超过 5% 的最大档，且预计比当前节省超过 5% 才推荐。没有合格档时，不给出下限和推荐值。

### 保存什么，存在哪里

每个 Session 保留最近使用的 8 组供应商和模型。投影按组记录最后一次请求时间、最多 128 项增长，以及压缩次数、前后大小和耗时。时间筛选依据每组的最后一次请求，纳入符合条件的组的全部保留计数。投影缓存保存在 DSH home，计算结果只留在内存中。投影不保存对话文字、工具结果、标题或路径，只有请求这些数据的已连接客户端会收到结果。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

`ctx.compactionInsights` 提供两个 Remote 方法。`read()` 返回最新结果；第一次则用不读日志就能得到的状态算出结果。`refresh()` 先读取最多 `backfillSessions` 个没有已存状态的日志，从最新的 Session 开始，每次一个，然后重新计算全部数据；计算期间的调用共用同一个结果。定时器调用 `refresh()`。无法读取的日志在下次启动前不再计入。子代理和侧边对话的 Session 不计入，Session 从其他 Session 继承的历史也不计入。

每算完一个大小、每读完一个日志，计算都会让出事件循环。挂载了 `ctx.compactionControl` 时，当前大小取自它，并按压缩自身采用的顺序确定。

增长记录达到上限时，投影将相邻项两两合并。跨模型、请求变小或刚压缩时，计入请求次数，不计增长。压缩后前五次请求的增长单独统计，用于估算重读量。即使换了模型写摘要，压缩仍归前一次主请求所用的模型。

`estimateRun` 与默认引擎使用相同的保留预算。设置页预览用合成任务，用量页则重放观测到的增长。[`model-advice.ts`](src/model-advice.ts) 按具体版本匹配，复核链接时一并更新 `ADVICE_CHECKED`。缓存价格来源还包括 [DeepSeek](https://api-docs.deepseek.com/quick_start/pricing)、[Kimi](https://platform.kimi.ai/docs/guide/context-caching)、[BigModel](https://docs.bigmodel.cn/cn/guide/start/pricing)、[Z.ai](https://docs.z.ai/guides/overview/pricing)。

工具默认值是对照，不是通用最优值。设窗口为 `W`，Gemini CLI 取 50%，Codex 上限为 90%；Kimi Code 和 Qwen Code 通常取 85% 与窗口扣除预留量后的较小值，预留量分别为 50,000 和 33,000 tokens。Claude Code 自动模式与须主动开启的 Messages API 压缩各有触发点。供应商的窗口示例只供查看，DSH 按示例窗口与实际窗口中较小者的 80% 估算触发点。若触发点超出本地可选上限，DSH 改按上限的 90% 推算。

上下文评分以及用其他大小重算自己请求的想法来自 [magpie](https://github.com/yetone/magpie)（MIT）；本实现没有使用它的代码。

### 源文件地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：`Config`、服务、Remote 方法、定时器和旧日志 |
| [`src/history.ts`](src/history.ts) | token 数的 Session 投影 |
| [`src/insights.ts`](src/insights.ts) | 一个模型的评分、比较的大小和更划算的大小 |
| [`src/estimate.ts`](src/estimate.ts) | 可在客户端使用：按一种压缩方案计算一个任务 |
| [`src/model-advice.ts`](src/model-advice.ts) | 可在客户端使用：各模型公开价格和实测正确率的表 |
| [`src/types.ts`](src/types.ts) | 与客户端共用的类型 |
| — | 不发布运行时不变量伴随包；数据由 Session 状态重新算出，没有自己的生命周期。 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [压缩偏好](../compaction-control/README.zh.md) — 当前大小存放的位置。
- [压缩后端](../compaction-basic/README.zh.md) — 估算所依据的行为：压缩何时开始，保留什么。
- [设置页](../../client/ui-compaction/README.zh.md) — 数据如何展示。
- [Session 投影子系统](../../../docs/subsystems/session-projection.zh.md) — token 数如何存储和再次读取。

-----

<a id="model-experience"></a>
## 模型体验

无，因为本包只读取已完成请求的 token 数，不注册任何面向模型的内容；只有用户在设置中采用一个大小时，大小才会改变。

#### KV Cache 影响

无；本包从不组装或发送供应商请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **费用是相对估算** — 只计输入和摘要，不含回答输出或订阅折扣。分档计费看单次请求，不看压缩阈值；即使留出余量，一次增长也可能跨档。
- **假设请求的走势不变** — 换一个大小后，模型可能采取不同的步骤，根据过去的请求无法算出这一点。
- **不含循环以外的供应商请求** — 标题、翻译等辅助请求不属于 Session 的请求。
- **崩溃后 token 数可能滞后** — 已存状态在每个回合结束时更新；回合中途崩溃后，下次恢复会补上日志的其余部分。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文 — 点击展开</summary>

无。

</details>
