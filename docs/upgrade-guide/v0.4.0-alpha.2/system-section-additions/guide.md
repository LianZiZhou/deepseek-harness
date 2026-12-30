---
kind: upgrade-guide
description: "System messages can carry only the lines added to a section, so readers must combine them with the earlier text."
---

# Added lines of system prompt sections

English | [中文](guide.zh.md)

## Change

When a system prompt section only gains lines during a Session, the next `system/message` event carries those lines instead of the whole section. Its `source.sections` entry has `state: 'extended'` and an `additions` list; each addition has `line`, the number of lines of the earlier text before the insertion, and `contentIndex`, the block that holds the inserted lines. An empty list only updates `order`. A complete prompt that only grows is sent the same way: the message has `complete: true` without `reset`. Any removed, edited, or moved text still sends the whole section or the whole complete prompt.

This affects code that reads `source.sections` from Session logs or SDK events, and sections whose text must be read as a whole. An earlier release refuses to open a Session that contains such an entry and leaves the log unchanged. The [persistence record](../../../persistence-changes/2026-12-26-system-section-additions.md) describes compatibility.

## Migration

1. In code that switches on `section.state`, handle `extended`. Pass the section's earlier text and its additions, with `text` read from each `contentIndex`, to `extendSectionText` from `@deepseek-ai/dsh-llm/message`, or insert the lines yourself.
2. Do not treat every message with `complete: true` as the whole prompt; check `reset`.
3. For a section that the model must read as a whole after every change, set `replacement: ''` in `ctx.systemPrompt.section()`.
4. To confirm, append a line to a section during a Session and check that your reader reports the earlier text followed by the new line.
