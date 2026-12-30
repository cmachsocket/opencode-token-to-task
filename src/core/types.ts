import { z } from "zod"

/** 可以存进插件存储的 JSON 值。 */
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }

/** 插件持久存储适配器。 */
export interface StorageAdapter {
  get(key: string): Promise<JsonValue | undefined>
  set(key: string, value: JsonValue): Promise<void>
  remove(key: string): Promise<void>
}

/** 模型引用：provider 与模型名，缺一不可。 */
export const modelRefSchema = z.object({
  providerID: z.string().min(1),
  id: z.string().min(1),
  variant: z.string().min(1).optional(),
})

/** 模型引用。 */
export type ModelRef = z.infer<typeof modelRefSchema>

/** 一次任务会话的通用描述。 */
export interface TaskSpec {
  /** 工作目录。 */
  directory: string
  /** 发给模型的提示词。 */
  prompt: string
  /** 会话标题。 */
  title: string
  /** 使用的 agent；不填表示用默认的。 */
  agent?: string
  /** 使用的模型；不填表示用默认的。 */
  model?: ModelRef
}

/** provider 状态等级。 */
export type ProviderLevel = "idle" | "ok" | "info" | "warning" | "error"

/** provider 在 tick/status 里返回的展示信息。 */
export interface ProviderStatusView {
  /** 状态等级。 */
  level: ProviderLevel
  /** 简短摘要。 */
  summary: string
  /** provider 自定义的结构化详情。 */
  detail?: Record<string, unknown>
  /** provider 自己记录的最近一次错误；不填表示没有。 */
  lastError?: string | null
  /** 最近一次有效检查的时间（epoch 毫秒）；不填表示没有。 */
  checkedAt?: number
}

/** 插件共享状态里的单个 provider 条目。 */
export interface ProviderStatus {
  /** 实例 ID。 */
  id: string
  /** provider 类型 ID。 */
  type: string
  /** provider 展示名。 */
  title: string
  /** 该实例是否开启。 */
  enabled: boolean
  /** 状态等级。 */
  level: ProviderLevel
  /** 摘要。 */
  summary: string
  /** 自定义详情。 */
  detail: Record<string, unknown> | null
  /** 最近一次错误。 */
  lastError: string | null
  /** 最近一次有效检查时间。 */
  lastCheckAt: number | null
  /** 正在跑的会话 ID。 */
  activeSessionID: string | null
  /** 上一次开出来的会话 ID。 */
  lastSessionID: string | null
  /** 上一次触发时间。 */
  lastTriggeredAt: number | null
  /** 上一次停手时间。 */
  lastStopAt: number | null
  /** 上一次停手理由。 */
  lastStopReason: string | null
}

/** 正在跑的续跑任务。 */
export interface ActiveTask {
  /** 会话 ID。 */
  sessionID: string
  /** 触发去重键。 */
  key: string
  /** 开始时间（epoch 毫秒）。 */
  startedAt: number
}

/** 跨实例共享的任务元信息。 */
export interface TaskMeta {
  lastSessionID: string | null
  lastTriggeredAt: number | null
  lastStopAt: number | null
  lastStopReason: string | null
}

/** 一次任务启动的结果。 */
export interface TaskResult {
  sessionID: string | null
  skipped: boolean
  reason: string
}

/** 一次停止任务的结果。 */
export interface StopResult {
  stopped: boolean
  sessionID: string | null
  reason: string
}

/** 手动触发或停止的结果。 */
export interface RunResult {
  ok: boolean
  sessionID: string | null
  message: string
}

/** 启动任务的选项。 */
export interface StartTaskOptions {
  /** 去重键；同一实例同一个键只触发一次。 */
  key?: string
  /** 忽略去重限制，强制启动。 */
  force?: boolean
  /** 写进会话元数据的附加字段。 */
  metadata?: Record<string, JsonValue>
  /** 新任务接手时是否停掉旧任务，默认 true。 */
  replaceActive?: boolean
}

/** 会话概要。 */
export interface SessionSummary {
  id: string
  title?: string
  metadata?: Record<string, unknown>
}

/** 会话最近一次执行的结果。 */
export type SessionOutcome = "succeeded" | "failed" | "interrupted"

/** 会话的当前状态。 */
export interface SessionState {
  running: boolean
  completed: boolean
  outcome?: SessionOutcome
}

/** OpenCode 宿主里一个 provider 的已解析配置摘要（可能含密钥，不能写日志或状态）。 */
export interface HostProviderInfo {
  id: string
  name: string
  activation?: string
  settings?: Record<string, unknown>
}

/** opencode 会话能力的最小接口。 */
export interface SessionAdapter {
  create(input: {
    title: string
    directory: string
    agent?: string
    model?: ModelRef
    metadata: Record<string, JsonValue>
  }): Promise<{ id: string }>
  prompt(input: { sessionID: string; text: string }): Promise<void>
  list(input: { directory: string; limit: number }): Promise<SessionSummary[]>
  interrupt(input: { sessionID: string }): Promise<void>
  get(input: { sessionID: string }): Promise<SessionState | null>
}
