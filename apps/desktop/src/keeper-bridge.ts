/** 整包安装期间保存 keeper 的私有端点，并让新的 Main 重新连接它们。 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { lstat, mkdir, readFile, rm } from 'node:fs/promises'
import { connect, type Socket } from 'node:net'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { setTimeout as wait } from 'node:timers/promises'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { z } from 'zod'
import type { DesktopHostChild, DesktopOwnedChild } from './host-process.ts'
import { ownedDirectory } from './keeper-runtime-directory.ts'

/** 连接和双向认证的总时限；keeper 只在内存中计算摘要。 */
const CLAIM_MS = 10_000

const digest = z.string().regex(/^[0-9a-f]{64}$/u)
const offerFields = { id: z.string().regex(/^[0-9a-f]{32}$/u), token: digest }
/** 进程号来自启动它的 Main，只用于观察退出，不向它发送信号。 */
const offerSchema = z.strictObject({ ...offerFields, pid: z.int().positive().max(0x7fffffff).optional() })
const recordSchema = z.strictObject({
  version: z.literal(1),
  platform: z.enum(['darwin', 'linux', 'win32']).optional(),
  formats: z.unknown().optional(),
  keepers: z.array(z.strictObject({
    units: z.unknown(),
    /** 缺失表示进程在移交前已经结束。 */
    offer: offerSchema.optional(),
  })),
})

/** keeper 随机生成的端点编号和一次性密钥。 */
export type KeeperOffer = z.infer<typeof offerSchema>

/** 写给新 Main 的移交记录。 */
export type KeeperRecord = Omit<z.infer<typeof recordSchema>, 'version' | 'platform'>

/** keeper 对移交请求的回答。 */
export const keeperReplySchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('keeper-detach-ready'), request: z.uuid(), ...offerFields }),
  z.strictObject({ type: z.literal('keeper-detached'), request: z.uuid() }),
  z.strictObject({ type: z.literal('keeper-detach-failed'), request: z.uuid(), error: z.string() }),
])

/** 校验后的 {@link keeperReplySchema}。 */
export type KeeperReply = z.infer<typeof keeperReplySchema>

/** 拒绝链接和其他普通用户能访问的路径；Windows 检查所有者和 ACL。 */
async function requirePrivate(path: string, kind: 'file' | 'directory'): Promise<void> {
  if (!await ownedDirectory(path, 0o077, kind)) {
    throw new HarnessError(`desktop keeper: ${path} is not a private ${kind}`, 'KEEPER_PATH_NOT_PRIVATE')
  }
}

/** 移交记录的存储；每次安装最多一份。 */
export class KeeperRecords {
  private readonly file: string

  /** @param directory - 应用独占的用户数据目录。 */
  constructor(private readonly directory: string) { this.file = join(directory, 'keepers.json') }

  /**
   * 替换移交记录。
   * @param record - 保留的工作和端点；包含密钥，只允许当前用户读取。
   */
  async save(record: KeeperRecord): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    await requirePrivate(this.directory, 'directory')
    const content = JSON.stringify({ version: 1, platform: process.platform, ...record })
    await writeFileAtomic(this.file, content, { mode: 0o600, dirMode: 0o700 })
  }

  /**
   * 只读取当前平台的移交记录；没有平台字段的记录仅适用于 macOS。
   * @returns 没有记录时为 undefined；记录不可信或格式未知时 reject。
   */
  async load(): Promise<KeeperRecord | undefined> {
    // 正常启动没有记录，不必查询 Windows ACL。
    try { await lstat(this.file) }
    catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
      throw error
    }
    await Promise.all([requirePrivate(this.directory, 'directory'), requirePrivate(this.file, 'file')])
    const text = await readFile(this.file, 'utf8')
    let parsed: z.infer<typeof recordSchema>
    try { parsed = recordSchema.parse(JSON.parse(text)) }
    catch (_invalid) {
      // 解析错误可能包含密钥片段，不写入日志。
      throw new HarnessError('desktop keeper: invalid handoff record', 'KEEPER_RECORD_INVALID')
    }
    const { version: _version, platform = 'darwin', ...record } = parsed
    if (platform !== process.platform) {
      throw new HarnessError('desktop keeper: handoff is for another platform', 'KEEPER_RECORD_PLATFORM')
    }
    return record
  }

  /** 删除记录；不存在时成功。 */
  async remove(): Promise<void> { await rm(this.file, { force: true }) }
}

