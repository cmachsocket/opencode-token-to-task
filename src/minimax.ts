import { z } from "zod"

/** 额度查询返回的单个条目。 */
const entrySchema = z.object({
  model_name: z.string(),
  start_time: z.number().optional(),
  end_time: z.number().optional(),
  /** 距离本轮限额重置还有多少毫秒（相对值）。 */
  remains_time: z.number().optional(),
  current_interval_remaining_percent: z.number().optional(),
  weekly_start_time: z.number().optional(),
  weekly_end_time: z.number().optional(),
  /** 距离本周限额重置还有多少毫秒（相对值）。 */
  weekly_remains_time: z.number().optional(),
  current_weekly_remaining_percent: z.number().optional(),
})

/** 额度查询的完整响应。 */
const responseSchema = z.object({
  model_remains: z.array(entrySchema),
  base_resp: z
    .object({
      status_code: z.number(),
      status_msg: z.string().optional(),
    })
    .optional(),
})

/**
 * 一份额度快照。
 *
 * 时间统一用毫秒：窗口起止是绝对时间（epoch 毫秒），剩余量是相对毫秒。
 */
export interface QuotaSnapshot {
  /** 对应的额度条目名。 */
  modelName: string
  /** 本轮限额窗口的开始时间（epoch 毫秒）。 */
  windowStart: number
  /** 本轮限额窗口的结束时间（epoch 毫秒）。 */
  windowEnd: number
  /** 距离本轮重置还有多少毫秒。 */
  remainingMs: number
  /** 本轮额度还剩百分之多少；接口没给时为 null。 */
  remainingPercent: number | null
  /** 本周限额窗口的结束时间（epoch 毫秒）。 */
  weeklyWindowEnd: number
  /** 距离本周重置还有多少毫秒。 */
  weeklyRemainingMs: number
  /** 本周额度还剩百分之多少；接口没给时为 null。 */
  weeklyRemainingPercent: number | null
  /** 取到这份快照的时间（epoch 毫秒）。 */
  fetchedAt: number
}

/** 额度查询的参数。 */
export interface FetchQuotaOptions {
  /** MiniMax 开放平台的 API Key。 */
  apiKey: string
  /** 额度查询接口的基地址。 */
  apiBaseUrl: string
  /** 额度条目名。 */
  modelName: string
  /** 超时时间（毫秒）。 */
  timeoutMs: number
  /** 取当前时间用；测试里可以换成固定值。 */
  now?: () => number
  /** 发起请求用的 fetch；测试里可以换成假实现。 */
  fetchImpl?: typeof fetch
}

/** 把可能是 undefined 的数字收敛成 0。 */
function num(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0
}

/**
 * 把可能是 undefined 的数字收敛成 null。
 *
 * 百分比为 0 表示额度用尽，和"接口没给这个字段"是两回事，不能混在一起。
 */
function optionalNum(value: number | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

/**
 * 解析额度查询的响应。
 *
 * 只取 `model_name` 对上的那一条；找不到就报错，避免拿别的模型的额度当总量。
 *
 * @param payload 接口返回的原始内容。
 * @param modelName 需要的额度条目名。
 * @param now 取当前时间用。
 * @returns 额度快照。
 */
export function parseQuotaPayload(
  payload: unknown,
  modelName: string,
  now: () => number = Date.now,
): QuotaSnapshot {
  const parsed = responseSchema.safeParse(payload)
  if (!parsed.success) {
    throw new Error("额度响应格式不对")
  }
  const status = parsed.data.base_resp?.status_code
  if (typeof status === "number" && status !== 0) {
    const message = parsed.data.base_resp?.status_msg
    throw new Error(`额度接口返回错误：${status}${message ? ` ${message}` : ""}`)
  }
  const entry = parsed.data.model_remains.find((item) => item.model_name === modelName)
  if (!entry) {
    throw new Error(`额度响应里没有 ${modelName} 这一条`)
  }
  const at = now()
  const windowEnd = num(entry.end_time)
  const weeklyWindowEnd = num(entry.weekly_end_time)
  // remains_time 是相对毫秒；接口没给时用窗口结束时间倒推。
  const remainingMs =
    typeof entry.remains_time === "number" && Number.isFinite(entry.remains_time)
      ? entry.remains_time
      : Math.max(0, windowEnd - at)
  const weeklyRemainingMs =
    typeof entry.weekly_remains_time === "number" && Number.isFinite(entry.weekly_remains_time)
      ? entry.weekly_remains_time
      : Math.max(0, weeklyWindowEnd - at)
  return {
    modelName: entry.model_name,
    windowStart: num(entry.start_time),
    windowEnd,
    remainingMs,
    remainingPercent: optionalNum(entry.current_interval_remaining_percent),
    weeklyWindowEnd,
    weeklyRemainingMs,
    weeklyRemainingPercent: optionalNum(entry.current_weekly_remaining_percent),
    fetchedAt: at,
  }
}

/**
 * 查询额度。
 *
 * @param options API Key、基地址、条目名、超时等。
 * @returns 额度快照。
 */
export async function fetchQuota(options: FetchQuotaOptions): Promise<QuotaSnapshot> {
  const now = options.now ?? Date.now
  const request = options.fetchImpl ?? fetch
  const url = `${options.apiBaseUrl.replace(/\/+$/, "")}/v1/token_plan/remains`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs)
  let response: Response
  try {
    response = await request(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${options.apiKey}` },
      signal: controller.signal,
    })
  } catch (error) {
    throw new Error(`额度查询失败：${error instanceof Error ? error.message : String(error)}`)
  } finally {
    clearTimeout(timer)
  }
  if (!response.ok) {
    throw new Error(`额度查询失败：HTTP ${response.status}`)
  }
  const text = await response.text()
  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    throw new Error("额度响应不是合法的 JSON")
  }
  return parseQuotaPayload(payload, options.modelName, now)
}
