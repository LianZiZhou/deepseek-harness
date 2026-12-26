---
kind: upgrade-guide
description: "@deepseek-ai/dsh-compaction-basic caps its default pressure threshold at 256,000 tokens and replaces the fixed 65,536-token reserve. Configure thresholdRatio and headroomTokens to keep the old threshold."
---

# `@deepseek-ai/dsh-compaction-basic` compacts at a different size by default

English | [中文](guide.zh.md)

## Change

With `W` the context window and `O` the output cap of a request, automatic compaction started by default at `min(0.8 × W, W − O − 65536)` tokens. It now starts at `min(0.8 × W, 0.9 × (W − O), L, 256000)`, where `L` is the largest request beside which a reply and a complete summary request still fit. A model where the last three come to less than 40,000 tokens has no default threshold.

| `W` | `O` | Old threshold | New threshold |
|---|---|---|---|
| 1,000,000 | 32,000 | 800,000 | 256,000 |
| 200,000 | 32,000 | 102,464 | 151,200 |
| 128,000 | 8,000 | 54,464 | 90,154 |
| 80,000 | 8,000 | 6,464 | 48,154 |
| 64,000 | 8,000 | never | never |

This affects compositions with a `@deepseek-ai/dsh-compaction-basic` row, or a `modelPolicies` entry of it, that sets neither `thresholdRatio` nor `headroomTokens`. The two keys work as before where they are set, except that `thresholdRatio` without `headroomTokens` keeps the new room free instead of 65,536 tokens. The new `thresholdCapTokens` key replaces the limit of 256,000; the limit does not apply where `thresholdRatio` or `headroomTokens` is set.

The [pressure-trigger guide](../compaction-pressure-trigger/guide.md) describes a different formula of the official distribution, with the defaults `0.9` and `32768`. This distribution keeps the thresholds above, so that guide does not apply to it.

`precomputeThresholdRatio` was a fraction of `W − O`. A background summary now starts at `min(1, precomputeThresholdRatio / 0.8)` of the threshold, for example at 224,000 tokens with the default `0.7` and a threshold of 256,000.

The interface `CompactionControl` of `@deepseek-ai/dsh-compaction` has a new method `balance()`, and the package no longer exports `DEFAULT_HEADROOM_TOKENS`. Clients of `@deepseek-ai/dsh-compaction-insights` must handle an absent `InsightSizes.roomyTokens` when no value qualifies, and the `vendor` and `estimate` variants of `SizeAdvice`. Do not apply a `vendor` item whose `figures.tool` is `window`.

## Migration

1. To keep the old threshold, set both keys in the row, and repeat them in every `modelPolicies` entry that sets one of them:

   ```yaml
   - name: '@deepseek-ai/dsh-compaction-basic'
     config:
       thresholdRatio: 0.8
       headroomTokens: 65536
   ```

   To change only the limit, set `thresholdCapTokens`. A person can also choose a size for one model under **Settings → Context compaction**.

2. To keep the old background start, set `precomputeThresholdRatio` to `oldRatio × 0.8 × (W − O) / T`, where `T` is the new threshold. The result must be strictly between 0 and 1. A start after `T` cannot be preserved; keep the old threshold or choose an earlier start.

3. Implement `balance()` in a service of your own that is registered as `compactionControl`. Return `{ keepRecent: 'standard', keepUserMessages: 'standard', background: true, trimToolResults: true }` to change nothing.

4. Under **Settings → Models**, select a provider and check **Automatic compaction**. The displayed threshold includes the deployed policy and your overrides. Output reservations for one request and the part of the prompt that cannot be compacted can change the actual trigger.
