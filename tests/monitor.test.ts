import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { defaultConfig } from "../src/config"
import type { QuotaSnapshot } from "../src/minimax"
import { TokenTaskMonitor, type MonitorOptions } from "../src/monitor"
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

/** 监控测试用的脚手架。 */
function harness(overrides: Partial<MonitorOptions> = {}) {
  const logger = new FakeLogger()
  const storage = new MemoryStorage()
  const sessions = new FakeSessions()
  const directory = mkdtempSync(join(tmpdir(), "token-task-monitor-"))
  let current = snapshot()
  const monitor = new TokenTaskMonitor({
    config: {
      ...defaultConfig(),
      enabled: true,
      intervalSeconds: 60,
      triggerRemainingHours: 2,
      stopRemainingMinutes: 5,
      stopRemainingPercent: 0,
    },
    directory,
    logger,
    storage,
    sessions,
    owner: "test-owner",
    lockPath: join(directory, "monitor.lock"),
    tickMs: 3_000,
    fetchQuota: async () => current,
    ...overrides,
  })
  return {
    monitor,
    sessions,
    storage,
    logger,
    directory,
    setQuota: (next: QuotaSnapshot) => {
      current = next
    },
  }
}

/** 让监控再跑一轮循环。 */
async function tick(times = 60_000): Promise<void> {
  await vi.advanceTimersByTimeAsync(times)
}

afterEach(() => {
  vi.useRealTimers()
})

