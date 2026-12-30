---
kind: upgrade-guide
description: "Web and Desktop now download the models.dev model list once a day and store a trimmed copy under the DSH home."
---

# Web and Desktop download the models.dev model list

English | [中文](guide.zh.md)

## Change

Before, Web and Desktop sent no request to models.dev.

The `dsh-web-app` bundle now mounts the [model catalog](../../../../packages/llm/model-catalog-models-dev/README.md) as the `model-catalog` row. At startup and once a day, the Host sends an HTTPS `GET` to `https://models.dev/api.json` with `If-None-Match` and stores a trimmed copy at `$DSH_HOME/cache/model-catalog-models-dev/index.json`. The request carries no user, Session, or model-selection data and follows the process proxy settings.

Affected: deployments that restrict outbound traffic or must not contact third-party hosts.

## Migration

1. To keep a deployment offline, add this row to a patch layer such as `$DSH_HOME/cordis.patch.yml`; the catalog then serves the copy bundled with the package:

   ```yaml
   - id: model-catalog
     config:
       enabled: false
   ```

2. To use a mirror, set `url` on the same row instead.
3. Restart Web or Desktop, then confirm that no request reaches `models.dev` and that `$DSH_HOME/cache/model-catalog-models-dev/index.json` is not created.
