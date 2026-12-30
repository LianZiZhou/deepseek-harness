---
kind: upgrade-guide
description: "设置中不再有“模型”页；侧栏的供应商页配置模型供应商，并渲染插件为 `settings.models.provider-card` 和 `settings.models.footer` 提供的内容。"
---

# 设置中的“模型”页移到供应商页

[English](guide.md) | 中文

## 变更

设置中原有**模型**页，注册为 `settings.section` 插槽的 `models` 条目。现在，侧栏的**供应商**入口包含它配置的全部内容：API 密钥、API 地址、模型列表、重试策略、登录和自定义接口。已存储的设置与凭据保留原有的键和值。

`@deepseek-ai/dsh-client-ui-settings-models` 不再注册 `settings.section` 条目。它的 `settings.models.provider-card` 和 `settings.models.footer` 插槽保留名称和 owner props，但渲染在供应商页：前者位于供应商自己页面的设置上方，后者位于供应商列表下方。两者都不在自定义接口表单中渲染。

受影响的有：查找**设置 → 模型**的用户，以及填充上述插槽、打开 `models` 设置分区或相对它排列自己分区的客户端插件。

## 迁移

1. 在侧栏打开**供应商**，选择一个供应商来修改它的设置。
2. 如果客户端插件填充 `settings.models.provider-card` 或 `settings.models.footer`，请检查内容是否适合该页面的宽度；它不再显示在设置卡片中。
3. 将打开 `models` 设置分区的代码改为指向供应商页的链接。确认迁移结果：打开一个供应商，检查你的内容显示在它的设置上方。
