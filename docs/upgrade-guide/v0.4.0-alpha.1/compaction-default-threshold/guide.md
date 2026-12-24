---
kind: upgrade-guide
description: "@deepseek-ai/dsh-compaction-basic starts automatic compaction at 256,000 tokens at the latest and no longer keeps 65,536 tokens free by default; a deployment that relied on the old threshold sets thresholdRatio and headroomTokens."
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

`precomputeThresholdRatio` was a fraction of `W − O`. A background summary now starts at `precomputeThresholdRatio / 0.8` of the threshold, for example at 224,000 tokens with the default `0.7` and a threshold of 256,000.

The interface `CompactionControl` of `@deepseek-ai/dsh-compaction` has a new method `balance()`, and the package no longer exports `DEFAULT_HEADROOM_TOKENS`.

## Migration

1. To keep the old threshold, set both keys in the row, and repeat them in every `modelPolicies` entry that sets one of them:

   ```yaml
   - name: '@deepseek-ai/dsh-compaction-basic'
     config:
       thresholdRatio: 0.8
       headroomTokens: 65536
   ```

   To change only the limit, set `thresholdCapTokens`. A person can also choose a size for one model under **Settings → Context compaction**.

2. If the row sets `precomputeThresholdRatio`, multiply the old value by `0.8 × (W − O) / threshold` to start background summaries at the same size as before.

3. Implement `balance()` in a service of your own that is registered as `compactionControl`. Return `{ keepRecent: 'standard', keepUserMessages: 'standard', background: true, trimToolResults: true }` to change nothing.

4. To check the result, open **Settings → Models**, choose the provider, and read the size at which each model compacts under **Automatic compaction**.
