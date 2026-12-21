import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { resolveConfig } from "../src/core/config"
import { adaptProvider, parseProviderOptions } from "../src/core/provider"
import { TokenTaskRuntime } from "../src/core/runtime"
import { minimaxProvider } from "../src/providers/minimax"
import { minimaxOptionsSchema } from "../src/providers/minimax/options"
import type { QuotaSnapshot } from "../src/providers/minimax/api"
import { FakeLogger, FakeSessions, MemoryStorage } from "./helpers"

/** 造一份额度快照。 */
function snapshot(overrides: Partial<QuotaSnapshot> = {}): QuotaSnapshot {
  return {
    modelName: "general",
    windowStart: 1_700_000_000_000,
    windowEnd: 1_700_018_000_000,
    remainingMs: 2 * 60 * 60 * 1000,
    remainingPercent: 50,
    weeklyWindowEnd: 1_700_100_000_000,
    weeklyRemainingMs: 86_400_000,
    weeklyRemainingPercent: 90,
    fetchedAt: Date.now(),
    ...overrides,
  }
}

/** 把快照伪装成 MiniMax 接口响应。 */
function payload(current: QuotaSnapshot): Record<string, unknown> {
  return {
    model_remains: [
      {
        start_time: current.windowStart,
        end_time: current.windowEnd,
        remains_time: current.remainingMs,
        current_interval_remaining_percent: current.remainingPercent ?? undefined,
        weekly_start_time: current.windowStart,
        weekly_end_time: current.weeklyWindowEnd,
        weekly_remains_time: current.weeklyRemainingMs,
        current_weekly_remaining_percent: current.weeklyRemainingPercent ?? undefined,
        model_name: current.modelName,
      },
    ],
    base_resp: { status_code: 0, status_msg: "success" },
  }
}

interface HarnessOptions {
  optionOverrides?: Record<string, unknown>
  lockPath?: string
  failFetch?: boolean
}

/** 用真实的 TokenTaskRuntime + minimax provider 搭测试脚手架。 */
function harness(overrides: HarnessOptions = {}) {
  const logger = new FakeLogger()
  const storage = new MemoryStorage()
  const sessions = new FakeSessions()
  const directory = mkdtempSync(join(tmpdir(), "token-task-monitor-"))
  let current = snapshot()
  const fail = { value: overrides.failFetch === true }
  vi.stubGlobal("fetch", async () => {
    if (fail.value) throw new Error("接口超时")
    return new Response(JSON.stringify(payload(current)), { status: 200 })
  })
  const options = parseProviderOptions(
    minimaxOptionsSchema,
    {
      apiKey: "test-key",
      intervalSeconds: 60,
      triggerRemainingHours: 2,
      stopRemainingMinutes: 5,
      stopRemainingPercent: 0,
      ...overrides.optionOverrides,
    },
    logger,
    "providers[0].options",
  )
  const config = resolveConfig(
    {
      enabled: true,
      providers: [
        {
          type: "minimax",
          id: "minimax",
          task: {
            directory,
            prompt: "继续完成本目录下的证明任务",
            title: "证明任务续跑",
          },
          options,
        },
      ],
    },
    undefined,
    logger,
  )
  const entry = config.providers[0]!
  const runtime = new TokenTaskRuntime({
    config,
    directory: mkdtempSync(join(tmpdir(), "token-task-fallback-")),
    logger,
    storage,
    sessions,
    owner: "test-owner",
    providers: [{ entry, definition: adaptProvider(minimaxProvider), options }],
    lockPath: overrides.lockPath ?? join(directory, "monitor.lock"),
    tickMs: 3_000,
  })
  return {
    runtime,
    sessions,
    storage,
    logger,
    directory,
    setQuota: (next: QuotaSnapshot) => {
      current = next
    },
    setFail: (value: boolean) => {
      fail.value = value
    },
  }
}

