import type { z } from "zod"
import type { Logger } from "../logger"
import type {
  ActiveTask,
  HostProviderInfo,
  JsonValue,
  ProviderStatusView,
  RunResult,
  SessionState,
  StartTaskOptions,
  StopResult,
  TaskMeta,
  TaskResult,
  TaskSpec,
} from "./types"

export type {
  ActiveTask,
  JsonValue,
  ProviderLevel,
  ProviderStatus,
  ProviderStatusView,
  RunResult,
  SessionState,
  StopResult,
  TaskMeta,
  TaskResult,
  TaskSpec,
} from "./types"

/** 按 provider 实例隔离的持久 KV 存储。 */
export interface ProviderStateStore {
  get(key: string): Promise<JsonValue | undefined>
  set(key: string, value: JsonValue): Promise<void>
  remove(key: string): Promise<void>
}

/** provider 可用的通用会话任务控制。 */
export interface TaskController {
  /** 读当前跟踪的任务。 */
  active(): Promise<ActiveTask | null>
  /** 读某个会话（缺省为当前任务）的状态。 */
  state(sessionID?: string): Promise<SessionState | null>
  /** 读任务元信息。 */
  meta(): Promise<TaskMeta>
  /** 启动一个任务会话。 */
  start(spec: TaskSpec, options?: StartTaskOptions): Promise<TaskResult>
  /** 停掉当前任务。 */
  stop(reason: string): Promise<StopResult>
  /** 清掉当前任务记录，不打断会话。 */
  forget(): Promise<void>
}

/** provider 运行时拿到的上下文。 */
export interface ProviderContext<TOptions = unknown> {
  /** 实例 ID。 */
  instanceId: string
  /** provider 展示名。 */
  title: string
  /** 已校验的 provider 选项。 */
  options: TOptions
  /** 归一化后的任务描述。 */
  task: TaskSpec
  logger: Logger
  state: ProviderStateStore
  tasks: TaskController
  now(): number
  signal: AbortSignal
  /** 读取 OpenCode 宿主里已解析的 provider 配置（含密钥，不要写日志）。 */
  listHostProviders(): Promise<HostProviderInfo[]>
  /** 更新本实例的状态视图。 */
  setStatus(view: ProviderStatusView): void
}

/** provider tick 返回的调度提示。 */
export interface ProviderTickResult {
  /** 距离下一次 tick 的毫秒数；不填用核心基础间隔。 */
  nextDelayMs?: number
}

/** provider 实例。 */
export interface ProviderInstance<TOptions = unknown> {
  /** 核心调度入口；由 provider 自己决定轮询、触发时机和触发机制。 */
  tick(
    ctx: ProviderContext<TOptions>,
  ): Promise<void | ProviderTickResult> | void | ProviderTickResult
  /** 手动触发；缺省时核心直接按 task 配置启动会话。 */
  runNow?(ctx: ProviderContext<TOptions>): Promise<RunResult> | RunResult
  /** 手动停止；缺省时核心停掉当前任务。 */
  stop?(ctx: ProviderContext<TOptions>): Promise<RunResult> | RunResult
  /** 状态视图；不实现时用 ctx.setStatus 设置的结果。 */
  status?(ctx: ProviderContext<TOptions>): Promise<ProviderStatusView> | ProviderStatusView
  dispose?(): Promise<void> | void
}

/** provider 定义。 */
export interface ProviderDefinition<TOptions = unknown> {
  /** 类型 ID。 */
  id: string
  /** 展示名。 */
  title: string
  /** 选项校验 schema；默认值放在 schema 字段里。 */
  optionsSchema: z.ZodType<TOptions>
  /** 创建实例。 */
  create(ctx: ProviderContext<TOptions>): ProviderInstance<TOptions>
}

/** 类型擦除后的 provider 实例，供核心运行时使用。 */
export interface ErasedProviderInstance {
  tick(ctx: ProviderContext): Promise<void | ProviderTickResult> | void | ProviderTickResult
  runNow?(ctx: ProviderContext): Promise<RunResult> | RunResult
  stop?(ctx: ProviderContext): Promise<RunResult> | RunResult
  status?(ctx: ProviderContext): Promise<ProviderStatusView> | ProviderStatusView
  dispose?(): Promise<void> | void
}

