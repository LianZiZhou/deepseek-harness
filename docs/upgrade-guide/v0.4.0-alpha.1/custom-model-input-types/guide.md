---
kind: upgrade-guide
description: "Custom pi-ai models without a declared input inherit image input from the built-in model with the same name."
---

# Input types of custom pi-ai models

English | [中文](guide.zh.md)

## Change

A model that its `llm-pi-ai` route's own catalog does not describe, such as every model of a custom endpoint, now accepts the input types of the built-in model with the same name in addition to the route's `defaultInput`. Before, it accepted only `defaultInput`, which is text unless configured. Name matching follows the rule that reasoning levels already use: `claude-opus-4.8` and `anthropic/claude-opus-4.8` both find `claude-opus-4-8`.

This affects models whose entry has no `input` or an empty one. DSH now sends images to such a model instead of withholding them. An endpoint that serves the model without image support refuses those requests.

## Migration

1. If your endpoint does not accept images for such a model, open **Providers**, open the provider, expand the model's **Model options**, clear **Image**, and save. In `cordis.patch.yml`, set `input: [text]` on the model's entry under `providers.<provider>.models`.
2. Leave entries with a nonempty `input` unchanged; they keep their meaning.
3. To confirm, expand the model on the provider's page: the checked input types are the ones DSH uses.
