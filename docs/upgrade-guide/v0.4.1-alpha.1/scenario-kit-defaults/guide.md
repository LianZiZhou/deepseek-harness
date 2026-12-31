---
kind: upgrade-guide
description: "A project's private default scenario kit moves from the `scenario-kits` row to the `session-defaults` row, and a kit's prompt templates are no longer recorded as hand-made toggles."
---

# Default scenario kits become session defaults

English | [中文](guide.zh.md)

## Change

**Where a project's private default kit is stored.** Before, it was `projectDefaults.<workspaceId>` in the `scenario-kits` row of the profile patch. Now it is `workspaces.<workspaceId>.kit` in the `session-defaults` row, beside default kits for a model, a provider, a workspace group, and all Sessions. Existing `projectDefaults` still apply. The first save of a session default or a project default kit moves them. `projectDefaults` stays in use where `session-defaults` is not mounted. The shared file `.dsh/scenario-kit.json` keeps its place and format.

**How a kit's prompt templates reach a Session.** Before, applying a kit turned its templates on as if the user had, so they appeared in `manual.on` of the `promptTemplates` projection and of `prompt-preset/active` events. Now they join the `active` list only. Turning one off by hand still works. A Session recorded before the upgrade keeps its toggles until its next kit change.

**Which Sessions count as having chosen a kit.** Before, `chosen` in the `scenarioKit` projection became true for a default kit as well. Now it is true only after a choice in the Session, and a `scenario-kit/applied` event carries `origin` (`user` or `default`; [record](../../../persistence-changes/2026-12-31-scenario-kit-defaults.md)).

Affected: people who edit `projectDefaults` by hand, clients and plugins that read `manual.on` or `chosen`, and builds before this one that open the same profile, because they do not find the moved defaults.

## Migration

1. To move a hand-written default kit, put it into the `session-defaults` row of the profile patch and delete it from `scenario-kits`:

   ```yaml
   - id: session-defaults
     config:
       workspaces:
         <workspaceId>: { kit: office }
   ```

2. In a plugin or client, read the presets a Session runs from `active`, not from `manual.on`. Read a Session's kit from `kit`, whatever the value of `chosen`.
3. A plugin that turned templates on with `promptPresets.toggle` to make them defaults can register a source instead: [`registerDefaultsSource`](../../../../packages/preset/prompt-presets/README.md#add-presets-from-another-plugin).
4. To go back to an earlier build, first copy `workspaces.<workspaceId>.kit` back to `projectDefaults.<workspaceId>` of the `scenario-kits` row.
5. To check, create a Session in the project: the kit picker shows the default kit.