/** 类型擦除后的 provider，供注册表和运行时使用。 */
export interface ErasedProvider {
  id: string
  title: string
  parseOptions(raw: unknown, logger: Logger, label: string): unknown
  create(ctx: ProviderContext): ErasedProviderInstance
}

/** 定义 provider 的辅助函数，只做类型收敛。 */
export function defineProvider<TOptions>(
  definition: ProviderDefinition<TOptions>,
): ProviderDefinition<TOptions> {
  return definition
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function objectShape(schema: z.ZodType): Record<string, z.ZodType> | undefined {
  const shape = (schema as unknown as { shape?: unknown }).shape
  if (!shape || typeof shape !== "object") return undefined
  return shape as Record<string, z.ZodType>
}

/**
 * 用 provider 的 schema 校验选项。
 *
 * 未知键只警告；对象 schema 会逐字段校验，坏字段回退默认值。
 */
export function parseProviderOptions(
  schema: z.ZodType,
  raw: unknown,
  logger: Logger,
  label: string,
): unknown {
  const defaults = schema.safeParse({})
  const fallback = defaults.success ? defaults.data : raw
  if (raw === undefined || raw === null) return fallback
  if (!isPlainObject(raw)) {
    logger.warn(`忽略 ${label}：不是对象`)
    return fallback
  }
  const shape = objectShape(schema)
  if (shape) {
    const merged: Record<string, unknown> = isPlainObject(
      defaults.success ? defaults.data : undefined,
    )
      ? { ...(defaults.success ? (defaults.data as Record<string, unknown>) : {}) }
      : {}
    for (const [key, value] of Object.entries(raw)) {
      const field = shape[key]
      if (!field) {
        logger.warn(`忽略 ${label}.${key}：未知配置项`)
        continue
      }
      const parsed = field.safeParse(value)
      if (!parsed.success) {
        logger.warn(
          `忽略无效配置项：${label}.${key}（${parsed.error.issues[0]?.message ?? "校验失败"}）`,
        )
        continue
      }
      merged[key] = parsed.data
    }
    const full = schema.safeParse(merged)
    if (full.success) return full.data
    logger.warn(`配置校验失败：${label}（${full.error.issues[0]?.message ?? "校验失败"}）`)
    return fallback
  }
  const parsed = schema.safeParse(raw)
  if (parsed.success) return parsed.data
  logger.warn(`忽略 ${label}：${parsed.error.issues[0]?.message ?? "校验失败"}`)
  return fallback
}

/**
 * 把泛型 provider 定义收敛成类型擦除的适配器。
 *
 * 选项 schema 校验与上下文 options 转换都在这里完成，核心不需要知道具体类型。
 */
export function adaptProvider<TOptions>(definition: ProviderDefinition<TOptions>): ErasedProvider {
  return {
    id: definition.id,
    title: definition.title,
    parseOptions: (raw, logger, label) =>
      parseProviderOptions(definition.optionsSchema, raw, logger, label),
    create: (ctx) => {
      const typedCtx: ProviderContext<TOptions> = { ...ctx, options: ctx.options as TOptions }
      const instance = definition.create(typedCtx)
      const wrap = (inner: ProviderContext): ProviderContext<TOptions> => ({
        ...inner,
        options: inner.options as TOptions,
      })
      return {
        tick: (inner) => instance.tick(wrap(inner)),
        ...(instance.runNow ? { runNow: (inner) => instance.runNow!(wrap(inner)) } : {}),
        ...(instance.stop ? { stop: (inner) => instance.stop!(wrap(inner)) } : {}),
        ...(instance.status ? { status: (inner) => instance.status!(wrap(inner)) } : {}),
        ...(instance.dispose ? { dispose: () => instance.dispose!() } : {}),
      }
    },
  }
}