/** 逐条读取以换行分隔的 JSON，直到连接结束。 */
async function* messages(socket: Socket): AsyncGenerator<unknown, void> {
  const decoder = new StringDecoder('utf8')
  let partial: string[] = []
  for await (const data of socket as AsyncIterable<Buffer>) {
    const [head = '', ...rest] = decoder.write(data).split('\n')
    partial.push(head)
    for (const next of rest) {
      const line = partial.join('')
      partial = [next]
      yield JSON.parse(line)
    }
  }
}

const challengeSchema = z.strictObject({ type: z.literal('challenge'), nonce: digest })
const acceptedSchema = z.strictObject({ type: z.literal('accepted'), proof: digest })

async function nextMessage<T>(source: AsyncGenerator<unknown, void>, schema: z.ZodType<T>): Promise<T> {
  const next = await source.next()
  if (next.done === true) throw new HarnessError('desktop keeper: the process closed the connection', 'KEEPER_CONNECTION_CLOSED')
  return schema.parse(next.value)
}

/**
 * 确认重连的 keeper 已退出。断开连接后，进程仍可用 15 秒结束工作。
 * @param pid - 原 Main 保存的进程号。
 * @returns 系统确认进程不存在时完成；无权查询或进程号一直被占用时拒绝回收。
 */
export async function waitForKeeperExit(pid: number): Promise<void> {
  const deadline = performance.now() + 20_000
  for (;;) {
    try { process.kill(pid, 0) }
    catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return
      throw error
    }
    if (performance.now() >= deadline) {
      throw new HarnessError(`desktop keeper: cannot confirm exit of process ${pid}`, 'KEEPER_EXIT_UNCONFIRMED')
    }
    await wait(100)
  }
}

/** 经私有端点重新连接的 keeper。 */
export interface ReconnectedKeeper extends DesktopOwnedChild {
  /**
   * 开始接收消息；只能调用一次，此前到达的消息会保留。
   * @param receive - 依次收到每条消息，不得抛出。
   */
  listen(receive: (message: unknown) => void): void
}

/**
 * 连接一个 keeper，并验证双方持有同一密钥。
 * @param offer - 移交记录中的端点；路径由编号推导，不接受其他位置。
 * @returns 连接成功的 keeper；端点无法验证或超时时 reject，仍在运行的 keeper 会在期限到达后自行结束。
 */
export async function reconnectKeeper({ id, token, pid }: KeeperOffer): Promise<ReconnectedKeeper> {
  const directory = `/tmp/dsh-keeper-${id}`
  if (process.platform !== 'win32') await requirePrivate(directory, 'directory')
  const socket = connect(process.platform === 'win32' ? `\\\\.\\pipe\\dsh-keeper-${id}` : `${directory}/bridge.sock`)
  const exited = new Promise<void>((resolve) => { socket.once('close', () => { resolve() }) })
  const timer = setTimeout(() => {
    socket.destroy(new HarnessError('desktop keeper: the process did not answer in time', 'KEEPER_CONNECTION_TIMEOUT'))
  }, CLAIM_MS)
  const source = messages(socket)
  try {
    const { nonce: challenge } = await nextMessage(source, challengeSchema)
    const nonce = randomBytes(32).toString('hex')
    const proof = (role: 'main' | 'keeper'): Buffer =>
      createHmac('sha256', Buffer.from(token, 'hex')).update(`${role}:${id}:${challenge}:${nonce}`).digest()
    socket.write(`${JSON.stringify({ type: 'claim', nonce, proof: proof('main').toString('hex') })}\n`)
    const accepted = await nextMessage(source, acceptedSchema)
    if (!timingSafeEqual(Buffer.from(accepted.proof, 'hex'), proof('keeper'))) {
      throw new HarnessError('desktop keeper: the endpoint is not the expected process', 'KEEPER_CONNECTION_UNVERIFIED')
    }
  } catch (error) {
    socket.destroy()
    throw error
  } finally { clearTimeout(timer) }
  // 后续读取错误由读取循环处理；写入错误随后触发 `close`。
  socket.on('error', () => {})
  const child: DesktopHostChild = {
    pid,
    get connected() { return socket.writable },
    send: (message, callback) => socket.write(`${JSON.stringify(message)}\n`, (error) => { callback?.(error ?? null) }),
    // 它不是子进程，进程号可能已被复用。断开后 keeper 会结束工作，并自行限时退出。
    kill: () => { socket.destroy(); return true },
  }
  return {
    child, exited,
    listen: (receive) => {
      void (async () => { for await (const message of source) receive(message) })().catch((error: unknown) => {
        // 主动断开也会中止读取；只报告对方发来的无效数据。
        if (!socket.destroyed) console.error('desktop keeper: invalid message', error)
        socket.destroy()
      })
    },
  }
}
