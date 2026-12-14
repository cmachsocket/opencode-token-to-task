import { z } from "zod"
import { modelRefSchema } from "./config"

/** 额度快照的结构：与 `src/minimax.ts` 里的快照一一对应。 */
export const quotaSchema = z.object({
  modelName: z.string(),
  windowStart: z.number(),
  windowEnd: z.number(),
  remainingMs: z.number(),
  remainingPercent: z.number().nullable(),
  weeklyWindowEnd: z.number(),
  weeklyRemainingMs: z.number(),
  weeklyRemainingPercent: z.number().nullable(),
  fetchedAt: z.number(),
})

/** 额度快照。 */
export type QuotaPayload = z.infer<typeof quotaSchema>

/** 插件状态的完整结构。 */
export const statusSchema = z.object({
  /** 开关是否打开。 */
  enabled: z.boolean(),
  /** 当前实例是否在跑监控。 */
  monitoring: z.boolean(),
  /** 当前实例是否持有监控租约。 */
  owner: z.boolean(),
  /** 续跑任务的工作目录。 */
  directory: z.string(),
  /** 续跑提示词。 */
  prompt: z.string(),
  /** 会话标题。 */
  title: z.string(),
  /** 使用的 agent。 */
  agent: z.string(),
  /** 使用的模型。 */
  model: modelRefSchema.nullable(),
  /** 轮询间隔（秒）。 */
  intervalSeconds: z.number(),
  /** 触发阈值（小时）。 */
  triggerRemainingHours: z.number(),
  /** 停止阈值（分钟）。 */
  stopRemainingMinutes: z.number(),
  /** 停止阈值（百分比）。 */
  stopRemainingPercent: z.number(),
  /** 是否已经配置了 API Key。 */
  apiKeyConfigured: z.boolean(),
  /** 额度查询基地址。 */
  apiBaseUrl: z.string(),
  /** 额度条目名。 */
  modelName: z.string(),
  /** 最近一次额度快照。 */
  quota: quotaSchema.nullable(),
  /** 最近一次错误。 */
  lastError: z.string().nullable(),
  /** 上一次触发时的额度窗口结束时间。 */
  lastTriggeredWindowEnd: z.number().nullable(),
  /** 上一次触发的时间。 */
  lastTriggeredAt: z.number().nullable(),
  /** 上一次开出来的会话 ID。 */
  lastSessionID: z.string().nullable(),
  /** 正在跑的会话 ID。 */
  activeSessionID: z.string().nullable(),
  /** 上一次停掉任务的时间。 */
  lastStopAt: z.number().nullable(),
  /** 上一次停掉任务的理由。 */
  lastStopReason: z.string().nullable(),
  /** 最近一次查询额度的时间。 */
  lastCheckAt: z.number().nullable(),
})

/** 插件状态。 */
export type StatusReport = z.infer<typeof statusSchema>

/** 手动触发一次续跑的结果。 */
export const runResultSchema = z.object({
  /** 是否成功启动。 */
  ok: z.boolean(),
  /** 新建的会话 ID。 */
  sessionID: z.string().nullable(),
  /** 结果说明。 */
  message: z.string(),
})

/** 手动触发一次续跑的结果。 */
export type RunResult = z.infer<typeof runResultSchema>
