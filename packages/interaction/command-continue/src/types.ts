/** 限流续跑的客户端可见状态和持久授权范围。 */

import type { Branded } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-workspace/types'

/** 一次限流提示的身份。会话重写可能复用事件序号，但不会复用此标识。 */
export type RateLimitOfferId = Branded<'RateLimitOfferId'>

/** 精确匹配提供商和模型标识；省略模型时覆盖该提供商的所有模型。 */
export interface RateLimitRule {
  /** 发起请求的供应商路由 ID。 */
  readonly provider: string
  /** 完整的模型 ID，保留 :free 等后缀。省略时匹配此供应商的所有模型。 */
  readonly model?: string
}

/** 自动继续、每次询问或不提示。 */
export type RateLimitMode = 'auto' | 'ask' | 'off'

/** 不授予自动继续权限的规则，与已保存的授权分开。 */
export interface RateLimitException extends RateLimitRule {
  /** 仅询问，或隐藏该范围的提示并停止等待。 */
  readonly mode: 'ask' | 'off'
}

/** Host 与设置界面共用的限流恢复偏好。 */
export interface RateLimitSettings {
  /** 总开关关闭时不执行任何规则。 */
  readonly autoResumeEnabled: boolean
  /** 允许自动继续的模型或供应商。 */
  readonly autoResume: RateLimitRule[]
  /** 模型或供应商的手动例外。 */
  readonly rateLimitExceptions: RateLimitException[]
}

/** 当前 Host 上可授权的一次限流续跑，不含错误内容、请求标识或凭据。 */
export interface RateLimitOffer {
  readonly id: RateLimitOfferId
  /** 失败轮次的 turn/end 事件序号。 */
  readonly seq: number
  readonly provider: string
  readonly model: string
  /** 服务商允许重试的 Unix 毫秒时间。 */
  readonly resetAt: number
  /** 仅本次是否已获授权，不随后续偏好变更。 */
  readonly enabled: boolean
}

declare module '@deepseek-ai/dsh-workspace/types' {
  interface SessionActivityKindMap {
    /** 等待服务商限流结束后继续的已授权轮次。 */
    'rate-limit-resume': true
  }
}
