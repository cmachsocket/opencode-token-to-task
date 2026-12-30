import { formatClock, formatDuration } from "../../format"
import type { QuotaMeter, QuotaSnapshot } from "./api"

/** 月额度总量，按 100 个百分点计。 */
export const MONTHLY_CAP = 100
/** 周额度上限：月额度的 1/2。 */
export const WEEKLY_CAP = 50
/** 5 小时滚动窗口上限：月额度的 1/5。 */
export const ROLLING_CAP = 20
export const ROLLING_WINDOW_MS = 5 * 60 * 60 * 1000
export const WEEK_MS = 7 * 24 * 60 * 60 * 1000

const EPSILON = 1e-6

/** 判定参数。 */
export interface EvaluateOptions {
  stopRemainingPercent: number
  leadMs: number
}

/** 额度评估结果。 */
export interface QuotaDecision {
  /** 从触发时刻到月重置最多还能花多少个月额度百分点。 */
  maxSpendable: number
  /** 如果不续跑，到月重置预计会剩下的月额度百分点。 */
  projectedUnused: number
  remaining: {
    monthly: number
    weekly: number
    rolling: number
  }
  stop: boolean
  stopReason: string | null
  trigger: boolean
  reason: string
  signature: string
}

function isLimited(meter: QuotaMeter): boolean {
  return meter.status === "rate-limited" || meter.status === "limited"
}

function remainingPercentOf(meter: QuotaMeter): number {
  if (isLimited(meter)) return 0
  return Math.min(100, Math.max(0, 100 - meter.percent))
}

function remainingOf(meter: QuotaMeter, cap: number): number {
  return (cap * remainingPercentOf(meter)) / 100
}

function nextResetAfter(resetsAt: number, start: number, period: number): number {
  if (!Number.isFinite(resetsAt) || resetsAt <= 0) return Number.POSITIVE_INFINITY
  if (resetsAt > start) return resetsAt
  const steps = Math.floor((start - resetsAt) / period) + 1
  return resetsAt + steps * period
}

/**
 * 估算从 now + leadMs 到月额度重置前，在周额度与 5 小时滚动额度限制下最多能花掉多少月额度。
 *
 * 按滑动窗口模型模拟：已用额度在到期时释放，解封后尽早把可用额度花掉；
 * 周额度在周重置时回满，月额度作为总预算。
 */
export function maxSpendableUntilMonthlyReset(
  snapshot: QuotaSnapshot,
  now: number,
  leadMs = 0,
): number {
  const monthlyRemaining = remainingOf(snapshot.monthly, MONTHLY_CAP)
  if (monthlyRemaining <= EPSILON) return 0
  const start = now + Math.max(0, leadMs)
  const end = snapshot.monthly.resetsAt
  if (!Number.isFinite(end) || end <= start) return 0

  let weeklyRemaining = remainingOf(snapshot.weekly, WEEKLY_CAP)
  let nextWeeklyReset = nextResetAfter(snapshot.weekly.resetsAt, start, WEEK_MS)
  if (snapshot.weekly.resetsAt <= start) {
    weeklyRemaining = WEEKLY_CAP
  }

  interface UsageLot {
    amount: number
    expiresAt: number
  }
  const lots: UsageLot[] = []
  const rollingRemainingNow = remainingOf(snapshot.rolling, ROLLING_CAP)
  const existingUsage = ROLLING_CAP - rollingRemainingNow
  if (existingUsage > EPSILON && snapshot.rolling.resetsAt > start) {
    lots.push({ amount: existingUsage, expiresAt: snapshot.rolling.resetsAt })
  }

  let time = start
  let total = 0
  let budget = monthlyRemaining
  const maxEvents = 10_000
  for (let event = 0; event < maxEvents && time < end && budget > EPSILON; event += 1) {
    if (nextWeeklyReset <= time) {
      weeklyRemaining = WEEKLY_CAP
      while (nextWeeklyReset <= time) nextWeeklyReset += WEEK_MS
    }
    for (let index = lots.length - 1; index >= 0; index -= 1) {
      if (lots[index]!.expiresAt <= time) lots.splice(index, 1)
    }
    const usedInWindow = lots.reduce((sum, lot) => sum + lot.amount, 0)
    const available = Math.max(0, ROLLING_CAP - usedInWindow)
    const spend = Math.min(available, weeklyRemaining, budget)
    if (spend > EPSILON) {
      total += spend
      budget -= spend
      weeklyRemaining -= spend
      lots.push({ amount: spend, expiresAt: time + ROLLING_WINDOW_MS })
    }
    let nextExpiry = Number.POSITIVE_INFINITY
    for (const lot of lots) {
      if (lot.expiresAt < nextExpiry) nextExpiry = lot.expiresAt
    }
    const nextTime = Math.min(nextExpiry, nextWeeklyReset, end)
    if (!Number.isFinite(nextTime) || nextTime <= time) break
    time = nextTime
  }
  return total
}

