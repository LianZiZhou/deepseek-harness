---
kind: upgrade-guide
description: "Web 与 Desktop 现在每天下载一次 models.dev 模型列表，并在 DSH home 下存储精简副本。"
---

# Web 与 Desktop 下载 models.dev 模型列表

[English](guide.md) | 中文

## 变更

此前，Web 与 Desktop 不向 models.dev 发送任何请求。

`dsh-web-app` bundle 现在以 `model-catalog` 行挂载[模型目录](../../../../packages/llm/model-catalog-models-dev/README.zh.md)。启动时以及每天一次，Host 会带 `If-None-Match` 向 `https://models.dev/api.json` 发送 HTTPS `GET`，并把精简副本存储在 `$DSH_HOME/cache/model-catalog-models-dev/index.json`。请求不携带任何用户、Session 或模型选择数据，并遵循进程代理设置。

受影响：限制出站流量或不得访问第三方主机的部署。

## 迁移

1. 要让部署保持离线，在某个 patch 层（如 `$DSH_HOME/cordis.patch.yml`）中加入下面这一行；目录随后使用随包附带的副本：

   ```yaml
   - id: model-catalog
     config:
       enabled: false
   ```

2. 要使用镜像，改为在同一行设置 `url`。
3. 重启 Web 或 Desktop，确认没有请求到达 `models.dev`，且 `$DSH_HOME/cache/model-catalog-models-dev/index.json` 没有被创建。
