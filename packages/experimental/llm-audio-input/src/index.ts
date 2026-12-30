/**
 * Experimental native audio input for pi-ai routes that use an OpenAI
 * Responses API, offered switched off as an optional bundle. A user file attachment whose extension names a configured
 * audio format keeps its file handle text and additionally reaches the model
 * as an `input_audio` part with a base64 data URL. The bytes come from the
 * durable attachment that the Session log references, so the model-visible
 * audio is reconstructable from that log.
 * @see [Use this package](../README.md#use-this-package)
 * @module @deepseek-ai/dsh-llm-audio-input
 */
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-llm-pi-ai'

import { readFile } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { fileHandleText, LlmError } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { PiAiPayloadContext } from '@deepseek-ai/dsh-llm-pi-ai'

export const name = 'llm-audio-input'
export const inject = ['llm', 'attachments']

/** pi-ai wire APIs whose payload carries OpenAI Responses `input` items. */
export const RESPONSES_APIS: ReadonlySet<string> = new Set(['openai-responses', 'azure-openai-responses', 'openai-codex-responses'])

/** Plugin configuration. */
export interface Config {
  /**
   * Provider route ids, as registered by `llm-pi-ai`, whose requests receive native audio. Empty, every
   * route whose pi-ai API is a Responses API does, and other routes keep handle text alone.
   */
  routes: string[]
  /** Lowercase file extension, without the dot, mapped to the MIME type of the audio data URL. */
  formats: Record<string, string>
  /** Largest attachment, in bytes, sent as native audio; a request that would send a larger one fails. */
  maxAudioBytes: number
}

/** Loader schema for the audio routes, formats, and size limit. */
export const Config: z<Config> = z.object({
  routes: z.array(z.string().min(1))
    .description('pi-ai provider route ids that receive input_audio parts; leave empty to use every route whose pi-ai API is an OpenAI Responses API.'),
  formats: z.dict(z.string().pattern(/^audio\/[\w.+-]+$/u)).default({ wav: 'audio/wav', mp3: 'audio/mpeg' })
    .description('File extension (lowercase, without the dot) mapped to the MIME type of the audio data URL.'),
  maxAudioBytes: z.natural().min(1).default(20 * 1024 * 1024)
    .description('Largest audio attachment in bytes; a request that would send a larger one fails with UNSUPPORTED_CONTENT.'),
})

/** One audio attachment of a request with its MIME type. */
export interface AudioAttachment {
  readonly ref: FileAttachmentRef
  readonly mimeType: string
}

/**
 * List the distinct user-message file attachments that a configured format covers.
 * @param messages - the request messages before file projection.
 * @param formats - lowercase extension to MIME type.
 * @returns each audio attachment once, in first-occurrence order.
 */
export function audioAttachmentsOf(
  messages: GenerateOptions['messages'],
  formats: Readonly<Record<string, string>>,
): AudioAttachment[] {
  const found = new Map<string, AudioAttachment>()
  for (const message of messages) {
    if (message.role !== 'user') continue
    for (const block of message.content) {
      if (block.type !== 'file' || found.has(block.attachment.attachmentId)) continue
      const dot = block.attachment.name.lastIndexOf('.')
      const mimeType = dot < 0 ? undefined : formats[block.attachment.name.slice(dot + 1).toLowerCase()]
      if (mimeType !== undefined) found.set(block.attachment.attachmentId, { ref: block.attachment, mimeType })
    }
  }
  return [...found.values()]
}

/** One held audio attachment: where its stored copy is, and its MIME type. */
export interface HeldAudio extends AudioAttachment {
  /** Host path of the stored copy, or undefined when the attachment has none. */
  readonly hostPath: string | undefined
}

/** Payload text of a file handle mapped to the audio attachment it names; entries are reference-counted per stream. */
export class AudioHandles {
  private readonly entries = new Map<string, { audio: HeldAudio; holds: number }>()

  /**
   * Hold one handle text for the lifetime of a stream.
   * @param text - exact file handle text that the request carries.
   * @param audio - the attachment that handle text names.
   * @returns a release callback; call it exactly once when the stream settles.
   */
  hold(text: string, audio: HeldAudio): () => void {
    const entry = this.entries.get(text)
    if (entry === undefined) this.entries.set(text, { audio, holds: 1 })
    else entry.holds++
    return () => {
      const current = this.entries.get(text)
      if (current === undefined) return
      if (--current.holds === 0) this.entries.delete(text)
    }
  }

  /**
   * Look up the audio attachment held for one handle text.
   * @param text - candidate payload text.
   * @returns the held attachment, if any.
   */
  audio(text: string): HeldAudio | undefined {
    return this.entries.get(text)?.audio
  }

  /**
   * Report whether a serialized payload contains any held handle text.
   * @param json - serialized payload text.
   * @returns whether any held handle text occurs in it.
   */
  occursIn(json: string): boolean {
    for (const text of this.entries.keys()) {
      if (json.includes(JSON.stringify(text).slice(1, -1))) return true
    }
    return false
  }

