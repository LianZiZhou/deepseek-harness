---
description: "Experimental native audio input for pi-ai OpenAI Responses routes, for users sending audio files to audio-capable models and maintainers of the request-payload seam."
kind: "package-reference"
---

# @deepseek-ai/dsh-llm-audio-input

English | [中文](README.zh.md)

## Summary

`dsh-llm-audio-input` sends audio file attachments to audio-capable models on [pi-ai](../../llm/llm-pi-ai/README.md) routes that use an OpenAI Responses API. Every file attachment already reaches the model as handle text that names its read-only path. For a configured route and a configured file extension, this plugin also places the file's bytes in an `input_audio` part directly after that handle text. The audio comes from the durable attachment that the Session log references, so the Session log records every model-visible input. The plugin is experimental: the installation ships it switched off, and Plugin Manager lists it as Audio input.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Switch on **Audio input** in Plugin Manager. With the default configuration, every pi-ai route that uses `openai-responses`, `azure-openai-responses`, or `openai-codex-responses` receives audio, and other routes receive the handle text alone. To limit audio to some routes, list them in `routes`:

```yaml
- id: llm-audio-input
  name: '@deepseek-ai/dsh-llm-audio-input'
  config:
    routes: [openai]
```

Attach audio by dropping, picking, or pasting the file into the composer; Desktop uploads files with an `audio/` MIME type as attachments instead of citing their paths. An `@path` reference that names an audio file is text only, so the model receives no audio for it.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `routes` | `[]` | pi-ai provider route ids whose requests receive `input_audio` parts. Empty selects every route whose pi-ai API is a Responses API. |
| `formats` | `{ wav: audio/wav, mp3: audio/mpeg }` | Lowercase file extension, without the dot, mapped to the MIME type of the data URL. Only matching user file attachments are sent as audio. |
| `maxAudioBytes` | `20971520` | Largest attachment sent as audio. |

The generated [configuration catalog](../../../docs/config-catalog.md) lists every accepted field.

### Failures

These failures end the model request with a visible error and send nothing to the provider:

- An audio attachment larger than `maxAudioBytes` fails with `UNSUPPORTED_CONTENT`.
- An audio attachment without a readable stored copy fails with `UNSUPPORTED_CONTENT`. A stored copy whose size differs from the Session log fails the same way.
- A route listed in `routes` whose pi-ai API is not a Responses API fails with `REQUEST_EXTENSION` when a request carries audio. Requests without audio on that route are unaffected.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Request flow

The `dsh-llm` service projects every file block into handle text before the adapter receives the request, so no adapter sees file blocks. The plugin works with two listeners:

1. An `llm/stream` listener reads the request before projection. For each distinct audio attachment, it holds the attachment's exact handle text together with its stored copy until the stream settles. It reads no file.
2. An [`llm-pi-ai/request-payload`](../../llm/llm-pi-ai/README.md#request-payload) listener runs after pi-ai has built the body and knows the route's wire API. For a Responses API, it inserts an `input_audio` part after every user `input_text` part whose text equals a held handle text, reading each stored copy once per attempt.

Handle text names the file, its byte size, its digest prefix, and its read path, so equal text means the same stored file. Concurrent streams therefore share held entries safely; each entry is reference-counted and released when its last stream settles.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Config schema, audio attachment selection, held handle texts, and both listeners |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [pi-ai adapter](../../llm/llm-pi-ai/README.md) — routes, wire APIs, and the request-payload waterfall.
- [LLM service](../../llm/llm/README.md) — file and image projection before adapter dispatch.
- [Attachment service](../../attachment/attachment/README.md) — durable file references and their stored copies.

-----

<a id="model-experience"></a>
## Model Experience

### Audio attachment

#### What the model sees

On a configured route, a user message with an audio file carries the usual file handle text followed by an `input_audio` part with the file's bytes. Other routes and other file types see only the handle text.

#### Token effect

The provider bills audio input by its own audio token rules. Every later request of the same conversation resends the audio, because the attachment stays in the request history.

#### KV Cache effect

The audio part is a deterministic function of the logged file block and stays at the same position in every later request, so it does not break prefix reuse. Adding or removing the plugin or a route changes the request prefix from the first audio attachment onward.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Responses APIs only** — Chat Completions, Anthropic, and Google wire APIs have no audio mapping here.
- **No audio in tool results** — only user file attachments are sent as audio; the Responses API also accepts audio in tool outputs.
- **Extension-based detection** — the plugin does not inspect file contents; a misnamed file is sent with the configured MIME type.
- **No upload by file id** — audio is always sent inline as a data URL, so long histories resend the bytes on every request.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
