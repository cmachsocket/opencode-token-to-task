import type { Logger } from "../../logger"
import { isPlainObject } from "../../core/provider"

/** 旧版默认的续跑提示词。 */
export const DEFAULT_MINIMAX_PROMPT = [
  "继续完成本目录下的证明任务：",
  "先盘点 prove/ 目录里已有的进度，以及 ~/.opengoat/tasks 下还没有完成的任务；",
  "挑一条还没做完的继续推进，每完成一条就把结论写回对应目录，再挑下一条；",
  "直到本轮时间用完，或所有任务都已完成。",
].join("")

/** 旧版默认的会话标题。 */
export const DEFAULT_MINIMAX_TITLE = "证明任务续跑"

const LEGACY_PROVIDER_KEYS = [
  "apiKey",
  "apiBaseUrl",
  "modelName",
  "intervalSeconds",
  "triggerRemainingHours",
  "stopRemainingMinutes",
  "stopRemainingPercent",
  "directory",
  "prompt",
  "agent",
  "model",
  "title",
  "requestTimeoutMs",
] as const

function pickString(raw: Record<string, unknown>, key: string): string | undefined {
  const value = raw[key]
  return typeof value === "string" ? value : undefined
}

function pickNumber(raw: Record<string, unknown>, key: string): number | undefined {
  const value = raw[key]
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

/**
 * 把旧版扁平配置迁移成新的 `providers` 格式。
 *
 * 只在输入是对象、有旧版 provider 字段且没有 `providers` 数组时迁移；
 * 不修改原对象。迁移后的字段仍交给正式的配置校验兜底。
 */
export function migrateLegacyConfig(raw: unknown, logger: Logger): unknown {
  if (!isPlainObject(raw)) return raw
  if (Array.isArray(raw.providers)) return raw
  if (!LEGACY_PROVIDER_KEYS.some((key) => key in raw)) return raw

  const prompt = pickString(raw, "prompt")
  const directory = pickString(raw, "directory")
  const title = pickString(raw, "title")
  const agent = pickString(raw, "agent")
  const options: Record<string, unknown> = {}
  for (const key of [
    "apiKey",
    "apiBaseUrl",
    "modelName",
    "intervalSeconds",
    "triggerRemainingHours",
    "stopRemainingMinutes",
    "stopRemainingPercent",
    "requestTimeoutMs",
  ] as const) {
    if (key === "apiKey" || key === "apiBaseUrl" || key === "modelName") {
      const value = pickString(raw, key)
      if (value !== undefined) options[key] = value
    } else {
      const value = pickNumber(raw, key)
      if (value !== undefined) options[key] = value
    }
  }
  const task: Record<string, unknown> = {
    directory: directory ?? "",
    prompt: prompt && prompt.trim() ? prompt : DEFAULT_MINIMAX_PROMPT,
    title: title && title.trim() ? title : DEFAULT_MINIMAX_TITLE,
  }
  if (agent) task.agent = agent
  if (isPlainObject(raw.model)) task.model = raw.model

  logger.warn("检测到旧版扁平配置，已自动迁移为 providers 格式")
  return {
    ...(typeof raw.enabled === "boolean" ? { enabled: raw.enabled } : {}),
    ...(typeof raw.logLevel === "string" ? { logLevel: raw.logLevel } : {}),
    providers: [
      {
        type: "minimax",
        id: "minimax",
        enabled: true,
        task,
        options,
      },
    ],
  }
}
