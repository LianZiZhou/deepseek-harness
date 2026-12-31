---
description: "This group declares Agent capabilities through ordinary Cordis configuration and manages selection and runtime revisions. The Host shares the Agent loop; each Agent sees the tools, prompts and skills of its selected revision."
kind: "package-group"
---

# packages/preset

English | [中文](README.zh.md)

## Summary

This group declares Agent capabilities through ordinary Cordis configuration and manages selection and runtime revisions. The Host shares the Agent loop; each Agent sees the tools, prompts and skills of its selected revision. `prompt-presets` adds the user's own ordered transforms over the assembled system prompt, chosen per session and switchable at any time. `scenario-kits` bundles a preset, templates, and Skill and MCP server lists for one kind of work. `session-defaults` layers the mode, permission, model, and starting text that new Sessions begin with.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [agent-preset-registry](agent-preset-registry/README.md) | Selection, revision retention and profile editing | `ctx.agentPresets` |
| [agent-preset](agent-preset/README.md) | Declarative child plugins and metadata | — |
| [persona](persona/README.md) | Composable Agent persona | — |
| [prompt-presets](prompt-presets/README.md) | User-owned system-prompt transforms, per session | `ctx.promptPresets` |
| [scenario-kits](scenario-kits/README.md) | Agent preset, prompt templates, and Skill and MCP server lists a task starts with | `ctx.scenarioKits` |
| [session-defaults](session-defaults/README.md) | Layered mode, permission, model, reasoning effort, and starting text of new Sessions | `ctx.sessionDefaults` |

<a id="related-documentation"></a>
## Related documentation

- [Scope](../../docs/subsystems/scope.md)
- [Cordis](../../docs/cordis-primer.md)
- [Prompt presets](../../docs/subsystems/prompt-presets.md)

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
