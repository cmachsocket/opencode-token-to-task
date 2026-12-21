import { z } from "zod"
import { expandTilde } from "../home"
import type { LogLevel, Logger } from "../logger"
import { modelRefSchema, type ModelRef, type TaskSpec } from "./types"

/** 日志级别的取值集合。 */
export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const

export { modelRefSchema }
export type { ModelRef }

/** 单个 provider 实例的配置。 */
export interface ProviderEntryConfig {
  /** provider 类型 ID（内置 provider 用它查找）。 */
  type: string
  /** 实例 ID，用于区分同类型的多个实例。 */
  id: string
  /** 该实例是否开启。 */
  enabled: boolean
  /** 外部 provider 模块路径；不填表示用内置 provider。 */
  module?: string
  /** 任务描述。 */
  task: TaskSpec
  /** 传给 provider 的原始选项。 */
  options: Record<string, unknown>
}

/** 插件的完整配置。 */
export interface PluginConfig {
  /** 全局开关初始值：只在插件存储里还没有记录时生效。 */
  enabled: boolean
  /** 日志级别。 */
  logLevel: LogLevel
  /** provider 实例列表。 */
  providers: ProviderEntryConfig[]
}

/** 默认的会话标题。 */
export const DEFAULT_TASK_TITLE = "自动续跑"

/** 默认配置。 */
export function defaultConfig(): PluginConfig {
  return { enabled: false, logLevel: "info", providers: [] }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** 展开目录里的 `~` 并去掉末尾斜杠；空目录保持为空。 */
export function normalizeDirectory(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ""
  const expanded = expandTilde(trimmed)
  return expanded.length > 1 ? expanded.replace(/\/+$/, "") : expanded
}

/** 解析任务配置；提示词必填，缺了就返回 null。 */
function parseTask(raw: unknown, label: string, logger: Logger): TaskSpec | null {
  if (!isPlainObject(raw)) {
    logger.warn(`忽略 ${label}：不是对象`)
    return null
  }
  for (const key of Object.keys(raw)) {
    if (!["directory", "prompt", "title", "agent", "model"].includes(key)) {
      logger.warn(`忽略未知配置项：${label}.${key}`)
    }
  }
  let prompt = ""
  if (typeof raw.prompt === "string" && raw.prompt.trim()) {
    prompt = raw.prompt
  } else if (raw.prompt === undefined) {
    logger.warn(`忽略 ${label}：缺少 prompt`)
    return null
  } else {
    logger.warn(`忽略无效配置项：${label}.prompt（提示词不能为空）`)
    return null
  }
  let title = DEFAULT_TASK_TITLE
  if (raw.title !== undefined) {
    if (typeof raw.title === "string" && raw.title.trim()) title = raw.title.trim()
    else logger.warn(`忽略无效配置项：${label}.title`)
  }
  let agent = ""
  if (raw.agent !== undefined) {
    if (typeof raw.agent === "string") agent = raw.agent.trim()
    else logger.warn(`忽略无效配置项：${label}.agent`)
  }
  let directory = ""
  if (typeof raw.directory === "string") {
    directory = normalizeDirectory(raw.directory)
  } else if (raw.directory !== undefined) {
    logger.warn(`忽略无效配置项：${label}.directory`)
  }
  let model: ModelRef | undefined
  if (raw.model !== undefined) {
    const parsed = modelRefSchema.safeParse(raw.model)
    if (parsed.success) model = parsed.data
    else logger.warn(`忽略无效配置项：${label}.model`)
  }
  return { directory, prompt, title, ...(agent ? { agent } : {}), ...(model ? { model } : {}) }
}

/** 解析 provider 实例数组；坏条目跳过，重复 ID 跳过。 */
function parseProviders(raw: unknown, source: string, logger: Logger): ProviderEntryConfig[] {
  if (!Array.isArray(raw)) {
    logger.warn(`忽略 ${source}：不是数组`)
    return []
  }
  const entries: ProviderEntryConfig[] = []
  const seen = new Set<string>()
  raw.forEach((item, index) => {
    const label = `${source}[${index}]`
    if (!isPlainObject(item)) {
      logger.warn(`忽略 ${label}：不是对象`)
      return
    }
    for (const key of Object.keys(item)) {
      if (!["type", "id", "enabled", "module", "task", "options"].includes(key)) {
        logger.warn(`忽略未知配置项：${label}.${key}`)
      }
    }
    if (typeof item.type !== "string" || !item.type.trim()) {
      logger.warn(`忽略 ${label}：缺少 type`)
      return
    }
    const type = item.type.trim()
    let id = type
    if (item.id !== undefined) {
      if (typeof item.id === "string" && item.id.trim()) id = item.id.trim()
      else logger.warn(`忽略无效配置项：${label}.id`)
    }
    if (seen.has(id)) {
      logger.warn(`忽略 ${label}：实例 ID 重复（${id}）`)
      return
    }
    let enabled = true
    if (item.enabled !== undefined) {
      if (typeof item.enabled === "boolean") enabled = item.enabled
      else logger.warn(`忽略无效配置项：${label}.enabled`)
    }
    let module: string | undefined
    if (item.module !== undefined) {
      if (typeof item.module === "string" && item.module.trim()) module = item.module.trim()
      else logger.warn(`忽略无效配置项：${label}.module`)
    }
    const task = parseTask(item.task, `${label}.task`, logger)
    if (!task) {
      logger.warn(`忽略 ${label}：任务配置无效`)
      return
    }
    let options: Record<string, unknown> = {}
    if (item.options !== undefined) {
      if (isPlainObject(item.options)) options = item.options
      else logger.warn(`忽略 ${label}.options：不是对象`)
    }
    seen.add(id)
    entries.push({
      type,
      id,
      enabled,
      ...(module ? { module } : {}),
      task,
      options,
    })
  })
  return entries
}

const TOP_FIELDS = {
  enabled: z.boolean(),
  logLevel: z.enum(LOG_LEVELS),
} as const

/** 合并一层配置：未知键警告，无效字段保留上一层。 */
function mergeLayer(
  base: PluginConfig,
  layer: unknown,
  source: string,
  logger: Logger,
): PluginConfig {
  if (layer === undefined || layer === null) return base
  if (!isPlainObject(layer)) {
    logger.warn(`忽略 ${source}：不是对象`)
    return base
  }
  const result: PluginConfig = { ...base }
  for (const [key, value] of Object.entries(layer)) {
    if (key === "providers") {
      result.providers = parseProviders(value, `${source}.providers`, logger)
      continue
    }
    if (key !== "enabled" && key !== "logLevel") {
      logger.warn(`忽略未知配置项：${source}.${key}`)
      continue
    }
    const parsed = TOP_FIELDS[key].safeParse(value)
    if (!parsed.success) {
      logger.warn(
        `忽略无效配置项：${source}.${key}（${parsed.error.issues[0]?.message ?? "校验失败"}）`,
      )
      continue
    }
    Object.assign(result, { [key]: parsed.data })
  }
  return result
}

/**
 * 解析配置。
 *
 * 优先级从低到高：默认值 < 配置文件 < 插件选项。
 * `providers` 整层替换；其它层字段逐项覆盖。
 */
export function resolveConfig(file: unknown, options: unknown, logger: Logger): PluginConfig {
  let config = defaultConfig()
  config = mergeLayer(config, file, "配置文件", logger)
  config = mergeLayer(config, options, "插件选项", logger)
  return config
}
