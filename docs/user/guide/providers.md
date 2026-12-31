# Configure models

English | [中文](providers.zh.md)

This guide assumes you started the Web UI through the [root README](../../../README.md#run). Model changes take effect on the next request without restarting the server.

## Configure DeepSeek

Open **Providers** in the sidebar and select **DeepSeek API**. Enter your key under **API key** and select **Apply**.

![The Providers page: the configured providers, with Add above them](providers-page.png)

Keys are write-only. The page receives a redacted descriptor after saving, never the literal secret. The key is stored in `$DSH_HOME/.credentials.yaml`, while settings retain only its credential reference.

With a key saved and the default endpoint, DeepSeek's models follow the list the DeepSeek API publishes. The list loads when the models are first needed, refreshes in the background about every ten minutes while they are in use, and falls back to the built-in models when it cannot load. Editing **Models** keeps your own list instead and stops following the published one; **Restore defaults** follows it again and reloads it. While the published list is in use, the page shows the built-in models, so a newly published model appears only in the model picker. The [API-key provider reference](../../../packages/llm/llm-deepseek-api-key/README.md) owns the listing, fallback, and gating rules.

## Add a third-party provider

Select **Add** on the Providers page and pick a provider, or search for it by name or id, such as `anthropic`, `openai`, `moonshotai` for Kimi, or `zai` for GLM. Enter its API key and select **Add**. The installed catalog supplies the endpoint, protocol, and model list.

The authentication **?** explains saved-credential priority and environment fallbacks. Leave the key blank to use a saved credential or try the listed environment variables. A green hint identifies a detected environment variable. A yellow hint means no credential variable was detected; enter an API key or configure the listed variable. An unconfirmed hint means the status read failed. Detection does not validate the credential or test the connection. Provider-managed credential files, including AWS profiles and Google application-default credentials, are outside this check. Providers without native key authentication, such as `openai-codex`, show no key field unless the profile explicitly names a credential reference.

A saved key appears as read-only text: its masked preview, followed by the **Replace API key** and **Clear API key** icon buttons. The preview retains the identifier before the first hyphen or underscore, then five leading and four trailing key characters, only when at least eight middle characters stay hidden; otherwise the entire key and identifier become dots. Counts use Unicode code points. The saved key itself cannot be revealed, copied, or partially edited. To replace it, select **Replace API key**, type or paste the whole new key, then select **Apply**. When focus leaves the field, or you press Enter, a draft that passes validation returns to read-only text shown entirely as dots; select **Replace API key** again to keep editing it. A draft with a format error stays in the input with its error. An emptied draft keeps the saved key. To remove the stored override and use environment authentication, select **Clear API key**, then **Apply**. **Cancel** preserves the saved key before saving. A refused deletion leaves settings unchanged. If the key is removed but settings fail, the warning reports that deletion cannot be undone; retry **Apply** to finish settings, or **Close** to leave the partial result. Clearing a shared credential affects every feature using the same reference. Without an environment credential, the provider has no authentication after clearing. Environment fallback uses **Leave blank to use env as auth** and one detection hint while the input is empty. After **Clear API key**, the empty input shows only the **Leave blank to use env as auth** placeholder until **Apply**. No hint appears below it, because the saved key still hides the environment status. Other nonempty inputs show no authentication status text. Address configuration variables appear under **Base URL** and do not count as credentials.

An editable, nonempty key draft has an eye button. Select **Show secret** to check what you typed, and **Hide secret** to mask it again. Changing the input or returning to read-only text masks it again. Native password fields do not offer cut; select the draft and press Backspace to erase it, or reveal it before cutting. Stored credentials remain write-only.

## Add a custom endpoint

Select **Add**, then **Custom endpoint**, for a relay, a company gateway, a self-hosted server, or any provider absent from the installed catalog. Supply a lowercase Provider ID, base URL, API protocol, credential, and at least one model. The **API protocol** must be the one your gateway speaks, and the picker offers four: OpenAI Chat Completions, OpenAI Responses, Anthropic Messages, and Gemini API, stored in the active profile's `cordis.patch.yml` as `openai-completions`, `openai-responses`, `anthropic-messages`, and `google-generative-ai`. A Gemini API base URL includes the API version, such as `https://gateway.example/v1beta`. A provider speaks one protocol, so a gateway that serves two needs two providers.

![The custom endpoint form: display name, Provider ID, API protocol, base URL, and API key](providers-custom-form.png)

The Provider ID is permanent because requests, saved sessions, model defaults, and credential references use it. To rename a provider, add a new provider and delete the old one. The display name, base URL, protocol, credential, and models remain editable.

### Discover models

Under **Models**, choose **Fetch available models** to ask the endpoint which models it serves. The request uses the base URL, protocol, and key currently in the form, or a saved provider's stored key, and the reply opens a searchable picker: models already in the list start ticked, so search, tick the models to add, untick the ones to remove, and choose **Update list**. Configured models the endpoint does not list stay. Nothing is stored until you save or create the provider.

**Choose from models.dev** adds models without asking the endpoint: search the public [models.dev](https://models.dev) list, tick models, and choose **Add**. Each one brings its name, context window, output limit, input types, and reasoning levels. If your provider uses another model ID, change it on the added row. **Add model** starts an empty row for a model that neither list contains.

Discovery reads the listing formats common gateways publish, but not every endpoint answers in one of them, so treat it as a convenience rather than a guarantee: when it fails or lists nothing, add the model ids by hand and they work just the same. A built-in provider is always answered from the installed catalog, even when its base URL points at a gateway, so fetch through a custom provider to see what the gateway really serves.

## Use several keys or accounts

Open **Providers** in the sidebar and select a provider. **Add key** stores another API key; you can paste several at once, one per line. **Sign in to another account** adds a second subscription for providers that offer a sign-in.

The provider answers with the first usable key or account in the list. When a request is refused because of a rate limit, a used-up quota, or a rejected key, the next one takes over and the refused one rests; its row shows why and when it returns. **Order** can take turns instead, so that each new conversation starts on the next one. An ongoing conversation stays on the account that last answered it for five minutes, which keeps its prompt cache useful. A row's switch turns it off, and its menu tests, reorders, edits, or removes it.

A reply that has started is never repeated on another account. An account that rests is still tried last, when no other can answer.

If the last attempt still fails and the provider tells you when to retry, select **Resume automatically when the rate limit resets** below the error. Leave **Just this time** selected, or remember the choice for **This model** or **This provider**. Each failure needs its own retry time. A model rule matches its full ID on that provider: `deepseek-flash:free` does not cover `deepseek-flash`, and dsh never switches to the paid model for you.

In **Settings → Rate limit recovery**, turn off **Enable rate limit recovery** to hide the prompts and cancel all pending resumes. Turning it back on keeps your rules without restarting cancelled attempts. Use a row’s menu to change one provider or model. For bulk edits, select providers, switch to **Models**, add individual models and choose **Bulk edit**. **Select all results** applies only to matches in the current list. Model rules override provider rules. Select **Use provider setting** to remove a model override.

## Use a proxy

**Proxy** on a provider's page applies to that provider alone. **Default** follows the [proxy of the whole app](network-proxy.md), **Direct** connects without one, and **Custom** takes an HTTP, HTTPS, or SOCKS5 address, which may include a user name and password. A key or account can have a proxy of its own: choose **Edit** in its row's menu. When an account cannot connect, only an account with a different proxy takes over.

**Test connection** sends one small request with what the page shows, before you save it, and reports the time it took or why it failed. The request may be billed like any other.

## Sync models from models.dev

dsh ships each built-in provider's model list with its release. To use a model a provider released later, choose **Sync from models.dev** under **Models** on that provider's page. dsh then downloads the public [models.dev](https://models.dev) list, stores the part for the providers you sync on your computer, and refreshes it daily. Nothing is synced until you choose it.

The built-in list always wins for the models it contains; syncing only adds newer ones, marked **models.dev**, and fills in the context size and input types that a hand-entered model leaves blank. **Stop syncing** returns to the built-in list.

## Set the prompt-cache lifetime and request options

Open **Providers** in the sidebar and select a provider. A bar at the bottom of its page saves or discards what you changed.

**Prompt cache** offers the lifetimes the provider documents, with its default marked: 5 minutes and 1 hour for Claude, 30 minutes and 12 hours for GPT-5.6 and later. **Off** turns the cache off for models that allow it. **Custom** sends the lifetime you type exactly as written, for a gateway with lifetimes of its own; the official APIs reject a lifetime they do not list. The rows below the choice show what each group of the provider's models gets and what writing its cache costs. A provider that manages its cache alone, such as Google, has no choice to make.

**Request options** holds the other settings of the adapter: default reasoning level and token budgets, transport, timeouts and headers, defaults for undescribed models, image limits, the retry policy, and compatibility switches. An empty field shows the default it keeps, and a folded group shows how many of its fields you set.

## Select a model

Configured providers appear in the model picker. Selecting a model also makes it the default for new sessions. A session that has already sent a request retains the model recorded in its own log.

To change a provider’s model order, open its page and drag a folded row under **Models**; fold an unfolded model before dragging it. Reordering needs a mouse. **Apply** keeps the order; **Cancel** discards it. The model picker follows the saved order within that provider.

If a saved default names a provider that was deleted, the composer displays **Select model** and blocks input until another model is selected.

### Auxiliary models

Choose the shared default and effort under **Settings → Models → Auxiliary models**. In your profile’s `cordis.patch.yml`, set `config.model` and `config.reasoningEffort` on the `auxiliary-model` row. The default `automatic` checks DeepSeek Flash through your account, then your API key. Set `config.candidates` to change the ordered list of provider and model pairs. If none are listed by their providers, tasks use the primary model. DeepSeek can use a cached or bundled list if its remote catalog is unavailable. An adapter or request error stops the task.

To override the model or reasoning effort for one task, open **Plugins** and select the enabled plugin’s **Settings** tab. Each task can use the auxiliary model, the primary model or a specific model. For titles based on the first message, open **Plugins → Session titles**. When **Conversation-following titles** is on, you can edit the same preference in that plugin’s settings.

In YAML, set `config.model` on its `auxiliary-model-<task>` row. Choose `primary` to follow the model selected for the current conversation, `auxiliary` to follow the shared model or a provider and model pair for a fixed choice. Set `config.reasoningEffort` to override the effort. Both title strategies use `auxiliary-model-session-title`. See the [example patch](../../../packages/llm/auxiliary-model/README.md#use-this-package).

An explicit task effort takes priority. If the selected model cannot use it, the request fails before dispatch. Without an override, session titles and translation use the lowest supported effort. Timeline and Auto review inherit the shared effort only when using the auxiliary model. An unsupported inherited level falls back to the adapter default with a warning.

Session titles, Timeline reports and translation with **Selected model** use the auxiliary model by default. This can send content, including conversation history for Timeline, to another provider and incur charges there. Auto review uses the primary model by default. Changing its model changes which model decides whether tools may run with Full access.

**Session log uploads.** A title request can go to DeepSeek even when you chat with a local or third-party model. If **Settings → General → Data management → Upload session log when using the official model API** is on (the default), eligible DeepSeek requests with a live session ID can include pending session events and environment details in addition to the task input. This applies to titles, Timeline reports and Auto review. Model translation sends no session ID. Turning off the switch stops the extra log upload. Each task still sends its own input to its selected provider.

## Advanced configuration

The generated [plugin configuration catalog](../../config-catalog.md) lists every supported field and default for every plugin; [`dsh-llm-pi-ai`](../../config-catalog.md#deepseek-aidsh-llm-pi-ai) is the provider section this page configures. The [`dsh-llm-pi-ai`](../../../packages/llm/llm-pi-ai/README.md) and [`dsh-llm-deepseek`](../../../packages/llm/llm-deepseek/README.md) references own direct `cordis.patch.yml` configuration, catalog resolution, reasoning controls, credentials, and adapter errors.

::: tip Additional settings
A provider's page covers most fields. Configure the rest, such as `modelOverrides` and structured `compat` values, in `$DSH_HOME/profiles/<profile>/cordis.patch.yml`, the same document the page writes. Edit it directly, or, when the browser runs on the same machine as the server, open it with **Open configuration file** in the Settings header; the adapters re-read it on the next request, so nothing needs a restart. The subsections below cover the fields most gateways need.

For the standard Web UI launch with `dsh web`, `<profile>` is `web`, so the path is `$DSH_HOME/profiles/web/cordis.patch.yml`. If you launch a custom profile, use the name selected at startup instead.
:::

### Image input

On the provider's page, expand the model's **Model options**. **Input types** occupies its own row below the capacity fields. A model you enter by hand starts with the input types of the built-in model with the same name, or with **Text** when there is none. Select **Image** for a model that accepts images, or clear it when your endpoint does not, and save. At least one type must remain selected; select Image before clearing Text for an image-only model.

The checkboxes save `input` for pi-ai models and `inputModalities` for the direct DeepSeek adapter. You can also edit the model in `$DSH_HOME/profiles/<profile>/cordis.patch.yml`; for example, this custom pi-ai provider declares one text-only model and one vision model:

These examples show config fields inside a profile patch. A Cordis config override replaces the complete entry config; preserve other providers and fields when editing an existing override.

```yaml
- id: llm-pi-ai
  config:
    providers:
      my-gateway:
        apiKeyEnv: GATEWAY_API_KEY
        api: openai-completions
        baseURL: https://gateway.example/v1
        models:
          - id: legacy-chat
          - id: vision-preview
            input: [text, image]
```

Pi-ai's `input` accepts `text` and `image` and applies to that model alone. An explicit nonempty selection takes priority. An omitted or empty `input` inherits the input types that the provider's installed catalog lists for the model. A model that catalog does not describe takes the route's `defaultInput`, which defaults to `[text]`, plus the input types of the built-in model with the same name. The checkboxes display these inherited values without saving an override when you merely open the row.

A model added in the DeepSeek editor starts with Text and Image selected and saves both. DeepSeek treats an omitted `inputModalities` as text-only and rejects an empty list. Clearing Image also removes that model's `imagePixelBudget` and `imageTargetBytes`, because DeepSeek rejects image limits on a text-only model. Set those limits again if you later enable images and need custom limits.

To restore inheritance after editing the checkboxes, remove the model's `input` or `inputModalities` field from `cordis.patch.yml`. **Restore defaults** removes the entire model-catalog override, including other model edits, so use it only when you want to restore the whole catalog.

If every model you entered by hand takes images, set the fallback once on the route instead of on each of them:

```yaml
- id: llm-pi-ai
  config:
    providers:
      vision-gateway:
        apiKeyEnv: GATEWAY_API_KEY
        api: openai-completions
        baseURL: https://vision.example/v1
        defaultInput: [text, image]
        models:
          - id: first-model
          - id: second-model
```

`defaultInput` is a fallback, not an override, and defaults to `[text]`: on a built-in provider it answers only for models its catalog does not describe, so it never removes images from a catalog model that has them. Narrow one of those with that model's own `input`. When a built-in provider has no explicit `models` list, write it under `modelOverrides`, keyed by model id:

```yaml
- id: llm-pi-ai
  config:
    providers:
      anthropic:
        modelOverrides:
          claude-sonnet-4-6:
            input: [text]
```

In pi-ai configuration, every list must name at least one modality except a model's own `input`, where an empty list means the same as omitting it. An unknown modality is refused wherever it is written.

Both fields state a claim about your endpoint rather than checking it. A model that declares images its endpoint does not serve is not caught here; the provider rejects the request instead.

### DeepSeek account models

A signed-in DeepSeek account lists its models from the account service, so the Providers page offers no model editor for it. Adjust a single model with `modelOverrides` in `$DSH_HOME/profiles/<profile>/cordis.patch.yml`; the fields match a DeepSeek `models` entry, and unset fields keep the listed values:

```yaml
- id: llm-deepseek-account
  config:
    modelOverrides:
      deepseek-flash:
        contextWindow: 524288
        maxTokens: 131072
```

A model that needs a newer DeepSeek Harness fails with `CLIENT_UPGRADE_REQUIRED`, which names the version to install. The [account provider reference](../../../packages/llm/llm-deepseek-account/README.md) owns the listing, fallback, and gating rules.

### Reasoning effort

The model picker offers an **Effort** menu for a model that declares reasoning levels. A built-in provider's models inherit their levels from the installed catalog, and DeepSeek's models keep the adapter's levels. A model you enter by hand borrows the levels of a built-in model with the same name; one with no such match declares none until you add them, so until then the Effort entry does not appear in the menu and the endpoint's own default decides whether the model thinks.

On a built-in or custom provider, set a model's levels on the provider's page: expand the model's **Model options** and pick a **Reasoning levels** mode. **Automatic** keeps the levels described above, **None** declares a model that does not reason, and **Custom** declares the model's own levels, starting with rows for low, medium, and high; add an off row only for a model that can turn reasoning off. Each row pairs a level with the **API value** sent for it, which defaults to the level name; change it only where the model provider's API documentation spells the level differently. The off row's API value is optional: leave it empty unless the endpoint needs a value to turn reasoning off, such as `none`. Add or delete rows to match what the endpoint supports, keep at least one level besides off, and save. A custom provider on the Gemini API protocol accepts only minimal, low, medium, high, and xhigh, each sent under its own name, and no off. Levels declared for a built-in provider's model replace the ones it inherits. Choosing **Automatic** again removes the declaration, and a built-in provider's model then inherits its levels again.

The page writes `reasoningEfforts` in `$DSH_HOME/profiles/<profile>/cordis.patch.yml`, where you can also declare the levels directly:

```yaml
- id: llm-pi-ai
  config:
    providers:
      my-gateway:
        apiKeyEnv: GATEWAY_API_KEY
        api: openai-completions
        baseURL: https://gateway.example/v1
        reasoning: high
        models:
          - id: my-reasoner
            reasoningEfforts:
              off:
              high: high
              max: max
```

Each key is a level the menu offers, and its value is the spelling sent on the wire as `reasoning_effort`, so `max: xhigh` renames a level for a gateway with its own vocabulary. Declare `off` only for a model that can turn reasoning off; it is the one level whose value may stay empty. The route's `reasoning` is the level used while a session has picked none. Without it, a model that declares `off` starts at off, and any other model has no starting level. Choosing an effort in the picker saves it, with the model, as the default for new sessions.

What an empty `off` sends depends on the route's API protocol: `openai-responses` sends `reasoning.effort: "none"`, `anthropic-messages` sends `thinking: {type: disabled}`, and `openai-completions` sends nothing, which only stops a model that thinks on request. On the two OpenAI protocols an `off` given a value sends that value instead. A model that rejects the instruction fails every request that selects off or names no effort, so remove `off` from it. Without `off`, a request that names no effort carries no reasoning parameter on `openai-responses`, `anthropic-messages`, and `openai-completions`, which leaves the level to the endpoint. The exceptions are the `zai`, `qwen`, and `qwen-chat-template` values of `compat.thinkingFormat` and the Gemini protocol, which send their own off or lowest-level field whether or not `off` is declared. On `openai-completions`, a model that thinks unless told not to — DeepSeek V4 behind an OpenAI-compatible gateway, for example — needs `compat.thinkingFormat: deepseek`, which makes `off` send `thinking: {type: disabled}` and every other level send `thinking: {type: enabled}` beside the effort:

```yaml
        models:
          - id: deepseek-v4-pro
            compat:
              thinkingFormat: deepseek
            reasoningEfforts:
              off:
              high: high
              max: max
```

A built-in provider's model whose gateway does not reason loses its levels with `reasoningEfforts: false` under `modelOverrides`; selecting an effort for it is then refused as `UNSUPPORTED_REASONING_EFFORT`. DeepSeek's own route needs none of this: its models already offer `low`, `high`, and `max` in the picker, and `llm-deepseek.reasoningEffort` sets the default the picker starts from; `off` appears in the picker only as that default:

```yaml
- id: llm-deepseek
  config:
    reasoningEffort: max
```

### Request compatibility

A gateway can hold a working key at a reachable address and still refuse every request. pi-ai decides the shape of a request — which role carries the system prompt, which field caps the output, how a thinking level travels — from the endpoint's URL, and an address it does not recognize is addressed as though it were OpenAI itself. Most OpenAI-compatible gateways refuse at least one thing OpenAI accepts.

Two account for most of it. On `openai-completions` the output cap is sent as `max_completion_tokens`, which a server that only knows `max_tokens` refuses. On the Responses protocols a model that declares reasoning has its system prompt sent as `role: "developer"`, which many gateways reject outright; `openai-completions` sends that role only to `api.openai.com` and `system` to every other address. Both are under **Compatibility switches** in **Request options** on the provider's page, named by their configuration keys. To set them in `$DSH_HOME/profiles/<profile>/cordis.patch.yml`, write them on the route:

```yaml
- id: llm-pi-ai
  config:
    providers:
      my-gateway:
        apiKeyEnv: GATEWAY_API_KEY
        api: openai-completions
        baseURL: https://gateway.example/v1
        compat:
          maxTokensField: max_tokens
        models:
          - id: my-model
```

A route's `compat` is the default for its models, and a model's own wins field by field, so one model can be corrected without restating the route:

```yaml
        models:
          - id: my-model
          - id: my-reasoner
            compat:
              thinkingFormat: deepseek
```

What neither sets keeps the installed catalog's value for that model, and what the catalog does not describe falls to pi-ai's detection. Give every switch you name a value: a key left empty (`supportsDeveloperRole:`) is refused rather than ignored, because an empty value would erase what the catalog knows while saying nothing in its place. A name no protocol accepts is refused too, and the message lists the ones that are available.

Each switch belongs to the protocols that declare it, so a switch valid on one `api` may be refused on another — the message names what that protocol does offer. Like `input` above, a switch states a claim about your endpoint rather than checking it: setting one your gateway does not actually need simply sends a different request.

Every switch, its accepted values, and the protocols that take it are listed under `PiAiCompatProfile` in the [generated `dsh-llm-pi-ai` configuration reference](../../config-catalog.md#deepseek-aidsh-llm-pi-ai) — which is derived from the source, so it cannot fall behind what the adapter accepts.

### Providers supplied by a deployment

A deployment can supply providers to every profile on a machine by writing provider rows into the home patch, `$DSH_HOME/cordis.patch.yml`. Each row holds one provider: its ID in `provider`, and beside it the same fields a provider takes in the profile's own file.

```yaml
- insert:
    - id: llm-pi-ai-team-gateway
      name: '@deepseek-ai/dsh-llm-pi-ai/provider'
      config:
        provider: team-gateway
        displayName: Team Gateway
        apiKeyEnv: TEAM_GATEWAY_API_KEY
        api: openai-completions
        baseURL: https://gateway.example/v1
        models:
          - id: team-model
```

The Providers page lists such a provider beside your own and opens it with the settings the deployment gave it. It cannot be deleted there. You can enter your own API key for it; a change to any other field is refused when you save, because the deployment's file holds that provider. Your own providers stay in your profile's file and are not affected when the deployment replaces its file. A provider ID selects one configuration, so when both files use the same ID the deployment's row is in effect, your provider of that ID is not shown, and it serves again once the deployment removes its row. A deployment that offers a vendor you may also configure yourself gives its row an ID of its own and a display name. Only an ID that names a built-in provider takes that provider's address and models; any other ID declares `api`, `baseURL`, and `models`, as in the example.

## Troubleshooting

- **`MISSING_CREDENTIAL`** — Store the provider key on the Providers page or supply the referenced environment variable.
- **`UNKNOWN_MODEL`** — Select a configured model or add the missing model to the custom provider.
- **A built-in provider cannot serve a model you added by hand** — The installed catalog does not list the model, and that provider's models use more than one API protocol, so dsh cannot tell which protocol the new model speaks. Add the model through **Custom endpoint** instead, with the provider's base URL and the protocol that model's endpoint speaks.
- **Fetching available models returns 401** — Check the key. Model discovery asks the listing endpoint of the provider's API protocol: `GET {baseURL}/models` with a bearer key for the two OpenAI protocols, `GET /v1/models` with `x-api-key` for Anthropic Messages, and `GET {baseURL}/models` with `x-goog-api-key` for the Gemini API. Enter models manually for endpoints that provide none.
- **Fetching available models reports neither a `data` array nor a `models` object** — The endpoint's listing is in a format discovery does not read. Enter the models by hand.
- **The gateway refuses every request although the key and URL are right** — Its request shape differs from OpenAI's. Start with `compat.maxTokensField: max_tokens` on an `openai-completions` route and `compat.supportsDeveloperRole: false` on a Responses route.
- **Only reasoning models fail** — On a Responses route pi-ai sends their system prompt as the `developer` role, which the gateway rejects; set `compat.supportsDeveloperRole: false`. An `openai-completions` route outside `api.openai.com` sends `system`; set `compat.supportsDeveloperRole: true` for a gateway that requires `developer`.
- **The Effort menu does not appear for a model you entered by hand** — It declares no levels and no built-in model shares its name. Choose **Custom** under **Reasoning levels** in the model's **Model options**, or add `reasoningEfforts` to the model in `cordis.patch.yml`.
- **A request fails because the model rejects `none` or disabled thinking** — The model declares `off` but cannot turn reasoning off. Delete its Off row in **Model options**, or remove `off` from its `reasoningEfforts`. Then choose another reasoning level for the model in the model picker: an Off chosen earlier stays saved, and requests fail with `UNSUPPORTED_REASONING_EFFORT` until it is replaced.
- **`off` does not stop a DeepSeek model from thinking** — On `openai-completions` an empty `off` sends no reasoning field at all, and an endpoint that thinks by default keeps thinking. Set `compat.thinkingFormat: deepseek` on the model or the route.
- **A Claude model behind a gateway rejects a request with an invalid thinking `signature` after a skill or plugin adds tools** — The route sent the changed tool list in `tools`, and the endpoint refuses the thinking block created under the earlier list. When the gateway forwards Anthropic's `tool_addition` blocks and the `inline-tools-2026-09-15` beta, set `compat.supportsMidConvoSystemMessages: true` and `compat.supportsMidConvoToolChanges: true` on the route or the model. The tool list then stays the same, and each change is sent in a later message.
- **A gateway behind a built-in Anthropic provider rejects `tool_addition` or `tool_removal` after tools change** — The installed catalog declares that the model accepts tool changes in history, and the gateway does not forward them. Set `compat.supportsMidConvoToolChanges: false` on the route; it then sends the current tool list on every request.
- **A Gemini 3 or later model behind a custom route does not follow the chosen reasoning level** — For a model the installed catalog does not list, pi-ai recognizes the Gemini version by the model ID. With an ID it does not recognize, such as `gemini-helium`, it sends a token budget and no tool call IDs, the request form of Gemini 2.5. Set `compat.thinkingConfig: level` and `compat.requiresToolCallId: true` on the model.
- **A compat switch is refused as having no value** — A key written with nothing after the colon. Give it a value, or remove the key to keep the installed catalog's.
- **An image is refused before sending** — The model declares no image modality. Give a custom provider's model `input: [text, image]`; on DeepSeek's own route, select an image-capable entry from the configured catalog (`deepseek-flash` by default) and confirm that your gateway serves that model with image input.
- **The provider rejects the image dimensions.** In `cordis.patch.yml`, set `requestImageMaxDimension` on the pi-ai provider to a pixel limit the endpoint accepts for both width and height. Without this setting, each dimension uses its model catalog limit or 2000 pixels if missing.
- **The provider reports that the model does not accept images.** Remove `image` from the model's `input` or the route's `defaultInput`, whichever enabled it. Start a new session because the original session still contains the image and may fail again.
