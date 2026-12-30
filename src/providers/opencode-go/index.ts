import { defineProvider } from "../../core/provider"
import type { ProviderContext, ProviderInstance, ProviderStatusView } from "../../core/provider"
import type { RunResult } from "../../core/status"
import type { JsonValue, TaskResult } from "../../core/types"
import { formatClock } from "../../format"
import { fetchQuota, type QuotaSnapshot } from "./api"
import { findOpenCodeGoCredential } from "./credentials"
import { openCodeGoOptionsSchema, type OpenCodeGoOptions } from "./options"
import { evaluateQuota, type QuotaDecision } from "./policy"

const SUPPRESSED_KEY = "suppressed-signature"

function taskMetadata(
  snapshot: QuotaSnapshot | null,
  decision: QuotaDecision | null,
  signature: string,
): Record<string, JsonValue> {
  const metadata: Record<string, JsonValue> = { signature }
  if (snapshot) {
    metadata.monthlyPercent = snapshot.monthly.percent
    metadata.weeklyPercent = snapshot.weekly.percent
    metadata.rollingPercent = snapshot.rolling.percent
    metadata.monthlyResetsAt = snapshot.monthly.resetsAt
    metadata.weeklyResetsAt = snapshot.weekly.resetsAt
    metadata.rollingResetsAt = snapshot.rolling.resetsAt
  }
  if (decision) {
    metadata.maxSpendable = decision.maxSpendable
    metadata.projectedUnused = decision.projectedUnused
  }
  return metadata
}

function meterText(remaining: number, cap: number, percent: number, resetAt: number): string {
  return `还剩 ${remaining.toFixed(1)}/${cap}（已用 ${percent}%，${formatClock(resetAt)} 重置）`
}

