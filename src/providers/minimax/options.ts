import { z } from "zod"

/** MiniMax 额度查询的默认基地址。 */
export const DEFAULT_API_BASE_URL = "https://www.minimaxi.com"

/** MiniMax 额度条目默认名：general 表示汇总额度。 */
export const DEFAULT_MODEL_NAME = "general"

/** MiniMax provider 的选项。 */
export const minimaxOptionsSchema = z.object({
  /** MiniMax 开放平台的 API Key。 */
  apiKey: z.string().default(""),
  /** 额度查询接口基地址。 */
  apiBaseUrl: z.string().min(1).default(DEFAULT_API_BASE_URL),
  /** 额度条目名。 */
  modelName: z.string().min(1).default(DEFAULT_MODEL_NAME),
  /** 轮询间隔（秒）。 */
  intervalSeconds: z.number().int().min(15).max(3600).default(60),
  /** 触发阈值：额度还剩多少小时时开始续跑。 */
  triggerRemainingHours: z.number().min(0).max(24).default(2),
  /** 停止阈值：额度还剩多少分钟时停掉任务。 */
  stopRemainingMinutes: z.number().min(0).max(120).default(5),
  /** 停止阈值：额度百分比剩多少时停掉任务。 */
  stopRemainingPercent: z.number().min(0).max(100).default(0),
  /** 额度查询超时（毫秒）。 */
  requestTimeoutMs: z.number().int().min(1000).max(120_000).default(15_000),
})

/** MiniMax provider 选项。 */
export type MinimaxOptions = z.infer<typeof minimaxOptionsSchema>
