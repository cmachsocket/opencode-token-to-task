import { defineProvider } from "../../core/provider"
import type { ProviderContext, ProviderInstance, ProviderStatusView } from "../../core/provider"
import type { RunResult } from "../../core/status"
import type { TaskResult } from "../../core/types"
import { formatClock, formatDuration, hoursToMs } from "../../format"
import { fetchQuota, type QuotaSnapshot } from "./api"
import { minimaxOptionsSchema, type MinimaxOptions } from "./options"
import { evaluateStop, evaluateTrigger } from "./policy"

function percentText(percent: number | null): string {
  return percent === null ? "未知" : `${percent}%`
}

function stopDecision(options: MinimaxOptions, remainingMs: number, percent: number | null) {
  return evaluateStop({
    remainingMs,
    remainingPercent: percent,
    thresholdMs: options.stopRemainingMinutes * 60_000,
    percentThreshold: options.stopRemainingPercent,
  })
}

/** 根据当前选项、快照和错误拼出 MiniMax 的状态视图。 */
function buildView(
  options: MinimaxOptions,
  snapshot: QuotaSnapshot | null,
  lastError: string | null,
): ProviderStatusView {
  const apiKeyConfigured = options.apiKey.trim().length > 0
  const baseDetail = { apiKeyConfigured }
  if (!apiKeyConfigured && !snapshot) {
    return {
      level: "warning",
      summary: "没有配置 API Key，查不到额度",
      detail: { ...baseDetail, snapshot: null },
      lastError,
    }
  }
  if (!snapshot) {
    return {
      level: lastError ? "error" : "idle",
      summary: lastError ? `额度查询失败：${lastError}` : "还没有额度数据",
      detail: { ...baseDetail, snapshot: null },
      lastError,
    }
  }
  const decision = stopDecision(options, snapshot.remainingMs, snapshot.remainingPercent)
  const summary = [
    `5 小时窗口还剩 ${formatDuration(snapshot.remainingMs)}（${percentText(snapshot.remainingPercent)}），${formatClock(snapshot.windowEnd)} 结束`,
    `本周还剩 ${formatDuration(snapshot.weeklyRemainingMs)}（${percentText(snapshot.weeklyRemainingPercent)}）`,
  ].join("；")
  return {
    level: lastError ? "error" : decision.stop ? "warning" : "ok",
    summary: lastError ? `额度查询失败：${lastError}` : summary,
    detail: { ...baseDetail, snapshot: snapshot as unknown as Record<string, unknown> },
    lastError,
    checkedAt: snapshot.fetchedAt,
  }
}

/**
 * MiniMax 额度 provider。
 *
 * 轮询 5 小时窗口的剩余额度，降到触发阈值时开任务，
 * 快用尽时停任务；窗口内同一轮只触发一次，任务提前结束时可再开下一个。
 */
