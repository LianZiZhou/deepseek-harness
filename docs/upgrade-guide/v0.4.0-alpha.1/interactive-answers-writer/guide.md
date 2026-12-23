---
kind: upgrade-guide
description: "Interactive answers no longer run a local model; the main agent chooses between writing an interface itself and having a subagent write it."
---

# Replace the local model of interactive answers

English | [中文](guide.zh.md)

## Change

The experimental **Interactive answers** plugin could start llama.cpp and have a model on your computer write interfaces. That model is removed, because one interface could take longer than its time limit.

- `generator` in the `answer-ui` row accepts `auto`, `agent`, and `subagent`. The default changes from `agent` to `auto`: the main agent writes small interfaces in its answer and can call `render_ui`, which has a subagent write the interface. The new optional `subagentReasoningEffort` sets the reasoning effort of that subagent.
- `generator: local` still loads and means `auto`. The Host logs a warning.
- `localModel`, `localServer`, `localEndpoint`, `idleMinutes`, `storageDir`, `contextTokens`, `maxOutputTokens`, `startTimeoutMs`, and `generateTimeoutMs` have no effect.
- `ctx.answerUi` no longer has `localStatus()`, `prepareLocal()`, and `stopLocal()`, and `@deepseek-ai/dsh-answer-ui/types` no longer exports the local-model types.

Interfaces in earlier Sessions still appear. A setup that used the local model to keep the description of an interface on the computer now sends it to the model provider of the subagent.

## Migration

1. Open **Plugins → Interactive answers** and choose who writes interfaces. To keep the previous default, choose **Main agent**, or set `generator: agent` in the `answer-ui` row of your profile.
2. Remove the fields listed above and `generator: local` from any profile or patch that sets them. The warning stops at the next start.
3. If you downloaded a model, delete the `answer-ui` directory in your DSH home (`~/.dsh/answer-ui` by default), or the directory you set as `storageDir`. The weights take from about 10 GB to several tens of GB. If you installed llama.cpp only for this plugin, you can uninstall it.
4. Ask for a loan calculator and check that an interface appears in or below the answer.
