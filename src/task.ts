import { mkdirSync } from "node:fs"
import type { ModelRef } from "./config"
import type { Logger } from "./logger"
import { readLastWindow, writeLastWindow, type JsonValue, type StorageAdapter } from "./state"

/** 会话概要：从会话列表里挑出需要的字段。 */
export interface SessionSummary {
  /** 会话 ID。 */
  id: string
  /** 会话标题。 */
  title?: string
  /** 会话元数据。 */
  metadata?: Record<string, unknown>
}

/** 会话最近一次执行的结果。 */
export type SessionOutcome = "succeeded" | "failed" | "interrupted"

/** 会话的当前状态。 */
export interface SessionState {
  /** 是否正在执行。 */
  running: boolean
  /** 是否至少完成过一轮（有过执行结果或空闲时间）。 */
  completed: boolean
  /** 最近一次执行的结果。 */
  outcome?: SessionOutcome
}

/** opencode 会话能力的最小接口。 */
export interface SessionAdapter {
  /** 新建一个会话。 */
  create(input: {
    title: string
    directory: string
    agent?: string
    model?: ModelRef
    metadata: Record<string, JsonValue>
  }): Promise<{ id: string }>
  /** 给会话发一条消息。 */
  prompt(input: { sessionID: string; text: string }): Promise<void>
  /** 列出某个目录下的会话。 */
  list(input: { directory: string; limit: number }): Promise<SessionSummary[]>
  /** 停掉一个正在跑的会话。 */
  interrupt(input: { sessionID: string }): Promise<void>
  /** 读取会话状态；会话不存在时返回 null。 */
  get(input: { sessionID: string }): Promise<SessionState | null>
}

/** 写进会话元数据里的标记，插件靠它认出自己开的会话。 */
export const SESSION_MARKER = "token-task"

/** 一次续跑任务的请求。 */
export interface TaskRequest {
  /** 工作目录。 */
  directory: string
  /** 发给模型的提示词。 */
  prompt: string
  /** 会话标题。 */
  title: string
  /** 使用的 agent；空表示用默认的。 */
  agent?: string
  /** 使用的模型；不填表示用默认的。 */
  model?: ModelRef
  /** 本轮额度窗口的结束时间（epoch 毫秒）。 */
  windowEnd: number
  /** 触发时额度还剩多少毫秒。 */
  remainingMs: number
  /** 忽略"本轮已经触发过"的限制，强制再跑一次。 */
  force?: boolean
  /** 取当前时间用。 */
  now?: () => number
}

/** 一次续跑任务的结果。 */
export interface TaskResult {
  /** 新建的会话 ID；被跳过时为 null。 */
  sessionID: string | null
  /** 是否因为已经触发过而跳过。 */
  skipped: boolean
  /** 结果说明。 */
  reason: string
}

/** 任务执行需要的依赖。 */
export interface TaskDeps {
  /** 会话接口。 */
  sessions: SessionAdapter
  /** 插件存储：记下已经触发过的窗口。 */
  storage: StorageAdapter
  /** 日志器。 */
  logger: Logger
}

/** 从会话元数据里读出插件的标记。 */
function readMarker(metadata: Record<string, unknown> | undefined): { windowEnd?: number } | null {
  if (!metadata) return null
  const marker = metadata[SESSION_MARKER]
  if (!marker || typeof marker !== "object" || Array.isArray(marker)) return null
  const record = marker as Record<string, unknown>
  return typeof record.windowEnd === "number" ? { windowEnd: record.windowEnd } : {}
}

/**
 * 找出这一轮额度窗口里已经开过的会话。
 *
 * 存储里的标记可能因为换机器、换目录而丢，
 * 再扫一遍会话列表才能保证同一个窗口不会重复开跑。
 *
 * @param sessions 会话接口。
 * @param directory 工作目录。
 * @param windowEnd 额度窗口结束时间。
 * @returns 命中的会话；没有时返回 null。
 */
export async function findTriggeredSession(
  sessions: SessionAdapter,
  directory: string,
  windowEnd: number,
): Promise<SessionSummary | null> {
  let list: SessionSummary[]
  try {
    list = await sessions.list({ directory, limit: 50 })
  } catch {
    // 列不出来不算失败：标记没找到就当没触发过。
    return null
  }
  for (const session of list) {
    const marker = readMarker(session.metadata)
    if (marker?.windowEnd === windowEnd) return session
  }
  return null
}

/**
 * 跑一次续跑任务。
 *
 * 流程：确认本轮窗口没跑过、新建会话、发提示词、记下窗口。
 *
 * @param deps 会话接口、存储与日志器。
 * @param request 任务参数。
 * @returns 任务结果。
 */
export async function runTask(deps: TaskDeps, request: TaskRequest): Promise<TaskResult> {
  const now = request.now ?? Date.now
  const forced = request.force === true

  if (!forced) {
    const existing = await findTriggeredSession(deps.sessions, request.directory, request.windowEnd)
    if (existing) {
      deps.logger.info("本轮额度窗口已经开过会话，跳过", { sessionID: existing.id })
      return { sessionID: existing.id, skipped: true, reason: "本轮额度窗口已经触发过" }
    }
    const lastWindow = await readLastWindow(deps.storage)
    if (lastWindow === request.windowEnd) {
      deps.logger.info("本轮额度窗口已经触发过，跳过")
      return { sessionID: null, skipped: true, reason: "本轮额度窗口已经触发过" }
    }
  }

  mkdirSync(request.directory, { recursive: true, mode: 0o700 })

  const session = await deps.sessions.create({
    title: request.title,
    directory: request.directory,
    ...(request.agent ? { agent: request.agent } : {}),
    ...(request.model ? { model: request.model } : {}),
    metadata: {
      [SESSION_MARKER]: {
        windowEnd: request.windowEnd,
        remainingMs: request.remainingMs,
        triggeredAt: now(),
      },
    },
  })

  await deps.sessions.prompt({ sessionID: session.id, text: request.prompt })
  await writeLastWindow(deps.storage, request.windowEnd)
  deps.logger.info("续跑任务已启动", { sessionID: session.id, directory: request.directory })
  return { sessionID: session.id, skipped: false, reason: "续跑任务已启动" }
}

/** 停掉一次任务的请求。 */
export interface StopTaskRequest {
  /** 要停掉的会话 ID。 */
  sessionID: string
  /** 停掉的理由。 */
  reason: string
}

/** 停掉任务的结果。 */
export interface StopTaskResult {
  /** 是否确实停掉了。 */
  stopped: boolean
  /** 结果说明。 */
  reason: string
}

/**
 * 停掉正在跑的续跑任务。
 *
 * 额度用完或快用完时调用，避免任务继续消耗额度、和切换模型的插件抢同一份额度。
 *
 * @param deps 会话接口、存储与日志器。
 * @param request 会话 ID 与理由。
 * @returns 停掉结果。
 */
export async function stopTask(deps: TaskDeps, request: StopTaskRequest): Promise<StopTaskResult> {
  try {
    await deps.sessions.interrupt({ sessionID: request.sessionID })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    deps.logger.warn("停掉任务失败", { sessionID: request.sessionID, error: message })
    return { stopped: false, reason: `停掉任务失败：${message}` }
  }
  deps.logger.info("续跑任务已停掉", { sessionID: request.sessionID, reason: request.reason })
  return { stopped: true, reason: request.reason }
}
