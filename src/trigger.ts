import { formatDuration } from "./format"

/** 触发判定的输入。 */
export interface TriggerInput {
  /** 本轮额度还剩多少毫秒。 */
  remainingMs: number
  /** 本轮限额窗口的结束时间（epoch 毫秒）。 */
  windowEnd: number
  /** 触发阈值（毫秒）：剩余量低于它就触发。 */
  thresholdMs: number
  /** 上一次触发时的窗口结束时间；没触发过就是 null。 */
  lastTriggeredWindowEnd: number | null
  /** 本轮额度还剩百分之多少；null 表示接口没给这个字段。 */
  remainingPercent: number | null
  /** 停手阈值（毫秒）：额度剩不到这么多时就不再开新任务。 */
  stopThresholdMs: number
}

/** 触发判定的结果。 */
export interface TriggerDecision {
  /** 是否应该续跑。 */
  trigger: boolean
  /** 判定理由，用于日志与状态展示。 */
  reason: string
}

/**
 * 判断是否到了续跑的时机。
 *
 * 五个条件同时成立才触发：
 *
 * 1. 额度还有剩余（窗口没结束）；
 * 2. 额度没有被用尽（百分比不是 0）；
 * 3. 剩余量已经降到阈值以下；
 * 4. 额度还没到停手阈值（快用完了就不再开新任务）；
 * 5. 本轮窗口还没触发过。
 *
 * @param input 判定输入。
 * @returns 判定结果。
 */
export function evaluateTrigger(input: TriggerInput): TriggerDecision {
  if (!Number.isFinite(input.remainingMs) || input.remainingMs <= 0) {
    return { trigger: false, reason: "额度窗口已经结束或数据无效" }
  }
  if (!Number.isFinite(input.windowEnd) || input.windowEnd <= 0) {
    return { trigger: false, reason: "额度窗口结束时间无效，跳过触发" }
  }
  if (input.remainingPercent !== null && input.remainingPercent <= 0) {
    return { trigger: false, reason: "额度已经用尽，不再触发续跑" }
  }
  if (input.remainingMs > input.thresholdMs) {
    return {
      trigger: false,
      reason: `额度还剩 ${formatDuration(input.remainingMs)}，未到触发阈值`,
    }
  }
  if (input.stopThresholdMs > 0 && input.remainingMs <= input.stopThresholdMs) {
    return {
      trigger: false,
      reason: `额度还剩 ${formatDuration(input.remainingMs)}，即将耗尽，不再触发续跑`,
    }
  }
  if (input.lastTriggeredWindowEnd === input.windowEnd) {
    return { trigger: false, reason: "本轮额度窗口已经触发过" }
  }
  return {
    trigger: true,
    reason: `额度还剩 ${formatDuration(input.remainingMs)}，达到触发阈值`,
  }
}