/** 生成当前额度状态的去重签名；任一档重置或月额度进入新周期时签名都会变化。 */
export function decisionSignature(snapshot: QuotaSnapshot): string {
  const rollingAnchor =
    snapshot.rolling.percent > 0 || isLimited(snapshot.rolling) ? snapshot.rolling.resetsAt : "idle"
  return `${snapshot.monthly.resetsAt}:${snapshot.weekly.resetsAt}:${rollingAnchor}`
}

/** 根据当前三档额度判断停手、触发，并给出到月重置前的可花额度预测。 */
export function evaluateQuota(
  snapshot: QuotaSnapshot,
  now: number,
  options: EvaluateOptions,
): QuotaDecision {
  const monthlyRemaining = remainingOf(snapshot.monthly, MONTHLY_CAP)
  const weeklyRemaining = remainingOf(snapshot.weekly, WEEKLY_CAP)
  const rollingRemaining = remainingOf(snapshot.rolling, ROLLING_CAP)
  const signature = decisionSignature(snapshot)

  let stopReason: string | null = null
  if (isLimited(snapshot.monthly) || monthlyRemaining <= EPSILON) {
    stopReason = "月额度已经用尽"
  } else if (monthlyRemaining <= options.stopRemainingPercent + EPSILON) {
    stopReason = `月额度还剩 ${monthlyRemaining.toFixed(0)}%，已经到停手阈值`
  } else if (isLimited(snapshot.weekly) || weeklyRemaining <= EPSILON) {
    stopReason = `本周额度已经用尽，${formatClock(snapshot.weekly.resetsAt)} 重置`
  } else if (isLimited(snapshot.rolling) || rollingRemaining <= EPSILON) {
    stopReason = `5 小时额度已经用尽，${formatClock(snapshot.rolling.resetsAt)} 重置`
  }

  const maxSpendable = maxSpendableUntilMonthlyReset(snapshot, now, Math.max(0, options.leadMs))
  const projectedUnused = Math.max(0, monthlyRemaining - maxSpendable)

  let trigger = false
  let reason: string
  if (stopReason) {
    reason = stopReason
  } else if (!Number.isFinite(snapshot.monthly.resetsAt) || snapshot.monthly.resetsAt <= now) {
    reason = "月额度重置时间已过，等待刷新"
  } else if (snapshot.monthly.resetsAt <= now + options.leadMs) {
    reason = `距离月额度重置只剩 ${formatDuration(snapshot.monthly.resetsAt - now)}，不足预留时间`
  } else if (projectedUnused <= EPSILON) {
    reason = `预计到月重置最多能花 ${maxSpendable.toFixed(1)}，月额度还剩 ${monthlyRemaining.toFixed(1)}，不会花不完`
  } else {
    trigger = true
    reason = `预计到月重置最多只能花 ${maxSpendable.toFixed(1)}，月额度还剩 ${monthlyRemaining.toFixed(1)}，不续跑会剩 ${projectedUnused.toFixed(1)}`
  }

  return {
    maxSpendable,
    projectedUnused,
    remaining: {
      monthly: monthlyRemaining,
      weekly: weeklyRemaining,
      rolling: rollingRemaining,
    },
    stop: stopReason !== null,
    stopReason,
    trigger,
    reason,
    signature,
  }
}
