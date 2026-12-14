import type { Logger } from "./logger"
import {
  clearActiveSession,
  readActiveSession,
  writeActiveSession,
  type ActiveSession,
  type StorageAdapter,
} from "./state"
import { stopTask, type SessionAdapter } from "./task"

/** 管理正在跑的续跑任务需要的依赖。 */
export interface ActiveTaskDeps {
  /** 会话接口。 */
  sessions: SessionAdapter
  /** 插件存储。 */
  storage: StorageAdapter
  /** 日志器。 */
  logger: Logger
}

/**
 * 记下刚开出来的任务。
 *
 * 任务存在插件存储里，监控实例重启或换人接手后还能找到要停的会话。
 *
 * @param deps 会话接口、存储与日志器。
 * @param input 会话 ID、所属额度窗口与开始时间。
 * @returns 记下的任务。
 */
export async function trackActiveTask(
  deps: ActiveTaskDeps,
  input: { sessionID: string; windowEnd: number; startedAt: number },
): Promise<ActiveSession> {
  const session: ActiveSession = {
    sessionID: input.sessionID,
    windowEnd: input.windowEnd,
    startedAt: input.startedAt,
  }
  await writeActiveSession(deps.storage, session)
  return session
}

/**
 * 读出正在跑的任务。
 *
 * @param deps 插件存储与日志器。
 * @returns 正在跑的任务；没有时返回 null。
 */
export async function loadActiveTask(deps: ActiveTaskDeps): Promise<ActiveSession | null> {
  return readActiveSession(deps.storage)
}

/**
 * 停掉正在跑的任务。
 *
 * 停掉后清掉存储里的记录，避免下次又去停同一个会话。
 *
 * @param deps 会话接口、存储与日志器。
 * @param reason 停掉的理由。
 * @returns 停掉结果。
 */
export async function stopActiveTask(
  deps: ActiveTaskDeps,
  reason: string,
): Promise<{ stopped: boolean; sessionID: string | null; reason: string }> {
  const active = await readActiveSession(deps.storage)
  if (!active) {
    return { stopped: false, sessionID: null, reason: "没有正在跑的续跑任务" }
  }
  const result = await stopTask(deps, { sessionID: active.sessionID, reason })
  await clearActiveSession(deps.storage)
  return { stopped: result.stopped, sessionID: active.sessionID, reason: result.reason }
}