describe("TokenTaskMonitor", () => {
  it("额度降到阈值以下时自动开一个会话", async () => {
    vi.useFakeTimers()
    const h = harness()
    h.setQuota(snapshot({ remainingMs: 90 * 60_000, remainingPercent: 25 }))

    await h.monitor.start()

    expect(h.sessions.created).toHaveLength(1)
    expect(h.sessions.prompts).toHaveLength(1)
    expect(h.sessions.prompts[0]?.text).toContain("继续完成本目录下的证明任务")
    const status = await h.monitor.status()
    expect(status.enabled).toBe(true)
    expect(status.activeSessionID).toBe("ses_1")
    expect(status.lastSessionID).toBe("ses_1")
    await h.monitor.stop()
  })

  it("额度还充足时不开会话", async () => {
    vi.useFakeTimers()
    const h = harness()
    h.setQuota(snapshot({ remainingMs: 3 * 60 * 60 * 1000, remainingPercent: 80 }))

    await h.monitor.start()

    expect(h.sessions.created).toHaveLength(0)
    await h.monitor.stop()
  })

  it("额度用尽时不开会话", async () => {
    vi.useFakeTimers()
    const h = harness()
    h.setQuota(snapshot({ remainingMs: 60_000, remainingPercent: 0 }))

    await h.monitor.start()

    expect(h.sessions.created).toHaveLength(0)
    await h.monitor.stop()
  })

  it("同一额度窗口不会重复开会话", async () => {
    vi.useFakeTimers()
    const h = harness()
    h.setQuota(snapshot({ remainingMs: 90 * 60_000, remainingPercent: 25 }))

    await h.monitor.start()
    await tick()

    expect(h.sessions.created).toHaveLength(1)
    await h.monitor.stop()
  })

  it("额度快用完时停掉正在跑的任务", async () => {
    vi.useFakeTimers()
    const h = harness()
    h.setQuota(snapshot({ remainingMs: 90 * 60_000, remainingPercent: 25 }))
    await h.monitor.start()
    expect(h.sessions.created).toHaveLength(1)

    h.setQuota(snapshot({ remainingMs: 60_000, remainingPercent: 5 }))
    await tick()

    expect(h.sessions.interrupted).toEqual(["ses_1"])
    const status = await h.monitor.status()
    expect(status.activeSessionID).toBeNull()
    expect(status.lastStopReason).toContain("即将耗尽")
    expect(status.lastStopAt).not.toBeNull()
    await h.monitor.stop()
  })

  it("额度百分比掉到阈值以下时停掉任务", async () => {
    vi.useFakeTimers()
    const h = harness({
      config: {
        ...defaultConfig(),
        enabled: true,
        intervalSeconds: 60,
        triggerRemainingHours: 2,
        stopRemainingMinutes: 5,
        stopRemainingPercent: 5,
      },
    })
    h.setQuota(snapshot({ remainingMs: 90 * 60_000, remainingPercent: 25 }))
    await h.monitor.start()

    h.setQuota(snapshot({ remainingMs: 60 * 60_000, remainingPercent: 2 }))
    await tick()

    expect(h.sessions.interrupted).toEqual(["ses_1"])
    await h.monitor.stop()
  })

  it("关掉开关会停掉正在跑的任务", async () => {
    vi.useFakeTimers()
    const h = harness()
    h.setQuota(snapshot({ remainingMs: 90 * 60_000, remainingPercent: 25 }))
    await h.monitor.start()
    expect(h.sessions.created).toHaveLength(1)

    await h.monitor.setEnabled(false)

    expect(h.sessions.interrupted).toEqual(["ses_1"])
    const status = await h.monitor.status()
    expect(status.enabled).toBe(false)
    expect(status.activeSessionID).toBeNull()
    await h.monitor.stop()
  })

  it("手动续跑不看额度", async () => {
    vi.useFakeTimers()
    const h = harness()
    h.setQuota(snapshot({ remainingMs: 5 * 60 * 60 * 1000, remainingPercent: 90 }))

    await h.monitor.start()
    expect(h.sessions.created).toHaveLength(0)

    const result = await h.monitor.runNow()

    expect(result.ok).toBe(true)
    expect(result.sessionID).toBe("ses_1")
    expect(h.sessions.created).toHaveLength(1)
    await h.monitor.stop()
  })

  it("手动停手会中断会话", async () => {
    vi.useFakeTimers()
    const h = harness()
    h.setQuota(snapshot({ remainingMs: 90 * 60_000, remainingPercent: 25 }))
    await h.monitor.start()

    const result = await h.monitor.stopNow()

    expect(result.ok).toBe(true)
    expect(h.sessions.interrupted).toEqual(["ses_1"])
    await h.monitor.stop()
  })

  it("任务提前结束后自动开下一个", async () => {
    vi.useFakeTimers()
    const h = harness()
    h.setQuota(snapshot({ remainingMs: 90 * 60_000, remainingPercent: 25 }))
    await h.monitor.start()
    expect(h.sessions.created).toHaveLength(1)

    h.sessions.finish("ses_1")
    await tick()

    expect(h.sessions.created).toHaveLength(2)
    expect(h.sessions.prompts).toHaveLength(2)
    const status = await h.monitor.status()
    expect(status.activeSessionID).toBe("ses_2")
    await h.monitor.stop()
  })

  it("任务还在跑时不会重复开新任务", async () => {
    vi.useFakeTimers()
    const h = harness()
    h.setQuota(snapshot({ remainingMs: 90 * 60_000, remainingPercent: 25 }))
    await h.monitor.start()
    expect(h.sessions.created).toHaveLength(1)

    await tick()

    expect(h.sessions.created).toHaveLength(1)
    await h.monitor.stop()
  })

  it("任务结束时额度已经到停手阈值，不再开下一个", async () => {
    vi.useFakeTimers()
    const h = harness({
      config: {
        ...defaultConfig(),
        enabled: true,
        intervalSeconds: 60,
        triggerRemainingHours: 2,
        stopRemainingMinutes: 5,
        stopRemainingPercent: 30,
      },
    })
    h.setQuota(snapshot({ remainingMs: 90 * 60_000, remainingPercent: 25 }))
    await h.monitor.start()
    expect(h.sessions.created).toHaveLength(1)

    h.sessions.finish("ses_1")
    await tick()

    expect(h.sessions.created).toHaveLength(1)
    const status = await h.monitor.status()
    expect(status.activeSessionID).toBeNull()
    await h.monitor.stop()
  })

  it("关掉开关后任务结束也不会开下一个", async () => {
    vi.useFakeTimers()
    const h = harness()
    h.setQuota(snapshot({ remainingMs: 90 * 60_000, remainingPercent: 25 }))
    await h.monitor.start()
    expect(h.sessions.created).toHaveLength(1)

    await h.monitor.setEnabled(false)
    h.sessions.finish("ses_1")
    await tick()

    expect(h.sessions.created).toHaveLength(1)
    await h.monitor.stop()
  })

  it("额度查询失败时记下错误，不影响监控", async () => {
    vi.useFakeTimers()
    const h = harness({
      fetchQuota: async () => {
        throw new Error("接口超时")
      },
    })

    await h.monitor.start()

    const status = await h.monitor.status()
    expect(status.lastError).toContain("接口超时")
    expect(status.quota).toBeNull()
    await h.monitor.stop()
  })

  it("第二个实例抢不到锁就不查额度", async () => {
    vi.useFakeTimers()
    const directory = mkdtempSync(join(tmpdir(), "token-task-lock-"))
    const lockPath = join(directory, "monitor.lock")
    const first = harness({ lockPath })
    const second = harness({ lockPath })
    first.setQuota(snapshot({ remainingMs: 90 * 60_000, remainingPercent: 25 }))
    second.setQuota(snapshot({ remainingMs: 90 * 60_000, remainingPercent: 25 }))

    await first.monitor.start()
    await second.monitor.start()

    expect(first.sessions.created).toHaveLength(1)
    expect(second.sessions.created).toHaveLength(0)
    expect((await second.monitor.status()).owner).toBe(false)
    await first.monitor.stop()
    await second.monitor.stop()
  })
})
