import type { ProviderStateStore } from "./provider"
import { statusSchema, type StatusReport } from "./status"
import type { ActiveTask, JsonValue, StorageAdapter, TaskMeta } from "./types"

export type { JsonValue, StorageAdapter }

/** 全局键前缀。 */
const PREFIX = "token-to-task"

/** 核心使用的存储键。 */
export const STORAGE_KEYS = {
  /** 全局开关状态。 */
  enabled: `${PREFIX}/enabled`,
  /** 共享状态：由持有锁的实例写入，其它实例和 TUI 读取。 */
  status: `${PREFIX}/status`,
} as const

/** 按 provider 实例隔离的键前缀。 */
function providerKey(instanceId: string, suffix: string): string {
  return `${PREFIX}/provider/${encodeURIComponent(instanceId)}/${suffix}`
}

/** 读全局开关；没记录过返回 undefined。 */
export async function readEnabled(storage: StorageAdapter): Promise<boolean | undefined> {
  const value = await storage.get(STORAGE_KEYS.enabled)
  return typeof value === "boolean" ? value : undefined
}

/** 写全局开关。 */
export async function writeEnabled(storage: StorageAdapter, enabled: boolean): Promise<void> {
  await storage.set(STORAGE_KEYS.enabled, enabled)
}

/** 读某个 provider 的开关；没记录过返回 undefined。 */
export async function readProviderEnabled(
  storage: StorageAdapter,
  instanceId: string,
): Promise<boolean | undefined> {
  const value = await storage.get(providerKey(instanceId, "enabled"))
  return typeof value === "boolean" ? value : undefined
}

/** 写某个 provider 的开关。 */
export async function writeProviderEnabled(
  storage: StorageAdapter,
  instanceId: string,
  enabled: boolean,
): Promise<void> {
  await storage.set(providerKey(instanceId, "enabled"), enabled)
}

/** 创建一个按 provider 实例隔离的 KV 存储。 */
export function createProviderState(
  storage: StorageAdapter,
  instanceId: string,
): ProviderStateStore {
  return {
    get: (key) => storage.get(providerKey(instanceId, `kv/${key}`)),
    set: (key, value) => storage.set(providerKey(instanceId, `kv/${key}`), value),
    remove: (key) => storage.remove(providerKey(instanceId, `kv/${key}`)),
  }
}

/** 读当前正在跑的任务；没有时返回 null。 */
export async function readActiveTask(
  storage: StorageAdapter,
  instanceId: string,
): Promise<ActiveTask | null> {
  const key = providerKey(instanceId, "active")
  const value = await storage.get(key)
  const parsed = parseActive(value)
  if (parsed) return parsed
  if (instanceId === "minimax") {
    // 兼容旧版本写在通用键里的活动任务。
    const legacy = parseActive(await storage.get(`${PREFIX}/active-session`))
    if (legacy) return legacy
  }
  return null
}

/** 写当前正在跑的任务。 */
export async function writeActiveTask(
  storage: StorageAdapter,
  instanceId: string,
  task: ActiveTask,
): Promise<void> {
  await storage.set(providerKey(instanceId, "active"), task as unknown as JsonValue)
}

/** 清掉当前正在跑的任务。 */
export async function clearActiveTask(storage: StorageAdapter, instanceId: string): Promise<void> {
  await storage.remove(providerKey(instanceId, "active"))
  if (instanceId === "minimax") {
    await storage.remove(`${PREFIX}/active-session`)
  }
}

function parseActive(value: unknown): ActiveTask | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const sessionID = typeof record.sessionID === "string" ? record.sessionID : ""
  if (!sessionID) return null
  const startedAt = typeof record.startedAt === "number" ? record.startedAt : 0
  if (typeof record.key === "string") {
    return { sessionID, key: record.key, startedAt }
  }
  // 旧格式用 windowEnd 作为去重键。
  const windowEnd = typeof record.windowEnd === "number" ? record.windowEnd : 0
  return { sessionID, key: String(windowEnd), startedAt }
}

/** 读上一条去重键；没记录过返回 null。 */
export async function readLastKey(
  storage: StorageAdapter,
  instanceId: string,
): Promise<string | null> {
  const value = await storage.get(providerKey(instanceId, "last-key"))
  return typeof value === "string" ? value : null
}

/** 写下一条去重键。 */
export async function writeLastKey(
  storage: StorageAdapter,
  instanceId: string,
  key: string,
): Promise<void> {
  await storage.set(providerKey(instanceId, "last-key"), key)
}

/** 任务元信息默认值。 */
function emptyTaskMeta(): TaskMeta {
  return {
    lastSessionID: null,
    lastTriggeredAt: null,
    lastStopAt: null,
    lastStopReason: null,
  }
}

/** 读任务元信息。 */
export async function readTaskMeta(storage: StorageAdapter, instanceId: string): Promise<TaskMeta> {
  const value = await storage.get(providerKey(instanceId, "meta"))
  const meta = emptyTaskMeta()
  if (!value || typeof value !== "object" || Array.isArray(value)) return meta
  const record = value as Record<string, unknown>
  meta.lastSessionID = typeof record.lastSessionID === "string" ? record.lastSessionID : null
  meta.lastTriggeredAt = typeof record.lastTriggeredAt === "number" ? record.lastTriggeredAt : null
  meta.lastStopAt = typeof record.lastStopAt === "number" ? record.lastStopAt : null
  meta.lastStopReason = typeof record.lastStopReason === "string" ? record.lastStopReason : null
  return meta
}

/** 写任务元信息。 */
export async function writeTaskMeta(
  storage: StorageAdapter,
  instanceId: string,
  meta: TaskMeta,
): Promise<void> {
  await storage.set(providerKey(instanceId, "meta"), meta as unknown as JsonValue)
}

/** 读共享状态；没有或格式不对时返回 null。 */
export async function readSharedStatus(storage: StorageAdapter): Promise<StatusReport | null> {
  const value = await storage.get(STORAGE_KEYS.status)
  const parsed = statusSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

/** 写共享状态。 */
export async function writeSharedStatus(
  storage: StorageAdapter,
  status: StatusReport,
): Promise<void> {
  await storage.set(STORAGE_KEYS.status, status as unknown as JsonValue)
}
