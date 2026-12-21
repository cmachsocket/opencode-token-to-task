import { mkdirSync } from "node:fs"
import type { Logger } from "../logger"
import type { TaskController } from "./provider"
import {
  clearActiveTask,
  readActiveTask,
  readLastKey,
  readTaskMeta,
  writeActiveTask,
  writeLastKey,
  writeTaskMeta,
} from "./storage"
import type {
  ActiveTask,
  JsonValue,
  SessionAdapter,
  SessionState,
  SessionSummary,
  StartTaskOptions,
  StopResult,
  TaskMeta,
  TaskResult,
  TaskSpec,
} from "./types"

/** 写进会话元数据里的标记，插件靠它认出自己开的会话。 */
export const SESSION_MARKER = "token-task"

/** 标记里的内容。 */
interface TaskMarker {
  instanceId?: string
  key?: string
  startedAt?: number
  /** 旧版 MiniMax provider 的窗口字段。 */
  windowEnd?: number
}

/** 任务控制器需要的依赖。 */
export interface SessionTaskControllerOptions {
  instanceId: string
  storage: Parameters<typeof readActiveTask>[0]
  sessions: SessionAdapter
  logger: Logger
  now?: () => number
}

/** 解析会话元数据里的任务标记。 */
function readMarker(metadata: Record<string, unknown> | undefined): TaskMarker | null {
  if (!metadata) return null
  const marker = metadata[SESSION_MARKER]
  if (!marker || typeof marker !== "object" || Array.isArray(marker)) return null
  return marker as TaskMarker
}

/** 判断标记是否属于本实例的某个去重键。 */
function markerMatches(marker: TaskMarker | null, instanceId: string, key: string): boolean {
  if (!marker) return false
  if (marker.instanceId === instanceId && marker.key === key) return true
  // 兼容旧版本写进会话里的 windowEnd 标记。
  if (
    instanceId === "minimax" &&
    typeof marker.windowEnd === "number" &&
    String(marker.windowEnd) === key
  ) {
    return true
  }
  return false
}

/**
 * 通用的会话任务控制器。
 *
 * 负责新建会话、发提示词、记录正在跑的任务、按去重键跳过重复触发、
 * 以及停掉任务；不包含任何具体 provider 的业务判断。
 */
export class SessionTaskController implements TaskController {
  private readonly instanceId: string
  private readonly storage: SessionTaskControllerOptions["storage"]
  private readonly sessions: SessionAdapter
  private readonly logger: Logger
  private readonly now: () => number

  constructor(options: SessionTaskControllerOptions) {
    this.instanceId = options.instanceId
    this.storage = options.storage
    this.sessions = options.sessions
    this.logger = options.logger
    this.now = options.now ?? Date.now
  }

  async active(): Promise<ActiveTask | null> {
    return readActiveTask(this.storage, this.instanceId)
  }

  async state(sessionID?: string): Promise<SessionState | null> {
    let id = sessionID
    if (!id) {
      const active = await this.active()
      id = active?.sessionID
    }
    if (!id) return null
    try {
      return await this.sessions.get({ sessionID: id })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.logger.warn("读取任务状态失败", { sessionID: id, error: message })
      return null
    }
  }

  async meta(): Promise<TaskMeta> {
    return readTaskMeta(this.storage, this.instanceId)
  }

  private async findTriggeredSession(
    directory: string,
    key: string,
  ): Promise<SessionSummary | null> {
    let list: SessionSummary[]
    try {
      list = await this.sessions.list({ directory, limit: 50 })
    } catch {
      return null
    }
    for (const session of list) {
      if (markerMatches(readMarker(session.metadata), this.instanceId, key)) return session
    }
    return null
  }

  async start(spec: TaskSpec, options: StartTaskOptions = {}): Promise<TaskResult> {
    const key = options.key ?? ""
    const force = options.force === true
    if (!force && key) {
      const existing = await this.findTriggeredSession(spec.directory, key)
      if (existing) {
        this.logger.info("本轮已经开过会话，跳过", { sessionID: existing.id })
        return { sessionID: existing.id, skipped: true, reason: "本轮已经触发过" }
      }
      const lastKey = await readLastKey(this.storage, this.instanceId)
      if (lastKey === key) {
        this.logger.info("本轮已经触发过，跳过")
        return { sessionID: null, skipped: true, reason: "本轮已经触发过" }
      }
    }

    const now = this.now()
    const previous = await this.active()
    mkdirSync(spec.directory, { recursive: true, mode: 0o700 })
    const marker: Record<string, JsonValue> = {
      [SESSION_MARKER]: {
        instanceId: this.instanceId,
        key,
        startedAt: now,
        ...(options.metadata ?? {}),
      },
    }
    const session = await this.sessions.create({
      title: spec.title,
      directory: spec.directory,
      ...(spec.agent ? { agent: spec.agent } : {}),
      ...(spec.model ? { model: spec.model } : {}),
      metadata: marker,
    })
    await this.sessions.prompt({ sessionID: session.id, text: spec.prompt })

    if (options.replaceActive !== false && previous && previous.sessionID !== session.id) {
      await this.interruptPrevious(previous.sessionID)
    }

    if (key) await writeLastKey(this.storage, this.instanceId, key)
    await writeActiveTask(this.storage, this.instanceId, {
      sessionID: session.id,
      key,
      startedAt: now,
    })
    const meta = await this.meta()
    await writeTaskMeta(this.storage, this.instanceId, {
      ...meta,
      lastSessionID: session.id,
      lastTriggeredAt: now,
    })
    this.logger.info("续跑任务已启动", { sessionID: session.id, directory: spec.directory })
    return { sessionID: session.id, skipped: false, reason: "续跑任务已启动" }
  }

  private async interruptPrevious(sessionID: string): Promise<void> {
    try {
      await this.sessions.interrupt({ sessionID })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.logger.warn("停掉旧任务失败", { sessionID, error: message })
      return
    }
    const meta = await this.meta()
    await writeTaskMeta(this.storage, this.instanceId, {
      ...meta,
      lastStopAt: this.now(),
      lastStopReason: "被新的续跑任务接手",
    })
    this.logger.info("续跑任务已停掉", { sessionID, reason: "被新的续跑任务接手" })
  }

  async stop(reason: string): Promise<StopResult> {
    const active = await this.active()
    if (!active) {
      return { stopped: false, sessionID: null, reason: "没有正在跑的任务" }
    }
    let stopped = true
    let actualReason = reason
    try {
      await this.sessions.interrupt({ sessionID: active.sessionID })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.logger.warn("停掉任务失败", { sessionID: active.sessionID, error: message })
      stopped = false
      actualReason = `停掉任务失败：${message}`
    }
    if (stopped) {
      this.logger.info("续跑任务已停掉", { sessionID: active.sessionID, reason })
    }
    await clearActiveTask(this.storage, this.instanceId)
    const meta = await this.meta()
    await writeTaskMeta(this.storage, this.instanceId, {
      ...meta,
      lastStopAt: this.now(),
      lastStopReason: actualReason,
    })
    return { stopped, sessionID: active.sessionID, reason: actualReason }
  }

  async forget(): Promise<void> {
    await clearActiveTask(this.storage, this.instanceId)
  }
}
