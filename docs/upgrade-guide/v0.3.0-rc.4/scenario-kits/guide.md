---
kind: upgrade-guide
description: "Scenario kits bundle an Agent preset, prompt templates, and Skill and MCP server lists; the Web profile mounts them, and Sessions that apply one record a new `scenario-kit/applied` event."
---

# Scenario kits start tasks with a preset, templates, and capability lists

English | [中文](guide.zh.md)

## Change

Before, a new task's Agent preset, prompt templates, Skills, and MCP servers were chosen one by one.

Now the Web profile mounts [`@deepseek-ai/dsh-scenario-kits`](../../../../packages/preset/scenario-kits/README.md) as the `scenario-kits` row with one shipped kit, Office. The new-task screen offers a kit picker, and the Library has a Scenario kits page. A kit can extend a parent kit, and each Skill or MCP server list is either `only` or `add`. A project can set a default kit in this profile or in `<projectRoot>/.dsh/scenario-kit.json`. A Session that applies a kit records `scenario-kit/applied` ([record](../../../persistence-changes/2026-12-20-scenario-kit-applied.md)); a build before this one cannot open such a Session. The capability library gains `registerSessionLayer` and `refreshSession`, a layer above the project overrides.

Affected: Web profiles, sessions that apply a kit, and plugins that compute a Session's Skill or MCP server set without the capability library.

## Migration

1. Nothing is required: no kit applies until a user picks one or sets a project default.
2. To stop offering kits, disable the row in the profile patch: `- id: scenario-kits` with `disabled: true`.
3. To share a project default with a team, commit `.dsh/scenario-kit.json` after choosing **Share as project default in .dsh** on the kit picker.
