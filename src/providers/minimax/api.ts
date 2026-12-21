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

/** 一份额度快照；时间统一用毫秒，窗口起止是绝对时间，剩余量是相对毫秒。 */
export interface QuotaSnapshot {
  modelName: string
  windowStart: number
  windowEnd: number
  remainingMs: number
  remainingPercent: number | null
  weeklyWindowEnd: number
  weeklyRemainingMs: number
  weeklyRemainingPercent: number | null
  fetchedAt: number
}

/** 额度查询的参数。 */
export interface FetchQuotaOptions {
  apiKey: string
  apiBaseUrl: string
  modelName: string
  timeoutMs: number
  now?: () => number
  fetchImpl?: typeof fetch
}

function num(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0
}

/** 百分比为 0 表示用尽，缺字段才是 null。 */
function optionalNum(value: number | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

/**
 * 解析额度查询的响应。
 *
 * 只取 `model_name` 对上的那一条；找不到就报错。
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

/** 查询额度。 */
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