/** 让调度循环再跑一轮。 */
async function tick(times = 60_000): Promise<void> {
  await vi.advanceTimersByTimeAsync(times)
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("TokenTaskRuntime + minimax provider", () => {
  it("额度降到阈值以下时自动开一个会话", async () => {
    vi.useFakeTimers()
    const h = harness()
    h.setQuota(snapshot({ remainingMs: 90 * 60_000, remainingPercent: 25 }))

    await h.runtime.start()

    expect(h.sessions.created).toHaveLength(1)
    expect(h.sessions.prompts).toHaveLength(1)
    expect(h.sessions.prompts[0]?.text).toContain("继续完成本目录下的证明任务")
    const status = await h.runtime.status()
    expect(status.enabled).toBe(true)
    const provider = status.providers[0]!
    expect(provider.activeSessionID).toBe("ses_1")
    expect(provider.lastSessionID).toBe("ses_1")
    await h.runtime.dispose()
  })

  it("额度还充足时不开会话", async () => {
    vi.useFakeTimers()
    const h = harness()
    h.setQuota(snapshot({ remainingMs: 3 * 60 * 60 * 1000, remainingPercent: 80 }))

    await h.runtime.start()

    expect(h.sessions.created).toHaveLength(0)
    await h.runtime.dispose()
  })

  it("额度用尽时不开会话", async () => {
    vi.useFakeTimers()
    const h = harness()
    h.setQuota(snapshot({ remainingMs: 60_000, remainingPercent: 0 }))

    await h.runtime.start()

    expect(h.sessions.created).toHaveLength(0)
    await h.runtime.dispose()
  })

  it("同一额度窗口不会重复开会话", async () => {
    vi.useFakeTimers()
    const h = harness()
    h.setQuota(snapshot({ remainingMs: 90 * 60_000, remainingPercent: 25 }))

    await h.runtime.start()
    await tick()

    expect(h.sessions.created).toHaveLength(1)
    await h.runtime.dispose()
  })

  it("额度快用完时停掉正在跑的任务", async () => {
    vi.useFakeTimers()
    const h = harness()
    h.setQuota(snapshot({ remainingMs: 90 * 60_000, remainingPercent: 25 }))
    await h.runtime.start()
    expect(h.sessions.created).toHaveLength(1)

    h.setQuota(snapshot({ remainingMs: 60_000, remainingPercent: 5 }))
    await tick()

    expect(h.sessions.interrupted).toEqual(["ses_1"])
    const provider = (await h.runtime.status()).providers[0]!
    expect(provider.activeSessionID).toBeNull()
    expect(provider.lastStopReason).toContain("即将耗尽")
    expect(provider.lastStopAt).not.toBeNull()
    await h.runtime.dispose()
  })

  it("额度百分比掉到阈值以下时停掉任务", async () => {
    vi.useFakeTimers()
    const h = harness({ optionOverrides: { stopRemainingPercent: 5 } })
    h.setQuota(snapshot({ remainingMs: 90 * 60_000, remainingPercent: 25 }))
    await h.runtime.start()

    h.setQuota(snapshot({ remainingMs: 60 * 60_000, remainingPercent: 2 }))
    await tick()

    expect(h.sessions.interrupted).toEqual(["ses_1"])
    await h.runtime.dispose()
  })

  it("关掉开关会停掉正在跑的任务", async () => {
    vi.useFakeTimers()
    const h = harness()
    h.setQuota(snapshot({ remainingMs: 90 * 60_000, remainingPercent: 25 }))
    await h.runtime.start()
    expect(h.sessions.created).toHaveLength(1)

    await h.runtime.setEnabled(false)

    expect(h.sessions.interrupted).toEqual(["ses_1"])
    const status = await h.runtime.status()
    expect(status.enabled).toBe(false)
    expect(status.providers[0]?.activeSessionID).toBeNull()
    await h.runtime.dispose()
  })

  it("手动续跑不看额度", async () => {
    vi.useFakeTimers()
    const h = harness()
    h.setQuota(snapshot({ remainingMs: 5 * 60 * 60 * 1000, remainingPercent: 90 }))

    await h.runtime.start()
    expect(h.sessions.created).toHaveLength(0)

    const result = await h.runtime.runNow()

    expect(result.ok).toBe(true)
    expect(result.sessionID).toBe("ses_1")
    expect(h.sessions.created).toHaveLength(1)
    await h.runtime.dispose()
  })

  it("手动停手会中断会话", async () => {
    vi.useFakeTimers()
    const h = harness()
    h.setQuota(snapshot({ remainingMs: 90 * 60_000, remainingPercent: 25 }))
    await h.runtime.start()

    const result = await h.runtime.stopTask()

    expect(result.ok).toBe(true)
    expect(h.sessions.interrupted).toEqual(["ses_1"])
    await h.runtime.dispose()
  })

  it("任务提前结束后自动开下一个", async () => {
    vi.useFakeTimers()
    const h = harness()
    h.setQuota(snapshot({ remainingMs: 90 * 60_000, remainingPercent: 25 }))
    await h.runtime.start()
    expect(h.sessions.created).toHaveLength(1)

    h.sessions.finish("ses_1")
    await tick()

    expect(h.sessions.created).toHaveLength(2)
    expect(h.sessions.prompts).toHaveLength(2)
    const provider = (await h.runtime.status()).providers[0]!
    expect(provider.activeSessionID).toBe("ses_2")
    await h.runtime.dispose()
  })

  it("任务还在跑时不会重复开新任务", async () => {
    vi.useFakeTimers()
    const h = harness()
    h.setQuota(snapshot({ remainingMs: 90 * 60_000, remainingPercent: 25 }))
    await h.runtime.start()
    expect(h.sessions.created).toHaveLength(1)

    await tick()

    expect(h.sessions.created).toHaveLength(1)
    await h.runtime.dispose()
  })

  it("任务结束时额度已经到停手阈值，不再开下一个", async () => {
    vi.useFakeTimers()
    const h = harness({ optionOverrides: { stopRemainingPercent: 30 } })
    h.setQuota(snapshot({ remainingMs: 90 * 60_000, remainingPercent: 25 }))
    await h.runtime.start()
    expect(h.sessions.created).toHaveLength(1)

    h.sessions.finish("ses_1")
    await tick()

    expect(h.sessions.created).toHaveLength(1)
    const provider = (await h.runtime.status()).providers[0]!
    expect(provider.activeSessionID).toBeNull()
    await h.runtime.dispose()
  })

  it("关掉开关后任务结束也不会开下一个", async () => {
    vi.useFakeTimers()
    const h = harness()
    h.setQuota(snapshot({ remainingMs: 90 * 60_000, remainingPercent: 25 }))
    await h.runtime.start()
    expect(h.sessions.created).toHaveLength(1)

    await h.runtime.setEnabled(false)
    h.sessions.finish("ses_1")
    await tick()

    expect(h.sessions.created).toHaveLength(1)
    await h.runtime.dispose()
  })

  it("额度查询失败时记下错误，不影响监控", async () => {
    vi.useFakeTimers()
    const h = harness({ failFetch: true })

    await h.runtime.start()

    const provider = (await h.runtime.status()).providers[0]!
    expect(provider.lastError).toContain("接口超时")
    expect(provider.detail?.snapshot).toBeNull()
    await h.runtime.dispose()
  })

  it("第二个实例抢不到锁就不查额度", async () => {
    vi.useFakeTimers()
    const directory = mkdtempSync(join(tmpdir(), "token-task-lock-"))
    const lockPath = join(directory, "monitor.lock")
    const first = harness({ lockPath })
    const second = harness({ lockPath })
    first.setQuota(snapshot({ remainingMs: 90 * 60_000, remainingPercent: 25 }))
    second.setQuota(snapshot({ remainingMs: 90 * 60_000, remainingPercent: 25 }))

    await first.runtime.start()
    await second.runtime.start()

    expect(first.sessions.created).toHaveLength(1)
    expect(second.sessions.created).toHaveLength(0)
    expect((await second.runtime.status()).owner).toBe(false)
    await first.runtime.dispose()
    await second.runtime.dispose()
  })
})
