import { formatDuration } from "./format"

/** 停止判定的输入。 */
export interface StopInput {
  /** 本轮额度还剩多少毫秒。 */
  remainingMs: number
  /** 本轮额度还剩百分之多少；null 表示接口没给这个字段。 */
  remainingPercent: number | null
  /** 时间阈值（毫秒）：剩余量降到它以下就停。 */
  thresholdMs: number
  /** 百分比阈值：剩余百分比降到它以下就停。 */
  percentThreshold: number
}

/** 停止判定的结果。 */
export interface StopDecision {
  /** 是否应该停掉正在跑的任务。 */
  stop: boolean
  /** 判定理由，用于日志与状态展示。 */
  reason: string
}

/**
 * 判断是不是该把正在跑的任务停掉。
 *
 * 额度用完或快用完时必须停手：任务继续跑只会让下一次调用落到已经没额度的窗口上，
 * 也会和切换模型的插件抢同一份额度。
 *
 * 三个条件满足任意一个就停：
 *
 * 1. 额度窗口已经结束（剩余时间为零或负数）；
 * 2. 额度百分比已经降到阈值以下（默认 0，即用尽即停）；
 * 3. 剩余时间已经降到阈值以下（默认还剩 5 分钟就收手）。
 *
 * @param input 判定输入。
 * @returns 判定结果。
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
