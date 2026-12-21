import { formatDuration } from "../../format"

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
  trigger: boolean
  reason: string
}

/**
 * 判断是否到了续跑的时机。
 *
 * 五个条件同时成立才触发：窗口没结束、额度没用尽、剩余量降到阈值以下、
 * 还没到停手阈值、本轮窗口还没触发过。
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

/** 停止判定的输入。 */
export interface StopInput {
  remainingMs: number
  remainingPercent: number | null
  thresholdMs: number
  percentThreshold: number
}

/** 停止判定的结果。 */
export interface StopDecision {
  stop: boolean
  reason: string
}

/**
 * 判断是不是该把正在跑的任务停掉。
 *
 * 窗口结束、百分比掉到阈值以下、剩余时间降到阈值以下，满足任意一个就停。
 */
export function evaluateStop(input: StopInput): StopDecision {
  if (!Number.isFinite(input.remainingMs)) {
    return { stop: false, reason: "额度数据无效，保持任务运行" }
  }
  if (input.remainingMs <= 0) {
    return { stop: true, reason: "额度窗口已经结束" }
  }
  if (input.remainingPercent !== null && input.remainingPercent <= input.percentThreshold) {
    return { stop: true, reason: `额度只剩 ${input.remainingPercent}%，已经到停手阈值` }
  }
  if (input.remainingMs <= input.thresholdMs) {
    return { stop: true, reason: `额度还剩 ${formatDuration(input.remainingMs)}，即将耗尽` }
  }
  return { stop: false, reason: `额度还剩 ${formatDuration(input.remainingMs)}，任务继续跑` }
}
