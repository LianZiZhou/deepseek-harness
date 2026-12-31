/**
 * 保留工作的旧 Host 与 Electron Main 之间的连接。平时使用父子进程 IPC；安装整包前由 Main 请求移交，之后新的 Main 通过
 * 本机私有端点接替旧 Main。端点名称和密钥都由本进程随机生成，对方不能指定路径。
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { EventEmitter } from 'node:events'
import { rmSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { z } from 'zod'

/** 新 Main 回答质询的时限；它只计算一次摘要。 */
const CLAIM_MS = 5_000
/** 认证前接受的最大字符数；一次认领消息约 200 个字符。 */
const CLAIM_CHARS = 1_024
/** 同时等待认证的连接数。 */
const MAX_CLAIMS = 4
/** Main 能要求的最长等待时间。 */
const MAX_LEASE_MS = 3_600_000

/** Host 进程的父端 IPC；`process` 满足它。 */
export interface KeeperParent {
  readonly connected: boolean
  send?(message: object, callback: (error: Error | null) => void): boolean
  on(event: 'message', listener: (message: unknown) => void): unknown
  on(event: 'disconnect', listener: () => void): unknown
}

const requestSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('keeper-detach-prepare'), request: z.uuid(), leaseMs: z.int().positive().max(MAX_LEASE_MS) }),
  z.strictObject({ type: z.literal('keeper-detach-commit'), request: z.uuid() }),
  z.strictObject({ type: z.literal('keeper-detach-abort') }),
])
const digest = z.string().regex(/^[0-9a-f]{64}$/u)
const claimSchema = z.strictObject({ type: z.literal('claim'), nonce: digest, proof: digest })

/** 逐行读取 JSON；`limit` 返回当前允许的单行字符数，超出或格式错误时断开。 */
function readMessages(socket: Socket, limit: () => number, receive: (message: unknown) => void): void {
  let partial: string[] = []
  let size = 0
  socket.setEncoding('utf8')
  socket.on('data', (data: string) => {
    const pieces = data.split('\n')
    for (const [index, piece] of pieces.entries()) {
      size += piece.length
      if (size > limit()) { socket.destroy(); return }
      partial.push(piece)
      if (index === pieces.length - 1) return
      const line = partial.join('')
      partial = []
      size = 0
      let message: unknown
      try { message = JSON.parse(line) }
      catch (_malformed) { socket.destroy(); return }
      receive(message)
      if (socket.destroyed) return
    }
  })
}

/** 一次移交：监听端点、一次性密钥和等待期限。 */
class Offer {
  readonly id = randomBytes(16).toString('hex')
  readonly token = randomBytes(32).toString('hex')
  /** Main 已保存端点并确认移交；此前断开仍表示应用退出。 */
  committed = false
  private readonly server: Server
  private readonly waiting = new Set<Socket>()
  private readonly parentGone = Promise.withResolvers<void>()
  private lease: NodeJS.Timeout | undefined
  private closed = false
  /** 固定使用 /tmp：安装器启动的新 Main 可能有不同的 TMPDIR，且套接字路径长度有限。 */
  private readonly directory = process.platform === 'win32' ? undefined : `/tmp/dsh-keeper-${this.id}`
  private ownsDirectory = false
  private readonly removeDirectory = (): void => {
    if (!this.ownsDirectory || this.directory === undefined) return
    this.ownsDirectory = false
    rmSync(this.directory, { recursive: true, force: true })
  }

  constructor(
    readonly request: string, private readonly leaseMs: number,
    private readonly claimed: (socket: Socket) => (message: unknown) => void,
  ) {
    this.server = createServer((socket) => { void this.authenticate(socket) })
    this.server.maxConnections = MAX_CLAIMS
  }

  /** 创建仅当前用户可进入的目录并监听。 */
  async listen(): Promise<void> {
    if (this.directory !== undefined) {
      // 目录已存在时失败，不使用他人预先创建的目录。
      await mkdir(this.directory, { mode: 0o700 })
      this.ownsDirectory = true
      // 创建目录期间移交可能已撤回。
      if (this.closed) { this.removeDirectory(); return }
      process.once('exit', this.removeDirectory)
    }
    const path = this.directory === undefined ? `\\\\.\\pipe\\dsh-keeper-${this.id}` : `${this.directory}/bridge.sock`
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject)
      // 监听完成前撤回时不会再触发 `listening`。
      this.server.once('close', resolve)
      this.server.listen(path, () => {
        this.server.off('error', reject)
        this.server.on('error', (error) => { console.error('desktop host: keeper endpoint failed', error) })
        resolve()
      })
    })
  }

  /** 旧 Main 已断开：允许认领，并开始计时。 */
  open(expired: () => void): void {
    this.lease = setTimeout(expired, this.leaseMs)
    this.parentGone.resolve()
  }

  /** 停止监听并删除端点；已认领的连接不受影响。 */
  close(): void {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.lease)
    this.server.close()
    for (const socket of this.waiting) socket.destroy()
    process.off('exit', this.removeDirectory)
    this.removeDirectory()
  }

  private async authenticate(socket: Socket): Promise<void> {
    this.waiting.add(socket)
    socket.on('error', () => { /* `close` 随后报告断开。 */ })
    socket.once('close', () => { this.waiting.delete(socket) })
    // 旧 Main 退出前只有它能控制本进程。
    await this.parentGone.promise
    if (this.closed || socket.destroyed) return
    const timer = setTimeout(() => { socket.destroy() }, CLAIM_MS)
    socket.once('close', () => { clearTimeout(timer) })
    const challenge = randomBytes(32).toString('hex')
    let receive = (value: unknown): void => {
      const claim = claimSchema.safeParse(value)
      if (this.closed || !claim.success) { socket.destroy(); return }
      const { nonce, proof } = claim.data
      if (!timingSafeEqual(Buffer.from(proof, 'hex'), this.proof('main', challenge, nonce))) { socket.destroy(); return }
      clearTimeout(timer)
      this.waiting.delete(socket)
      socket.write(`${JSON.stringify({ type: 'accepted', proof: this.proof('keeper', challenge, nonce).toString('hex') })}\n`)
      receive = this.claimed(socket)
    }
    readMessages(socket, () => this.waiting.has(socket) ? CLAIM_CHARS : Infinity, (message) => { receive(message) })
    socket.write(`${JSON.stringify({ type: 'challenge', nonce: challenge })}\n`)
  }

  private proof(role: 'main' | 'keeper', challenge: string, nonce: string): Buffer {
    return createHmac('sha256', Buffer.from(this.token, 'hex')).update(`${role}:${this.id}:${challenge}:${nonce}`).digest()
  }
}

