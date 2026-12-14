import { z } from "zod"
import { expandTilde } from "./home"
import type { LogLevel, Logger } from "./logger"

/** 日志级别的取值集合。 */
export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const

/** 模型引用：provider 与模型名，缺一不可。 */
export const modelRefSchema = z.object({
  providerID: z.string().min(1),
  id: z.string().min(1),
  variant: z.string().min(1).optional(),
})

/** 模型引用。 */
export type ModelRef = z.infer<typeof modelRefSchema>

/** 插件的完整配置。 */
export interface PluginConfig {
  /** 初始开关状态：只在插件存储里还没有记录时生效。 */
  enabled: boolean
  /** MiniMax 开放平台的 API Key。 */
  apiKey: string
  /** 额度查询接口的基地址。 */
  apiBaseUrl: string
  /** 额度条目名，`general` 表示汇总的大模型额度。 */
  modelName: string
  /** 轮询间隔（秒）。 */
  intervalSeconds: number
  /** 触发阈值：额度还剩多少小时时开始续跑。 */
  triggerRemainingHours: number
  /** 停止阈值：额度还剩多少分钟时停掉正在跑的任务。 */
  stopRemainingMinutes: number
  /** 停止阈值：额度百分比剩多少时停掉正在跑的任务。 */
  stopRemainingPercent: number
  /** 续跑任务的工作目录；空表示用当前 opencode 的目录。 */
  directory: string
  /** 续跑时发给模型的提示词。 */
  prompt: string
  /** 续跑任务使用的 agent；空表示用默认 agent。 */
  agent: string
  /** 续跑任务使用的模型；不填表示用默认模型。 */
  model?: ModelRef
  /** 续跑任务的会话标题。 */
  title: string
  /** 额度查询超时（毫秒）。 */
  requestTimeoutMs: number
  /** 日志级别。 */
  logLevel: LogLevel
}

/** 默认的额度查询基地址。 */
export const DEFAULT_API_BASE_URL = "https://www.minimaxi.com"

/** 默认的额度条目名。 */
export const DEFAULT_MODEL_NAME = "general"

/** 默认的续跑提示词。 */
export const DEFAULT_PROMPT = [
  "继续完成本目录下的证明任务：",
  "先盘点 prove/ 目录里已有的进度，以及 ~/.opengoat/tasks 下还没有完成的任务；",
  "挑一条还没做完的继续推进，每完成一条就把结论写回对应目录，再挑下一条；",
  "直到本轮时间用完，或所有任务都已完成。",
].join("")

/** 默认的会话标题。 */
export const DEFAULT_TITLE = "证明任务续跑"

/** 各配置项的校验规则与默认值。 */
const FIELDS = {
  enabled: { schema: z.boolean(), default: false },
  apiKey: { schema: z.string(), default: "" },
  apiBaseUrl: { schema: z.string().min(1), default: DEFAULT_API_BASE_URL },
  modelName: { schema: z.string().min(1), default: DEFAULT_MODEL_NAME },
  intervalSeconds: { schema: z.number().int().min(15).max(3600), default: 60 },
  triggerRemainingHours: { schema: z.number().min(0).max(24), default: 2 },
  stopRemainingMinutes: { schema: z.number().min(0).max(120), default: 5 },
  stopRemainingPercent: { schema: z.number().min(0).max(100), default: 0 },
  directory: { schema: z.string(), default: "" },
  prompt: { schema: z.string().min(1), default: DEFAULT_PROMPT },
  agent: { schema: z.string(), default: "" },
  model: { schema: modelRefSchema.optional(), default: undefined },
  title: { schema: z.string().min(1), default: DEFAULT_TITLE },
  requestTimeoutMs: { schema: z.number().int().min(1000).max(120_000), default: 15_000 },
  logLevel: { schema: z.enum(LOG_LEVELS), default: "info" },
} as const

/** 配置项名字清单。 */
export type ConfigKey = keyof typeof FIELDS

/** 默认配置。 */
export function defaultConfig(): PluginConfig {
  return {
    enabled: FIELDS.enabled.default,
    apiKey: FIELDS.apiKey.default,
    apiBaseUrl: FIELDS.apiBaseUrl.default,
    modelName: FIELDS.modelName.default,
    intervalSeconds: FIELDS.intervalSeconds.default,
    triggerRemainingHours: FIELDS.triggerRemainingHours.default,
    stopRemainingMinutes: FIELDS.stopRemainingMinutes.default,
    stopRemainingPercent: FIELDS.stopRemainingPercent.default,
    directory: FIELDS.directory.default,
    prompt: FIELDS.prompt.default,
    agent: FIELDS.agent.default,
    model: FIELDS.model.default,
    title: FIELDS.title.default,
    requestTimeoutMs: FIELDS.requestTimeoutMs.default,
    logLevel: FIELDS.logLevel.default,
  }
}

/** 判断是不是普通对象。 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * 合并一层配置。
 *
 * 未知键只警告不报错；值不合法时保留上一层的结果，
 * 一个键配错不该让整个插件起不来。
 */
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
    if (!(key in FIELDS)) {
      logger.warn(`忽略未知配置项：${source}.${key}`)
      continue
    }
    const field = FIELDS[key as ConfigKey]
    const parsed = field.schema.safeParse(value)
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

/** 收尾处理：展开 `~`、去掉基地址末尾的斜杠。 */
function normalize(config: PluginConfig): PluginConfig {
  const directory = config.directory.trim()
  const expanded = directory ? expandTilde(directory) : ""
  return {
    ...config,
    apiBaseUrl: config.apiBaseUrl.replace(/\/+$/, ""),
    directory: expanded.length > 1 ? expanded.replace(/\/+$/, "") : expanded,
  }
}

/**
 * 解析配置。
 *
 * 优先级从低到高：默认值 < 配置文件 < 插件选项（`opencode.json` 里的 `options`）。
 * 每一层都只覆盖自己给出的键，其余保持不变。
 *
 * @param file 配置文件里的原始内容。
 * @param options 插件选项里的原始内容。
 * @param logger 用于报告被忽略的配置项。
 * @returns 解析后的配置。
 */
export function resolveConfig(file: unknown, options: unknown, logger: Logger): PluginConfig {
  let config = defaultConfig()
  config = mergeLayer(config, file, "配置文件", logger)
  config = mergeLayer(config, options, "插件选项", logger)
  return normalize(config)
}
