---
kind: upgrade-guide
description: "cacheRetention: long now requests a 12-hour prompt cache on GPT-5.6 and later, whose cache writes cost 2.5 times the input price."
---

# Prompt-cache lifetime of `cacheRetention: long`

English | [中文](guide.zh.md)

## Change

On `openai-responses` routes, `cacheRetention: long` used to request the 30-minute cache of GPT-5.6 and later models, the same as `short`. It now requests 12 hours, the longest lifetime those models accept. OpenAI charges 2.5 times the input price for writing a 12-hour cache and 1.25 times for writing a 30-minute one.

Only profiles that set `cacheRetention: long` under a provider of `@deepseek-ai/dsh-llm-pi-ai` are affected. Claude models keep the 1-hour cache, and earlier OpenAI models keep the 24-hour one. Profiles without `cacheRetention` keep the provider's default.

`cacheRetention` also accepts a duration such as `45m`; `none`, `short`, and `long` stay valid.

## Migration

1. Search `cordis.patch.yml` and other profile patches for `cacheRetention: long` under a provider that serves GPT-5.6 or later through `openai-responses`.
2. To keep the 30-minute cache, change the value to `short`. To get the longer one, leave it.
3. Open **Providers** in the sidebar and select the provider. **Prompt cache** lists the lifetime and the write price of each group of models under the saved setting.