/**
 * 当前 Main 的消息通道。`message` 转发除移交请求以外的每条消息；`disconnect` 只触发一次，表示不会再有 Main 接替，
 * 本进程应结束保留的工作。
 */
export class KeeperBridge extends EventEmitter<{ message: [unknown]; disconnect: [] }> {
  /** 新 Main 的连接；使用 IPC 或等待接替时为空。 */
  private socket: Socket | undefined
  private offer: Offer | undefined
  private keeping = false
  private ended = false

  /** @param parent - 启动本进程的 Main；必须在它发送首条消息前构造。 */
  constructor(private readonly parent: KeeperParent) {
    super()
    parent.on('message', (message) => { this.receive(message) })
    parent.on('disconnect', () => { this.lost() })
  }

  /** 是否有 Main 能收到消息。 */
  get connected(): boolean { return this.socket === undefined ? this.parent.connected : this.socket.writable }

  /** 是否只剩保留的工作，因而可以移交。 */
  get serving(): boolean { return this.keeping }

  /** 应用已销毁、只剩保留的工作；从此接受移交请求。运行中的 Host 始终拒绝。 */
  serve(): void { this.keeping = true }

  /**
   * 向当前 Main 发送一条消息；没有 Main 时丢弃。
   * @param message - 可序列化为 JSON 的数据。
   * @param callback - 写入完成或失败后调用。
   * @returns 通道是否还能继续缓冲。
   */
  send(message: object, callback: (error: Error | null) => void): boolean {
    if (this.socket !== undefined) return this.socket.write(`${JSON.stringify(message)}\n`, (error) => { callback(error ?? null) })
    if (this.parent.connected && this.parent.send !== undefined) return this.parent.send(message, callback)
    callback(new HarnessError('desktop host: no application is connected', 'DESKTOP_KEEPER_DISCONNECTED'))
    return false
  }

  private receive(value: unknown): void {
    const parsed = requestSchema.safeParse(value)
    if (!parsed.success) { this.emit('message', value); return }
    const message = parsed.data
    if (message.type === 'keeper-detach-prepare') void this.prepare(message.request, message.leaseMs)
    else if (message.type === 'keeper-detach-commit') this.commit(message.request)
    else this.withdraw()
  }

  private async prepare(request: string, leaseMs: number): Promise<void> {
    this.withdraw()
    if (!this.keeping) { this.refuse(request, 'the application is still running'); return }
    const offer = this.offer = new Offer(request, leaseMs, socket => this.adopt(socket))
    try { await offer.listen() }
    catch (error) {
      if (this.offer === offer) this.withdraw()
      this.refuse(request, error instanceof Error ? error.message : String(error))
      return
    }
    // 等待监听期间，请求可能被撤回或 Main 已退出。
    if (this.offer !== offer) return
    this.reply({ type: 'keeper-detach-ready', request, id: offer.id, token: offer.token })
  }

  private commit(request: string): void {
    if (this.offer?.request !== request) { this.refuse(request, 'this handoff was withdrawn'); return }
    this.offer.committed = true
    this.reply({ type: 'keeper-detached', request })
  }

  private withdraw(): void {
    this.offer?.close()
    this.offer = undefined
  }

  private adopt(socket: Socket): (message: unknown) => void {
    this.withdraw()
    this.socket = socket
    socket.once('close', () => { this.lost() })
    return (message) => { this.receive(message) }
  }

  private lost(): void {
    this.socket = undefined
    if (this.offer?.committed === true) this.offer.open(() => { this.end() })
    else this.end()
  }

  private end(): void {
    this.withdraw()
    if (this.ended) return
    this.ended = true
    this.emit('disconnect')
  }

  private refuse(request: string, error: string): void { this.reply({ type: 'keeper-detach-failed', request, error }) }

  private reply(message: object): void {
    this.send(message, () => { /* 写入失败表示 Main 已退出，由断开事件处理。 */ })
  }
}