export const minimaxProvider = defineProvider<MinimaxOptions>({
  id: "minimax",
  title: "MiniMax 额度",
  optionsSchema: minimaxOptionsSchema,
  create(ctx: ProviderContext<MinimaxOptions>): ProviderInstance<MinimaxOptions> {
    let snapshot: QuotaSnapshot | null = null
    let lastError: string | null = null
    let lastQuotaCheckAt = 0
    const log = ctx.logger
    const refresh = () => ctx.setStatus(buildView(ctx.options, snapshot, lastError))

    const startTask = async (
      windowEnd: number,
      remainingMs: number,
      force: boolean,
    ): Promise<TaskResult> => {
      const result = await ctx.tasks.start(ctx.task, {
        key: String(windowEnd),
        force,
        replaceActive: true,
        metadata: { windowEnd, remainingMs },
      })
      if (!result.skipped && result.sessionID && windowEnd > 0) {
        await ctx.state.set("last-window", windowEnd)
      }
      return result
    }

    /** 正在跑的任务结束后，趁额度还剩就开下一个。 */
    const maybeContinue = async (): Promise<void> => {
      const active = await ctx.tasks.active()
      if (!active) return
      let state
      try {
        state = await ctx.tasks.state(active.sessionID)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        log.warn("读取任务状态失败", { sessionID: active.sessionID, error: message })
        return
      }
      if (state && (state.running || !state.completed)) return

      await ctx.tasks.forget()
      log.info("续跑任务已结束，准备开下一个", { sessionID: active.sessionID })
      if (!snapshot) return
      const elapsed = Math.max(0, ctx.now() - snapshot.fetchedAt)
      const remainingMs = Math.max(0, snapshot.remainingMs - elapsed)
      const decision = stopDecision(ctx.options, remainingMs, snapshot.remainingPercent)
      if (decision.stop) {
        log.info("任务已结束，额度不足，不再开下一个", { reason: decision.reason })
        return
      }
      try {
        await startTask(snapshot.windowEnd, remainingMs, true)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        log.error("续跑任务启动失败", { error: message })
        throw error
      }
    }

    /** 额度快用完时把正在跑的任务停掉。 */
    const maybeStop = async (current: QuotaSnapshot): Promise<void> => {
      const decision = stopDecision(ctx.options, current.remainingMs, current.remainingPercent)
      if (!decision.stop) {
        log.debug(decision.reason)
        return
      }
      const active = await ctx.tasks.active()
      if (!active) {
        log.debug(`${decision.reason}，但没有正在跑的任务`)
        return
      }
      log.warn(`额度不足，停掉续跑任务：${decision.reason}`)
      await ctx.tasks.stop(decision.reason)
    }

    /** 按阈值判断要不要续跑。 */
    const maybeTrigger = async (current: QuotaSnapshot): Promise<void> => {
      const stored = await ctx.state.get("last-window")
      const lastWindow = typeof stored === "number" && Number.isFinite(stored) ? stored : null
      const decision = evaluateTrigger({
        remainingMs: current.remainingMs,
        windowEnd: current.windowEnd,
        thresholdMs: hoursToMs(ctx.options.triggerRemainingHours),
        lastTriggeredWindowEnd: lastWindow,
        remainingPercent: current.remainingPercent,
        stopThresholdMs: ctx.options.stopRemainingMinutes * 60_000,
      })
      if (!decision.trigger) {
        log.debug(decision.reason)
        return
      }
      log.info(decision.reason)
      await startTask(current.windowEnd, current.remainingMs, false)
    }

    const checkQuota = async (): Promise<void> => {
      lastQuotaCheckAt = ctx.now()
      try {
        const next = await fetchQuota({
          apiKey: ctx.options.apiKey,
          apiBaseUrl: ctx.options.apiBaseUrl,
          modelName: ctx.options.modelName,
          timeoutMs: ctx.options.requestTimeoutMs,
          now: ctx.now,
        })
        snapshot = next
        lastError = null
        await maybeStop(next)
        await maybeTrigger(next)
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
        log.warn("额度查询失败", { error: lastError })
      }
      refresh()
    }

    return {
      async tick() {
        await maybeContinue()
        const elapsed = ctx.now() - lastQuotaCheckAt
        if (elapsed < ctx.options.intervalSeconds * 1000) {
          refresh()
          return
        }
        await checkQuota()
      },
      async runNow(): Promise<RunResult> {
        try {
          const result = await startTask(snapshot?.windowEnd ?? 0, snapshot?.remainingMs ?? 0, true)
          refresh()
          return { ok: !result.skipped, sessionID: result.sessionID, message: result.reason }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          lastError = message
          log.error("手动续跑失败", { error: message })
          refresh()
          return { ok: false, sessionID: null, message }
        }
      },
      async stop(): Promise<RunResult> {
        const result = await ctx.tasks.stop("手动停掉")
        refresh()
        return { ok: result.stopped, sessionID: result.sessionID, message: result.reason }
      },
      status: () => buildView(ctx.options, snapshot, lastError),
    }
  },
})