  /** Number of distinct held handle texts. */
  get size(): number {
    return this.entries.size
  }
}

/** One Responses `input` item read as JSON. */
type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Insert an `input_audio` part after every user `input_text` part whose text is a held audio handle.
 * @param payload - a Responses API request body.
 * @param audioUrlOf - the data URL for a part's text, or undefined when the text is not a held handle.
 * @returns the payload with audio parts, or the same payload when no part matched.
 */
export async function insertAudioParts(
  payload: unknown,
  audioUrlOf: (text: string) => Promise<string | undefined>,
): Promise<unknown> {
  if (!isRecord(payload) || !Array.isArray(payload['input'])) return payload
  const original: unknown[] = payload['input']
  const input: unknown[] = []
  for (const item of original) {
    if (!isRecord(item) || item['role'] !== 'user' || !Array.isArray(item['content'])) {
      input.push(item)
      continue
    }
    const parts: unknown[] = item['content']
    const content: unknown[] = []
    for (const part of parts) {
      content.push(part)
      if (!isRecord(part) || part['type'] !== 'input_text' || typeof part['text'] !== 'string') continue
      const audioUrl = await audioUrlOf(part['text'])
      if (audioUrl !== undefined) content.push({ type: 'input_audio', audio_url: audioUrl })
    }
    input.push(content.length === parts.length ? item : { ...item, content })
  }
  return input.some((item, index) => item !== original[index]) ? { ...payload, input } : payload
}

/**
 * Register the request listener that holds audio attachments and the payload listener that sends them.
 * @param ctx - plugin context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const routes = config.routes.length === 0 ? undefined : new Set(config.routes)
  const formats: Record<string, string> = Object.fromEntries(
    Object.entries(config.formats).map(([extension, mimeType]) => [extension.toLowerCase().replace(/^\./u, ''), mimeType]),
  )
  const handles = new AudioHandles()

  /** Host path of the stored copy; a malformed reference has none, as in request file projection. */
  const hostPathOf = (ref: FileAttachmentRef): string | undefined => {
    try {
      return ctx.get('attachments')?.fileHostPath(ref)
    } catch (error) {
      ctx.logger.debug('llm-audio-input: attachment %s has no host path: %s', ref.name, error)
      return undefined
    }
  }

  /** Same execution-world path that request file projection writes into the handle text. */
  const readPathOf = (hostPath: string | undefined): string | undefined =>
    hostPath === undefined ? undefined : ctx.get('fs')?.processPathFromHostPath(hostPath)

  /** Read one held attachment as a data URL, enforcing the size limit and the logged byte length. */
  const audioUrl = async ({ ref, mimeType, hostPath }: HeldAudio): Promise<string> => {
    if (ref.bytes > config.maxAudioBytes) {
      throw new LlmError(`llm-audio-input: audio attachment "${ref.name}" has ${ref.bytes} bytes; maxAudioBytes allows ${config.maxAudioBytes}`, 'UNSUPPORTED_CONTENT')
    }
    if (hostPath === undefined) {
      throw new LlmError(`llm-audio-input: audio attachment "${ref.name}" has no readable stored copy`, 'UNSUPPORTED_CONTENT')
    }
    const data = await readFile(hostPath)
    if (data.byteLength !== ref.bytes) {
      throw new LlmError(`llm-audio-input: stored copy of audio attachment "${ref.name}" has ${data.byteLength} bytes; the Session log records ${ref.bytes}`, 'UNSUPPORTED_CONTENT')
    }
    return `data:${mimeType};base64,${data.toString('base64')}`
  }

  ctx.on('llm/stream', (options, next) => {
    if (routes !== undefined && !routes.has(options.provider)) return next()
    const audio = audioAttachmentsOf(options.messages, formats)
    if (audio.length === 0) return next()
    const releases = audio.map(({ ref, mimeType }) => {
      const hostPath = hostPathOf(ref)
      return handles.hold(fileHandleText(ref, readPathOf(hostPath)), { ref, mimeType, hostPath })
    })
    return (async function * () {
      try {
        yield * next()
      } finally {
        for (const release of releases) release()
      }
    })()
  })

  ctx.on('llm-pi-ai/request-payload', async (request: PiAiPayloadContext, _payload, next) => {
    const prepared = await next()
    if (handles.size === 0 || (routes !== undefined && !routes.has(request.provider))) return prepared
    if (!RESPONSES_APIS.has(request.api)) {
      if (routes === undefined || !handles.occursIn(JSON.stringify(prepared))) return prepared
      throw new Error(`route "${request.provider}" uses pi-ai API "${request.api}"; native audio input requires an OpenAI Responses API (${[...RESPONSES_APIS].join(', ')}); remove the route from llm-audio-input routes`)
    }
    const urls = new Map<string, Promise<string>>()
    return insertAudioParts(prepared, (text) => {
      const audio = handles.audio(text)
      if (audio === undefined) return Promise.resolve(undefined)
      let url = urls.get(text)
      if (url === undefined) urls.set(text, url = audioUrl(audio))
      return url
    })
  })
}
