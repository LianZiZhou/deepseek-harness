---
kind: upgrade-guide
description: "Web 组合不再插入 perf-snapshot 行，单靠启动时的覆盖文件无法开启性能快照。"
---

# 选择性能快照组合包

[English](guide.md) | 中文

## 变更

原来的 Web 组合包含默认关闭的 `perf-snapshot` 行。安装包现在单独提供可选组合包 `@deepseek-ai/dsh-perf-snapshot`，行标识不变。新配置默认关闭。

## 迁移

1. 正常启动配置。如果 Web 配置自己的 `cordis.patch.yml` 明确写了 `disabled: false`，启动时会在 `package.json` 中选中组合包，移除多余的开关并保留采样设置。最后一个开关为 `disabled: true` 时保持关闭。
2. 如果之前通过共享补丁、`--patch` 覆盖文件或表达式开启采样，请在每个需要采样的配置中打开**插件 → 更多 → 性能快照**。覆盖文件随后可以修改这行的配置。
3. 确认只有需要采样的配置才提供 `/perf-snapshot` 命令。
