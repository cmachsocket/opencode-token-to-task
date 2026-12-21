import { z } from "zod"

/** provider 状态等级。 */
export const providerLevelSchema = z.enum(["idle", "ok", "info", "warning", "error"])

/** 单个 provider 的展示状态。 */
export const providerStatusSchema = z.object({
  /** 实例 ID。 */
  id: z.string(),
  /** provider 类型 ID。 */
  type: z.string(),
  /** 展示名。 */
  title: z.string(),
  /** 该实例是否开启。 */
  enabled: z.boolean(),
  /** 状态等级。 */
  level: providerLevelSchema,
  /** 简短摘要。 */
  summary: z.string(),
  /** provider 自定义详情。 */
  detail: z.record(z.string(), z.unknown()).nullable(),
  /** 最近一次错误。 */
  lastError: z.string().nullable(),
  /** 最近一次有效检查时间。 */
  lastCheckAt: z.number().nullable(),
  /** 正在跑的会话 ID。 */
  activeSessionID: z.string().nullable(),
  /** 上一次开出来的会话 ID。 */
  lastSessionID: z.string().nullable(),
  /** 上一次触发时间。 */
  lastTriggeredAt: z.number().nullable(),
  /** 上一次停手时间。 */
  lastStopAt: z.number().nullable(),
  /** 上一次停手理由。 */
  lastStopReason: z.string().nullable(),
})

/** 单个 provider 的展示状态。 */
export type ProviderStatus = z.infer<typeof providerStatusSchema>

/** 插件状态的完整结构。 */
export const statusSchema = z.object({
  /** 全局开关是否打开。 */
  enabled: z.boolean(),
  /** 是否正在监控。 */
  monitoring: z.boolean(),
  /** 当前实例是否持有监控锁。 */
  owner: z.boolean(),
  /** 各 provider 状态。 */
  providers: z.array(providerStatusSchema),
  /** 最近一次错误。 */
  lastError: z.string().nullable(),
  /** 状态更新时间。 */
  updatedAt: z.number().nullable(),
})

/** 插件状态。 */
export type StatusReport = z.infer<typeof statusSchema>

/** 手动触发或停止的结果。 */
export const runResultSchema = z.object({
  /** 是否成功。 */
  ok: z.boolean(),
  /** 涉及的会话 ID。 */
  sessionID: z.string().nullable(),
  /** 结果说明。 */
  message: z.string(),
})

/** 手动触发或停止的结果。 */
export type RunResult = z.infer<typeof runResultSchema>
