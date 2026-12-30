import { z } from "zod"

const meterSchema = z.object({
  status: z.string(),
  percent: z.number().min(0).max(100),
  resetsAt: z.string().refine((value) => Number.isFinite(Date.parse(value)), {
    message: "重置时间无效",
  }),
})

const responseSchema = z.object({
  usage: z.object({
    rolling: meterSchema,
    weekly: meterSchema,
    monthly: meterSchema,
  }),
})

/** 单个额度档位的快照。 */
export interface QuotaMeter {
  status: string
  /** 已用百分比（0-100）。 */
  percent: number
  /** 本轮重置时间（epoch 毫秒）。 */
  resetsAt: number
}

/** 一份 OpenCode Go 额度快照。 */
export interface QuotaSnapshot {
  rolling: QuotaMeter
  weekly: QuotaMeter
  monthly: QuotaMeter
  fetchedAt: number
}

/** 额度查询的参数。 */
export interface FetchQuotaOptions {
  apiKey: string
  apiBaseUrl: string
  timeoutMs: number
  now?: () => number
  fetchImpl?: typeof fetch
}

function parseMeter(meter: z.infer<typeof meterSchema>): QuotaMeter {
  return {
    status: meter.status,
    percent: meter.percent,
    resetsAt: Date.parse(meter.resetsAt),
  }
}

/**
 * 解析 OpenCode Go 用量接口的响应。
 *
 * 三档额度都必须存在且字段有效，否则报错。
 */
export function parseQuotaPayload(payload: unknown, now: () => number = Date.now): QuotaSnapshot {
  const parsed = responseSchema.safeParse(payload)
  if (!parsed.success) {
    throw new Error("额度响应格式不对")
  }
  const { rolling, weekly, monthly } = parsed.data.usage
  return {
    rolling: parseMeter(rolling),
    weekly: parseMeter(weekly),
    monthly: parseMeter(monthly),
    fetchedAt: now(),
  }
}

/** 查询 OpenCode Go 三档用量。 */
export async function fetchQuota(options: FetchQuotaOptions): Promise<QuotaSnapshot> {
  const now = options.now ?? Date.now
  const request = options.fetchImpl ?? fetch
  const url = `${options.apiBaseUrl.replace(/\/+$/, "")}/v1/usage`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs)
  let response: Response
  try {
    response = await request(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        Accept: "application/json",
        // OpenCode 的用量接口在 Cloudflare 后面，带 UA 才不会被拦截。
        "User-Agent": "opencode/1.0",
      },
      signal: controller.signal,
    })
  } catch (error) {
    throw new Error(`额度查询失败：${error instanceof Error ? error.message : String(error)}`)
  } finally {
    clearTimeout(timer)
  }
  if (!response.ok) {
    let detail = ""
    try {
      const body = (await response.json()) as { error?: { message?: unknown } }
      if (typeof body.error?.message === "string") detail = `：${body.error.message}`
    } catch {
      // 错误响应不是 JSON 时只保留状态码。
    }
    throw new Error(`额度查询失败：HTTP ${response.status}${detail}`)
  }
  const text = await response.text()
  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    throw new Error("额度响应不是合法的 JSON")
  }
  return parseQuotaPayload(payload, now)
}
