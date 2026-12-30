import { z } from "zod"

/** OpenCode Go 用量查询的默认基地址。 */
export const DEFAULT_API_BASE_URL = "https://opencode.ai/inference/go"

/** OpenCode Go provider 的选项。 */
export const openCodeGoOptionsSchema = z.object({
  /** 显式指定 API Key；留空时自动跟随 OpenCode 里的 OpenCode Go provider。 */
  apiKey: z.string().default(""),
  /** 用量查询接口基地址。 */
  apiBaseUrl: z.url().default(DEFAULT_API_BASE_URL),
  /** 轮询间隔（秒）。 */
  intervalSeconds: z.number().int().min(15).max(3600).default(60),
  /** 预估可花额度时把起点往后推的分钟数，给任务启动留余量。 */
  triggerLeadMinutes: z.number().min(0).max(10080).default(0),
  /** 月额度剩余百分比低于该值时停手。 */
  stopRemainingPercent: z.number().min(0).max(100).default(0),
  /** 用量查询超时（毫秒）。 */
  requestTimeoutMs: z.number().int().min(1000).max(120_000).default(15_000),
})

/** OpenCode Go provider 选项。 */
export type OpenCodeGoOptions = z.infer<typeof openCodeGoOptionsSchema>
