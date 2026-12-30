---
kind: upgrade-guide
description: "Prompt presets now stack: every matching preset applies in a global order, and sessions record the stack as a new `prompt-preset/active` event."
---

# Prompt presets stack instead of choosing one

English | [中文](guide.zh.md)

## Change

Before, a session ran at most one prompt preset. When several presets' `autoSelect` patterns matched its model, the pattern with the most literal characters won, and the session log recorded the choice as `prompt-preset/selected`.

Now every enabled preset that matches applies, in ascending `order` and then by id, each over the previous one's result; a preset marked `exclusive` runs alone. Presets also accept `enabled`, `order`, `exclusive`, and `match` selectors by vendor, family, version, or model ([README](../../../../packages/preset/prompt-presets/README.md#stack-several-presets)). Sessions record their stack as `prompt-preset/active` ([record](../../../persistence-changes/2026-12-20-prompt-preset-active.md)); a build before this one cannot open a session this build wrote. `/prompt-preset <id>` and `select(agent, id)` make a session run only that preset until `/prompt-preset auto` or `resetToggles(agent)`. With two or more presets applying, generated section names become `prompt-preset:<id>:<kind>-<index>`. In the Web task switcher, choosing a preset turns it on or off for that task instead of making it the only one; **No preset** still runs none, and **Let the model decide** drops the task's own choices.

Affected: profiles whose presets have overlapping `autoSelect` patterns, rules that anchor to a generated `prompt-preset:<kind>-<index>` name of another preset, and clients that read only the `promptPreset` projection or the `prompt-preset/selected` event.

## Migration

1. In the `prompt-presets` entry of the profile patch, find presets whose `autoSelect.models` patterns overlap. To keep the old one-winner behavior, set `exclusive: true` on the preset that should win and give it the lowest `order`.
2. Replace an `insert`, `rewrite`, `remove`, or `substitute` target that names another preset's generated section with an explicit `sectionId` on that preset's `prepend` or `append` rule.
3. Clients that show the active presets read the `promptTemplates` projection or the `prompt-preset/active` Cordis event; `promptPreset` and `prompt-preset/selected` still carry the first preset.
4. Confirm with `/prompt-preset` in a session: it reports `active <ids>` in the order they apply.