/** 根据快照、预测和错误拼出状态视图。 */
function buildView(
  options: OpenCodeGoOptions,
  snapshot: QuotaSnapshot | null,
  lastError: string | null,
  now: number,
  credentialSource: string | null,
): ProviderStatusView {
  const apiKeyConfigured = options.apiKey.trim().length > 0 || credentialSource !== null
  const baseDetail = { apiKeyConfigured, apiKeySource: credentialSource }
  if (!apiKeyConfigured && !snapshot) {
    return {
      level: lastError ? "error" : "warning",
      summary: lastError
        ? `额度查询失败：${lastError}`
        : "没有找到 OpenCode Go 的 API Key，查不到额度",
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
  const decision = evaluateQuota(snapshot, now, {
    stopRemainingPercent: options.stopRemainingPercent,
    leadMs: options.triggerLeadMinutes * 60_000,
  })
  const summary = [
    `月额度${meterText(decision.remaining.monthly, 100, snapshot.monthly.percent, snapshot.monthly.resetsAt)}`,
    `本周${meterText(decision.remaining.weekly, 50, snapshot.weekly.percent, snapshot.weekly.resetsAt)}`,
    `5 小时${meterText(decision.remaining.rolling, 20, snapshot.rolling.percent, snapshot.rolling.resetsAt)}`,
    `到月重置最多还能花 ${decision.maxSpendable.toFixed(1)}，预计剩 ${decision.projectedUnused.toFixed(1)}`,
  ].join("；")
  const level = lastError
    ? "error"
    : decision.stop || decision.projectedUnused > 0
      ? "warning"
      : "ok"
  return {
    level,
    summary: lastError ? `额度查询失败：${lastError}` : summary,
    detail: {
      ...baseDetail,
      snapshot: snapshot as unknown as Record<string, unknown>,
      decision: decision as unknown as Record<string, unknown>,
    },
    lastError,
    checkedAt: snapshot.fetchedAt,
  }
}

/** 显式配置优先，否则复用 OpenCode 里 OpenCode Go provider 的密钥。 */
async function resolveCredential(
  ctx: ProviderContext<OpenCodeGoOptions>,
): Promise<{ apiKey: string; source: string }> {
  const explicit = ctx.options.apiKey.trim()
  if (explicit) return { apiKey: explicit, source: "options" }
  let providers
  try {
    providers = await ctx.listHostProviders()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`读取 OpenCode provider 配置失败：${message}`)
  }
  const found = findOpenCodeGoCredential(providers)
  if (!found) {
    throw new Error(
      "没有找到 OpenCode Go 的 API Key，请确认 OpenCode 里已配置 OpenCode Go provider",
    )
  }
  return { apiKey: found.apiKey, source: `opencode:${found.providerID}` }
}

/**
 * OpenCode Go 额度 provider。
 *
 * 关注月额度是否会被三档限额（5 小时 1/5、周 1/2）卡住花不完：
 * 预测从触发时刻到月重置最多还能花多少，不够花完月额度时就开任务。
 */
export const openCodeGoProvider = defineProvider<OpenCodeGoOptions>({
  id: "opencode-go",
  title: "OpenCode Go 额度",
  optionsSchema: openCodeGoOptionsSchema,
  create(ctx: ProviderContext<OpenCodeGoOptions>): ProviderInstance<OpenCodeGoOptions> {
    let snapshot: QuotaSnapshot | null = null
    let lastError: string | null = null
    let lastQuotaCheckAt = 0
    let credentialSource: string | null = ctx.options.apiKey.trim() ? "options" : null
    const log = ctx.logger
    const evaluate = (current: QuotaSnapshot) =>
      evaluateQuota(current, ctx.now(), {
        stopRemainingPercent: ctx.options.stopRemainingPercent,
        leadMs: ctx.options.triggerLeadMinutes * 60_000,
      })
    const refresh = () =>
      ctx.setStatus(buildView(ctx.options, snapshot, lastError, ctx.now(), credentialSource))

    const startTask = async (source: QuotaSnapshot | null, force: boolean): Promise<TaskResult> => {
      const decision = source ? evaluate(source) : null
      const signature = decision?.signature ?? "manual"
      const result = await ctx.tasks.start(ctx.task, {
        force,
        replaceActive: true,
        metadata: taskMetadata(source, decision, signature),
      })
      if (!result.skipped) {
        await ctx.state.remove(SUPPRESSED_KEY)
      }
      return result
    }

    /** 正在跑的任务结束后，若月额度仍会花不完就再开下一个。 */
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
      log.info("续跑任务已结束，刷新额度后决定是否开下一个", { sessionID: active.sessionID })
      await checkQuota()
    }

    /** 三档额度任一用尽时把正在跑的任务停掉。 */
    const maybeStop = async (current: QuotaSnapshot): Promise<void> => {
      const decision = evaluate(current)
      if (!decision.stop) {
        log.debug(decision.reason)
        return
      }
      const active = await ctx.tasks.active()
      if (!active) {
        log.debug(`${decision.stopReason ?? decision.reason}，但没有正在跑的任务`)
        return
      }
      const reason = decision.stopReason ?? decision.reason
      log.warn(`额度不足，停掉续跑任务：${reason}`)
      await ctx.tasks.stop(reason)
    }

    /** 月额度有花不完的风险时触发续跑。 */
    const maybeTrigger = async (current: QuotaSnapshot): Promise<void> => {
      const decision = evaluate(current)
      if (!decision.trigger) {
        log.debug(decision.reason)
        return
      }
      const suppressed = await ctx.state.get(SUPPRESSED_KEY)
      if (suppressed === decision.signature) {
        log.debug("本轮手动停手过，等额度状态变化后再触发")
        return
      }
      const active = await ctx.tasks.active()
      if (active) {
        log.debug("已有任务在跑，跳过触发")
        return
      }
      log.info(decision.reason)
      try {
        await startTask(current, false)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        lastError = `续跑任务启动失败：${message}`
        log.error("续跑任务启动失败", { error: message })
      }
    }

    const checkQuota = async (): Promise<void> => {
      lastQuotaCheckAt = ctx.now()
      let credential
      try {
        credential = await resolveCredential(ctx)
        credentialSource = credential.source
      } catch (error) {
        credentialSource = ctx.options.apiKey.trim() ? "options" : null
        lastError = error instanceof Error ? error.message : String(error)
        log.warn("额度查询失败", { error: lastError })
        refresh()
        return
      }
      try {
        const next = await fetchQuota({
          apiKey: credential.apiKey,
          apiBaseUrl: ctx.options.apiBaseUrl,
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
        const elapsed = ctx.now() - lastQuotaCheckAt
        if (elapsed >= ctx.options.intervalSeconds * 1000) {
          await checkQuota()
        }
        await maybeContinue()
        refresh()
      },
      async runNow(): Promise<RunResult> {
        try {
          const result = await startTask(snapshot, true)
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
        if (result.stopped && snapshot) {
          await ctx.state.set(SUPPRESSED_KEY, evaluate(snapshot).signature)
        }
        refresh()
        return { ok: result.stopped, sessionID: result.sessionID, message: result.reason }
      },
      status: () => buildView(ctx.options, snapshot, lastError, ctx.now(), credentialSource),
    }
  },
})
