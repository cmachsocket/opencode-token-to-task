import type { QuotaPayload } from "./status"

/** 可以存进插件存储的 JSON 值。 */
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }

/**
 * 插件存储的最小接口。
 *
 * opencode 的 `ctx.storage` 满足这个接口，测试里用内存实现即可。
 */
export interface StorageAdapter {
  get(key: string): Promise<JsonValue | undefined>
  set(key: string, value: JsonValue): Promise<void>
  remove(key: string): Promise<void>
}

/** 插件在存储里用的键：都带前缀，避免和其它插件撞车。 */
export const STORAGE_KEYS = {
  /** 开关状态。 */
  enabled: "token-to-task/enabled",
  /** 上一次触发时的额度窗口结束时间。 */
  lastWindow: "token-to-task/last-window",
  /** 正在跑的续跑任务。 */
  activeSession: "token-to-task/active-session",
  /** 共享状态：额度快照、上次触发结果等。 */
  status: "token-to-task/status",
} as const

/**
 * 正在跑的续跑任务。
 *
 * 存在插件存储里，监控实例重启或换人接手后还能找到要停的会话。
 */
export interface ActiveSession {
  /** 会话 ID。 */
  sessionID: string
  /** 触发时的额度窗口结束时间（epoch 毫秒）。 */
  windowEnd: number
  /** 触发时间（epoch 毫秒）。 */
  startedAt: number
}

/**
 * 共享状态。
 *
 * 监控只在一个实例里跑，但状态要能被所有实例和 TUI 读到，
 * 所以由监控实例写进存储，其它地方直接读。
 */
export interface SharedStatus {
  /** 最近一次额度快照。 */
  snapshot: QuotaPayload | null
  /** 最近一次错误。 */
  lastError: string | null
  /** 上一次触发的时间。 */
  lastTriggeredAt: number | null
  /** 上一次开出来的会话 ID。 */
  lastSessionID: string | null
  /** 正在跑的会话 ID。 */
  activeSessionID: string | null
  /** 上一次停掉任务的时间。 */
  lastStopAt: number | null
  /** 上一次停掉任务的理由。 */
  lastStopReason: string | null
  /** 上一次触发时的额度窗口结束时间。 */
  lastTriggeredWindowEnd: number | null
  /** 最近一次查询额度的时间。 */
  lastCheckAt: number | null
  /** 监控是否正在跑。 */
  monitoring: boolean
  /** 监控持有者的标识。 */
  owner: string
  /** 状态写入时间。 */
  updatedAt: number
}

/**
 * 读开关状态。
 *
 * @param storage 插件存储。
 * @returns 没记录过时返回 undefined，表示"还没设置过"。
 */
export async function readEnabled(storage: StorageAdapter): Promise<boolean | undefined> {
  const value = await storage.get(STORAGE_KEYS.enabled)
  return typeof value === "boolean" ? value : undefined
}

/**
 * 写开关状态。
 *
 * @param storage 插件存储。
 * @param enabled 新的开关状态。
 */
export async function writeEnabled(storage: StorageAdapter, enabled: boolean): Promise<void> {
  await storage.set(STORAGE_KEYS.enabled, enabled)
}

/**
 * 读上一次触发时的额度窗口结束时间。
 *
 * @param storage 插件存储。
 * @returns epoch 毫秒；没触发过时返回 null。
 */
export async function readLastWindow(storage: StorageAdapter): Promise<number | null> {
  const value = await storage.get(STORAGE_KEYS.lastWindow)
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

/**
 * 写上一次触发时的额度窗口结束时间。
 *
 * @param storage 插件存储。
 * @param windowEnd 额度窗口结束时间（epoch 毫秒）。
 */
export async function writeLastWindow(storage: StorageAdapter, windowEnd: number): Promise<void> {
  await storage.set(STORAGE_KEYS.lastWindow, windowEnd)
}

/**
 * 读正在跑的续跑任务。
 *
 * @param storage 插件存储。
 * @returns 正在跑的任务；没有时返回 null。
 */
export async function readActiveSession(storage: StorageAdapter): Promise<ActiveSession | null> {
  const value = await storage.get(STORAGE_KEYS.activeSession)
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const record = value as Record<string, JsonValue>
  const sessionID = typeof record.sessionID === "string" ? record.sessionID : ""
  if (!sessionID) return null
  return {
    sessionID,
    windowEnd: typeof record.windowEnd === "number" ? record.windowEnd : 0,
    startedAt: typeof record.startedAt === "number" ? record.startedAt : 0,
  }
}

/**
 * 写正在跑的续跑任务。
 *
 * @param storage 插件存储。
 * @param session 任务信息。
 */
export async function writeActiveSession(
  storage: StorageAdapter,
  session: ActiveSession,
): Promise<void> {
  await storage.set(STORAGE_KEYS.activeSession, session as unknown as JsonValue)
}

/**
 * 清掉正在跑的续跑任务。
 *
 * @param storage 插件存储。
 */
export async function clearActiveSession(storage: StorageAdapter): Promise<void> {
  await storage.remove(STORAGE_KEYS.activeSession)
}

/**
 * 读共享状态。
 *
 * @param storage 插件存储。
 * @returns 共享状态；没有记录过时返回 null。
 */
export async function readSharedStatus(storage: StorageAdapter): Promise<SharedStatus | null> {
  const value = await storage.get(STORAGE_KEYS.status)
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const record = value as Record<string, JsonValue>
  return {
    snapshot: (record.snapshot ?? null) as QuotaPayload | null,
    lastError: typeof record.lastError === "string" ? record.lastError : null,
    lastTriggeredAt: typeof record.lastTriggeredAt === "number" ? record.lastTriggeredAt : null,
    lastSessionID: typeof record.lastSessionID === "string" ? record.lastSessionID : null,
    activeSessionID: typeof record.activeSessionID === "string" ? record.activeSessionID : null,
    lastStopAt: typeof record.lastStopAt === "number" ? record.lastStopAt : null,
    lastStopReason: typeof record.lastStopReason === "string" ? record.lastStopReason : null,
    lastTriggeredWindowEnd:
      typeof record.lastTriggeredWindowEnd === "number" ? record.lastTriggeredWindowEnd : null,
    lastCheckAt: typeof record.lastCheckAt === "number" ? record.lastCheckAt : null,
    monitoring: record.monitoring === true,
    owner: typeof record.owner === "string" ? record.owner : "",
    updatedAt: typeof record.updatedAt === "number" ? record.updatedAt : 0,
  }
}

/**
 * 写共享状态。
 *
 * @param storage 插件存储。
 * @param status 共享状态。
 */
export async function writeSharedStatus(
  storage: StorageAdapter,
  status: SharedStatus,
): Promise<void> {
  await storage.set(STORAGE_KEYS.status, status as unknown as JsonValue)
}
