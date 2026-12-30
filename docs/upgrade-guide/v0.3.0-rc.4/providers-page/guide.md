---
kind: upgrade-guide
description: "Settings no longer has a Models page; the Providers page in the sidebar configures model providers and renders plugin content for `settings.models.provider-card` and `settings.models.footer`."
---

# The Models page in Settings moved to Providers

English | [中文](guide.zh.md)

## Change

Settings used to have a **Models** page, registered as the `models` entry of the `settings.section` slot. The sidebar's **Providers** entry now holds everything it configured: API keys, base URLs, model lists, retry policy, sign-ins, and custom endpoints. Stored settings and credentials keep their keys and values.

`@deepseek-ai/dsh-client-ui-settings-models` no longer registers a `settings.section` entry. Its slots `settings.models.provider-card` and `settings.models.footer` keep their names and owner props, but render on the Providers page: the first above the settings on a provider's own page, the second below the list of providers. Neither renders in the custom endpoint form.

Affected: users who look for **Settings → Models**, and client plugins that fill those slots, open the `models` settings section, or order their own section relative to it.

## Migration

1. Open **Providers** in the sidebar and select a provider to change its settings.
2. In a client plugin that fills `settings.models.provider-card` or `settings.models.footer`, check that its content fits the page's width; it is no longer drawn inside a Settings card.
3. Replace code that opens the `models` settings section with a link to the Providers page. To confirm the migration, open a provider and check that your content appears above its settings.
