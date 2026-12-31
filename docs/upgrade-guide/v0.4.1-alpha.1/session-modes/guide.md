---
kind: upgrade-guide
description: "Web, Desktop, sdk-preset and headless default to programmatic tool calls. All five session modes remain available."
---

# Choose a session mode

English | [中文](guide.zh.md)

## Change

Web and Desktop start in Agent Mode (`ptc`) and offer Chat (`chat`), Standard (`standard`), Minimal (`minimal`) and Creator (`cordis`) in the same picker. Chat can be turned off in Settings. **Show coding view** remains independent. Saved defaults, existing sessions and scheduled tasks keep their mode.

Builds published from this fork before the modes were restored hid Minimal, required a switch for Standard (then named Legacy) and ran `cordis` as `standard`. With this version, sessions and schedules that recorded `cordis` run in Creator mode again.

## Migration

1. To hide Chat, open **Settings → Session modes → Advanced settings** beside **Built-in** and turn off **Enable Chat mode**. If Chat is the default, choose another default first.
2. New plugin tasks use `ptc`. For the Creator persona, choose Creator mode when starting a task.
3. If you inserted your own declaration with `id: cordis`, override the shipped `preset-cordis` row instead. Preset ids are unique, so a second declaration fails to load with `Duplicate agent preset: cordis`. Verify tool restrictions before resuming sessions or schedules. This example allows only `read` and hides the preset from the picker.

   ```yaml
   - id: preset-cordis
     config:
       id: cordis
       availability: hidden
       plugins:
         - name: '@deepseek-ai/dsh-tool-registry-native'
           config: { allow: [read] }
         - name: '@deepseek-ai/dsh-tool-fs'
   ```

4. In `BuiltInPresetCopyKey`, replace `presetPtc*` with `presetAgentName` and `presetAgentDescription`.
5. Overrides replace the entire `config`. Reapply changes to declarations from `dsh --profile web --dump-default-config`. Keep the new `order` values and Agent Mode’s `tool-registry-ptc`, `tool-cordis` and conditional `tool-plugin-market`. To hide a mode from the picker, set `availability: hidden` on its row.
6. `sdk-preset` defaults to `ptc`. For direct calls, set `default: standard` in its `agent-preset-registry` config. Use `default: minimal` for Minimal or `default: cordis` for Creator. `sdk` and `sdk-minimal` are unchanged.
7. Headless defaults to `run_code` for new and resumed tasks. JSON reports the outer call and result. For individual tool results, apply [`--patch apps/cli/config/examples/native.patch.yml`](../../../../apps/cli/config/examples/native.patch.yml) every time or persist both rows. [Auto mode](../auto-review-response-review/guide.md) reviews the entire program before execution. Check `tool_result.error.code` even on exit 0.
8. Check overrides with `dsh --profile web --dump-config`. Verify the mode in a new session. In the first SDK model request, check for `run_code` in Agent Mode or individual tools in Standard mode.
