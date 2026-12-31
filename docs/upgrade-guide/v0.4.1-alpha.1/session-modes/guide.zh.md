---
kind: upgrade-guide
description: "Web、桌面端、sdk-preset 和 headless 默认通过程序调用工具，五种会话模式均可使用。"
---

# 选择会话模式

[English](guide.md) | 中文

## 变更

Web 和桌面端默认使用智能体模式（`ptc`），同一选择器中还提供聊天模式（`chat`）、标准模式（`standard`）、极简模式（`minimal`）和创造模式（`cordis`）。聊天模式可在设置中关闭。「显示代码工作视图」仍独立生效。已保存的默认模式、已有会话和定时任务保持原来的模式。

恢复这些模式之前，本 fork 发布的构建隐藏了极简模式，标准模式（当时名为传统模式）需要打开开关才显示，`cordis` 按 `standard` 运行。从此版本起，记录为 `cordis` 的会话和定时任务重新使用创造模式。

## 迁移

1. 如需隐藏聊天模式，在「设置 → 会话模式」中点击「内置」右侧的「高级设置」，关闭「启用聊天模式」。若聊天模式是默认模式，请先选择其他默认模式。
2. 新建插件任务使用 `ptc`。如需创造模式的角色提示词，请在新建任务时选择创造模式。
3. 如果你插入过自己的 `id: cordis` 声明，请改为覆盖随附的 `preset-cordis` 行。预设 id 不能重复，第二条声明会加载失败并报告 `Duplicate agent preset: cordis`。续聊或恢复定时任务前，请先核实工具限制。以下示例仅允许调用 `read`，并在选择器中隐藏该预设。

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

4. 使用 `BuiltInPresetCopyKey` 的代码请将 `presetPtc*` 改为 `presetAgentName` 和 `presetAgentDescription`。
5. 每次覆盖都会替换整行的 `config`。请以 `dsh --profile web --dump-default-config` 输出的声明为基础，重新应用自定义改动。保留新的 `order` 值、智能体模式中的 `tool-registry-ptc`、`tool-cordis` 和按条件启用的 `tool-plugin-market`。如需在选择器中隐藏某个模式，在对应行设置 `availability: hidden`。
6. `sdk-preset` 默认使用 `ptc`。若需直接调用工具，请在其 `agent-preset-registry` 的配置中设置 `default: standard`。极简模式使用 `default: minimal`，创造模式使用 `default: cordis`。独立的 `sdk` 和 `sdk-minimal` 配置保持不变。
7. headless 新建和续跑都默认使用 `run_code`。JSON 只报告外层调用及结果。需要逐工具结果的脚本请每次加载 [`--patch apps/cli/config/examples/native.patch.yml`](../../../../apps/cli/config/examples/native.patch.yml)，或将其中两行写入配置。启用 [Auto 模式](../auto-review-response-review/guide.zh.md)后，审查器在执行前检查整段程序。即使退出码为 0，也要检查 `tool_result.error.code`。
8. 用 `dsh --profile web --dump-config` 检查覆盖结果。新建会话，核对当前选中的模式。检查 SDK 发出的首次模型请求，智能体模式应提供 `run_code`，标准模式应提供各个工具。
