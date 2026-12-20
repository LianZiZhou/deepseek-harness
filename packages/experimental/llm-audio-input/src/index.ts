/**
 * Experimental native audio input for pi-ai routes that use an OpenAI
 * Responses API. A user file attachment whose extension names a configured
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
import { fileHandleText } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { PiAiPayloadContext } from '@deepseek-ai/dsh-llm-pi-ai'

export const name = 'llm-audio-input'
export const inject = ['llm', 'attachments']

/** pi-ai wire APIs whose payload carries OpenAI Responses `input` items. */
export const RESPONSES_APIS: ReadonlySet<string> = new Set(['openai-responses', 'azure-openai-responses', 'openai-codex-responses'])

/** Plugin configuration. */
export interface Config {
  /** Provider route ids, as registered by `llm-pi-ai`, whose requests receive native audio. */
  routes: string[]
  /** Lowercase file extension, without the dot, mapped to the MIME type of the audio data URL. */
  formats: Record<string, string>
  /** Largest attachment, in bytes, sent as native audio; a larger one fails the request. */
  maxAudioBytes: number
}

/** Loader schema for the audio routes, formats, and size limit. */
export const Config: z<Config> = z.object({
  routes: z.array(z.string().min(1)).min(1).required()
    .description('pi-ai provider route ids whose models accept OpenAI Responses input_audio parts.'),
  formats: z.dict(z.string().pattern(/^audio\/[\w.+-]+$/u)).default({ wav: 'audio/wav', mp3: 'audio/mpeg' })
    .description('File extension (lowercase, without the dot) mapped to the MIME type of the audio data URL.'),
  maxAudioBytes: z.natural().min(1).default(20 * 1024 * 1024)
    .description('Largest audio attachment in bytes; a request with a larger one fails with UNSUPPORTED_CONTENT.'),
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

/** Payload text of a file handle mapped to the data URL that follows it; entries are reference-counted per stream. */
export class AudioHandles {
  private readonly entries = new Map<string, { audioUrl: string; holds: number }>()

  /**
   * Hold one handle text for the lifetime of a stream.
   * @param text - exact file handle text that the request carries.
   * @param audioUrl - base64 data URL of the same file.
   * @returns a release callback; call it exactly once when the stream settles.
   */
  hold(text: string, audioUrl: string): () => void {
    const entry = this.entries.get(text)
    if (entry === undefined) this.entries.set(text, { audioUrl, holds: 1 })
    else entry.holds++
    return () => {
      const current = this.entries.get(text)
      if (current === undefined) return
      if (--current.holds === 0) this.entries.delete(text)
    }
  }

  /**
   * Look up the data URL held for one handle text.
   * @param text - candidate payload text.
   * @returns the data URL held for that handle text, if any.
   */
  audioUrl(text: string): string | undefined {
    return this.entries.get(text)?.audioUrl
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
 * @param handles - held handle texts and their data URLs.
 * @returns the payload with audio parts, or the same payload when no part matched.
 */
export function insertAudioParts(payload: unknown, handles: AudioHandles): unknown {
  if (!isRecord(payload) || !Array.isArray(payload['input'])) return payload
  const original: unknown[] = payload['input']
  const input = original.map((item: unknown) => {
    if (!isRecord(item) || item['role'] !== 'user' || !Array.isArray(item['content'])) return item
    const content: unknown[] = []
    for (const part of item['content'] as unknown[]) {
      content.push(part)
      if (!isRecord(part) || part['type'] !== 'input_text' || typeof part['text'] !== 'string') continue
      const audioUrl = handles.audioUrl(part['text'])
      if (audioUrl === undefined) continue
      content.push({ type: 'input_audio', audio_url: audioUrl })
    }
    return content.length === item['content'].length ? item : { ...item, content }
  })
  return input.some((item, index) => item !== original[index]) ? { ...payload, input } : payload
}

/** Terminal failure chunk for an audio attachment this plugin cannot send. */
function failure(message: string): StreamChunk {
  return { type: 'finish', reason: { kind: 'error', failure: { message: `llm-audio-input: ${message}`, code: 'UNSUPPORTED_CONTENT' } } }
}

/**
 * Register the request listener that loads audio attachments and the payload listener that inserts them.
 * @param ctx - plugin context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const routes = new Set(config.routes)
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

  async function * withAudio(audio: readonly AudioAttachment[], next: () => AsyncIterable<StreamChunk>): AsyncGenerator<StreamChunk> {
    const releases: (() => void)[] = []
    try {
      for (const { ref, mimeType } of audio) {
        if (ref.bytes > config.maxAudioBytes) {
          yield failure(`audio attachment "${ref.name}" has ${ref.bytes} bytes; maxAudioBytes allows ${config.maxAudioBytes}`)
          return
        }
        const hostPath = hostPathOf(ref)
        if (hostPath === undefined) {
          yield failure(`audio attachment "${ref.name}" has no readable stored copy`)
          return
        }
        const data = await readFile(hostPath)
        if (data.byteLength !== ref.bytes) {
          yield failure(`stored copy of audio attachment "${ref.name}" has ${data.byteLength} bytes; the Session log records ${ref.bytes}`)
          return
        }
        releases.push(handles.hold(fileHandleText(ref, readPathOf(hostPath)), `data:${mimeType};base64,${data.toString('base64')}`))
      }
      yield * next()
    } finally {
      for (const release of releases) release()
    }
  }

  ctx.on('llm/stream', (options, next) => {
    if (!routes.has(options.provider)) return next()
    const audio = audioAttachmentsOf(options.messages, formats)
    return audio.length === 0 ? next() : withAudio(audio, next)
  })

  ctx.on('llm-pi-ai/request-payload', (request: PiAiPayloadContext, _payload, next) => {
    const prepared = next()
    if (handles.size === 0 || !routes.has(request.provider)) return prepared
    if (!RESPONSES_APIS.has(request.api)) {
      if (!handles.occursIn(JSON.stringify(prepared))) return prepared
      throw new Error(`route "${request.provider}" uses pi-ai API "${request.api}"; native audio input requires an OpenAI Responses API (${[...RESPONSES_APIS].join(', ')}); remove the route from llm-audio-input routes`)
    }
    return insertAudioParts(prepared, handles)
  })
}
