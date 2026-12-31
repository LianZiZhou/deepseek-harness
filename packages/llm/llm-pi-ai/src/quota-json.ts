/** 限额响应只含小型 JSON。限制读取字节，超出时不保留部分结果。 */
const MAX_QUOTA_BYTES = 64 * 1024

/**
 * 读取限额接口响应或模型错误的副本，不消费 SDK 持有的原始错误。
 * @param response - 调用方交出的响应。
 * @returns 有效的限额数据；正文过长、损坏或无法读取时为空。
 */
export async function readQuotaJson(response: Response): Promise<unknown> {
  if (Number(response.headers.get('content-length')) > MAX_QUOTA_BYTES) {
    void response.body?.cancel().catch(() => undefined)
    return undefined
  }
  let remaining = MAX_QUOTA_BYTES
  const body = response.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      remaining -= chunk.byteLength
      if (remaining < 0) controller.terminate()
      else controller.enqueue(chunk)
    },
  }))
  const value: unknown = await new Response(body).json().catch(() => undefined)
  return remaining < 0 ? undefined : value
}
