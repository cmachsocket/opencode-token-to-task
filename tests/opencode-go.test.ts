import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { resolveConfig } from "../src/core/config"
import { adaptProvider, parseProviderOptions } from "../src/core/provider"
import { TokenTaskRuntime } from "../src/core/runtime"
import type { HostProviderInfo } from "../src/core/types"
import {
  fetchQuota,
  parseQuotaPayload,
  type QuotaMeter,
  type QuotaSnapshot,
} from "../src/providers/opencode-go/api"
import { findOpenCodeGoCredential } from "../src/providers/opencode-go/credentials"
import { openCodeGoOptionsSchema } from "../src/providers/opencode-go/options"
import { evaluateQuota, maxSpendableUntilMonthlyReset } from "../src/providers/opencode-go/policy"
import { openCodeGoProvider } from "../src/providers/opencode-go"
import { FakeLogger, FakeSessions, MemoryStorage } from "./helpers"

const NOW = Date.UTC(2026, 11, 22, 12, 0, 0)
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

/** 造一个额度档位。 */
function meter(percent: number, resetsAt: number, status = "ok"): QuotaMeter {
  return { status, percent, resetsAt }
}

/** 造一份三档额度快照。 */
function snapshot(overrides: Partial<QuotaSnapshot> = {}): QuotaSnapshot {
  return {
    rolling: meter(0, NOW + 5 * HOUR),
    weekly: meter(0, NOW + 3 * DAY),
    monthly: meter(0, NOW + 10 * DAY),
    fetchedAt: NOW,
    ...overrides,
  }
}

/** 把快照伪装成 OpenCode Go 接口响应。 */
function payload(current: QuotaSnapshot): Record<string, unknown> {
  const encode = (item: QuotaMeter) => ({
    status: item.status,
    percent: item.percent,
    resetsAt: new Date(item.resetsAt).toISOString(),
  })
  return {
    usage: {
      rolling: encode(current.rolling),
      weekly: encode(current.weekly),
      monthly: encode(current.monthly),
    },
  }
}

describe("parseQuotaPayload", () => {
  it("解析三档用量并把重置时间转成毫秒", () => {
    const parsed = parseQuotaPayload(payload(snapshot()), () => NOW)
    expect(parsed.rolling.percent).toBe(0)
    expect(parsed.weekly.percent).toBe(0)
    expect(parsed.monthly.percent).toBe(0)
    expect(parsed.monthly.resetsAt).toBe(NOW + 10 * DAY)
    expect(parsed.fetchedAt).toBe(NOW)
  })

  it("响应格式不对时报错", () => {
    expect(() => parseQuotaPayload({ usage: { monthly: {} } })).toThrow("额度响应格式不对")
  })

  it("重置时间非法时报错", () => {
    const raw = payload(snapshot())
    const usage = raw.usage as { monthly: { resetsAt: string } }
    usage.monthly.resetsAt = "not-a-date"
    expect(() => parseQuotaPayload(raw)).toThrow("额度响应格式不对")
  })
})

describe("fetchQuota", () => {
  it("请求用量接口并带上 Authorization、Accept 和 User-Agent", async () => {
    let seenURL = ""
    let seenHeaders: Record<string, string> = {}
    const result = await fetchQuota({
      apiKey: "secret-key",
      apiBaseUrl: "https://example.com/",
      timeoutMs: 1000,
      now: () => NOW,
      fetchImpl: (async (url: string, init: { headers: Record<string, string> }) => {
        seenURL = url
        seenHeaders = init.headers
        return new Response(JSON.stringify(payload(snapshot())), { status: 200 })
      }) as unknown as typeof fetch,
    })
    expect(seenURL).toBe("https://example.com/v1/usage")
    expect(seenHeaders.Authorization).toBe("Bearer secret-key")
    expect(seenHeaders.Accept).toBe("application/json")
    expect(seenHeaders["User-Agent"]).toBeTruthy()
    expect(result.monthly.resetsAt).toBe(NOW + 10 * DAY)
  })

  it("HTTP 报错时带上状态码和错误信息", async () => {
    await expect(
      fetchQuota({
        apiKey: "secret-key",
        apiBaseUrl: "https://example.com",
        timeoutMs: 1000,
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              type: "error",
              error: { type: "EntitlementError", message: "OpenCode Go subscription required." },
            }),
            { status: 403 },
          )) as unknown as typeof fetch,
      }),
    ).rejects.toThrow("HTTP 403：OpenCode Go subscription required.")
  })

  it("响应不是合法 JSON 时报错", async () => {
    await expect(
      fetchQuota({
        apiKey: "secret-key",
        apiBaseUrl: "https://example.com",
        timeoutMs: 1000,
        fetchImpl: (async () =>
          new Response("not json", { status: 200 })) as unknown as typeof fetch,
      }),
    ).rejects.toThrow("不是合法的 JSON")
  })
})

describe("OpenCode Go 额度预测", () => {
  it("额度充足时不触发", () => {
    const decision = evaluateQuota(
      snapshot({
        weekly: meter(0, NOW + 3 * DAY),
        monthly: meter(10, NOW + 10 * DAY),
      }),
      NOW,
      { stopRemainingPercent: 0, leadMs: 0 },
    )
    expect(decision.maxSpendable).toBeCloseTo(90, 5)
    expect(decision.projectedUnused).toBeCloseTo(0, 5)
    expect(decision.trigger).toBe(false)
    expect(decision.stop).toBe(false)
  })

  it("周额度卡住导致月额度花不完时触发", () => {
    const decision = evaluateQuota(
      snapshot({
        weekly: meter(80, NOW + 5 * DAY),
        monthly: meter(0, NOW + 2 * DAY),
      }),
      NOW,
      { stopRemainingPercent: 0, leadMs: 0 },
    )
    expect(decision.maxSpendable).toBeCloseTo(10, 5)
    expect(decision.projectedUnused).toBeCloseTo(90, 5)
    expect(decision.trigger).toBe(true)
  })

  it("5 小时窗口卡住导致月额度花不完时触发", () => {
    const decision = evaluateQuota(
      snapshot({
        rolling: meter(75, NOW + 4 * HOUR),
        monthly: meter(0, NOW + HOUR),
      }),
      NOW,
      { stopRemainingPercent: 0, leadMs: 0 },
    )
    expect(decision.maxSpendable).toBeCloseTo(5, 5)
    expect(decision.projectedUnused).toBeCloseTo(95, 5)
    expect(decision.trigger).toBe(true)
  })

  it("周额度重置后能接着花，不触发", () => {
    const decision = evaluateQuota(
      snapshot({
        weekly: meter(80, NOW + DAY),
        monthly: meter(40, NOW + 5 * DAY),
      }),
      NOW,
      { stopRemainingPercent: 0, leadMs: 0 },
    )
    expect(decision.maxSpendable).toBeCloseTo(60, 5)
    expect(decision.projectedUnused).toBeCloseTo(0, 5)
    expect(decision.trigger).toBe(false)
  })

  it("滚动窗口释放后可以再花一轮", () => {
    const max = maxSpendableUntilMonthlyReset(
      snapshot({
        rolling: meter(100, NOW + 2 * HOUR),
        weekly: meter(0, NOW + 5 * DAY),
        monthly: meter(60, NOW + DAY),
      }),
      NOW,
    )
    expect(max).toBeCloseTo(40, 5)
  })

  it("预留时间超过距离月重置的时间时不触发", () => {
    const decision = evaluateQuota(
      snapshot({
        rolling: meter(75, NOW + 4 * HOUR),
        monthly: meter(0, NOW + HOUR),
      }),
      NOW,
      { stopRemainingPercent: 0, leadMs: 2 * HOUR },
    )
    expect(decision.trigger).toBe(false)
    expect(decision.reason).toContain("不足预留时间")
  })

  it("任一档用尽时停手且不触发", () => {
    const monthly = evaluateQuota(
      snapshot({ monthly: meter(100, NOW + DAY, "rate-limited") }),
      NOW,
      { stopRemainingPercent: 0, leadMs: 0 },
    )
    expect(monthly.stop).toBe(true)
    expect(monthly.stopReason).toContain("月额度")
    expect(monthly.trigger).toBe(false)

    const rolling = evaluateQuota(snapshot({ rolling: meter(100, NOW + HOUR) }), NOW, {
      stopRemainingPercent: 0,
      leadMs: 0,
    })
    expect(rolling.stop).toBe(true)
    expect(rolling.stopReason).toContain("5 小时额度")

    const weekly = evaluateQuota(
      snapshot({ weekly: meter(0, NOW + 5 * DAY, "rate-limited") }),
      NOW,
      { stopRemainingPercent: 0, leadMs: 0 },
    )
    expect(weekly.stop).toBe(true)
    expect(weekly.stopReason).toContain("本周额度")
  })

  it("月额度低于停手阈值时停手", () => {
    const decision = evaluateQuota(snapshot({ monthly: meter(95, NOW + DAY) }), NOW, {
      stopRemainingPercent: 10,
      leadMs: 0,
    })
    expect(decision.stop).toBe(true)
    expect(decision.stopReason).toContain("停手阈值")
  })
})

describe("findOpenCodeGoCredential", () => {
  it("按 OpenCode Go 的 baseURL 找到密钥，忽略普通 OpenCode provider", () => {
    const credential = findOpenCodeGoCredential([
      { id: "minimax-cn", name: "MiniMax", settings: { apiKey: "minimax-key" } },
      {
        id: "opencode",
        name: "OpenCode API",
        settings: { baseURL: "https://opencode.ai/inference/openai/v1" },
      },
      {
        id: "custom-go",
        name: "Custom Name",
        activation: "enabled",
        settings: { baseURL: "https://opencode.ai/zen/go/v1", apiKey: "go-key" },
      },
    ])
    expect(credential).toEqual({ apiKey: "go-key", providerID: "custom-go" })
  })

  it("没有匹配 baseURL 时按名称找到密钥", () => {
    const credential = findOpenCodeGoCredential([
      {
        id: "my-go",
        name: "OpenCode Go",
        settings: { baseURL: "https://example.com/v1", apiKey: "name-key" },
      },
    ])
    expect(credential).toEqual({ apiKey: "name-key", providerID: "my-go" })
  })

  it("没有 OpenCode Go 或没有密钥时返回 null", () => {
    expect(
      findOpenCodeGoCredential([
        {
          id: "opencode3",
          name: "OpenCode Go",
          settings: { baseURL: "https://opencode.ai/zen/go/v1" },
        },
      ]),
    ).toBeNull()
  })
})

interface HarnessOptions {
  optionOverrides?: Record<string, unknown>
  failFetch?: boolean
  hostProviders?: HostProviderInfo[] | (() => Promise<HostProviderInfo[]>)
}

/** 用真实 TokenTaskRuntime + opencode-go provider 搭测试脚手架。 */
function harness(overrides: HarnessOptions = {}) {
  const logger = new FakeLogger()
  const storage = new MemoryStorage()
  const sessions = new FakeSessions()
  const directory = mkdtempSync(join(tmpdir(), "token-task-opencode-go-"))
  let current = snapshot()
  const fail = { value: overrides.failFetch === true }
  const request = { count: 0, authorization: "" }
  vi.stubGlobal("fetch", async (_url: string, init?: { headers?: Record<string, string> }) => {
    request.count += 1
    request.authorization = init?.headers?.Authorization ?? ""
    if (fail.value) throw new Error("接口超时")
    return new Response(JSON.stringify(payload(current)), { status: 200 })
  })
  const options = parseProviderOptions(
    openCodeGoOptionsSchema,
    {
      apiKey: "test-key",
      intervalSeconds: 60,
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
          type: "opencode-go",
          id: "opencode-go",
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
    providers: [{ entry, definition: adaptProvider(openCodeGoProvider), options }],
    lockPath: join(directory, "opencode-go.lock"),
    tickMs: 3_000,
    listHostProviders: async () =>
      typeof overrides.hostProviders === "function"
        ? overrides.hostProviders()
        : (overrides.hostProviders ?? []),
  })
  return {
    runtime,
    sessions,
    logger,
    setQuota: (next: QuotaSnapshot) => {
      current = next
    },
    setFail: (value: boolean) => {
      fail.value = value
    },
    request,
  }
}

async function tick(times = 60_000): Promise<void> {
  await vi.advanceTimersByTimeAsync(times)
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("TokenTaskRuntime + opencode-go provider", () => {
  it("月额度会花不完时自动开一个会话", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const h = harness()
    h.setQuota(
      snapshot({
        weekly: meter(80, NOW + 5 * DAY),
        monthly: meter(0, NOW + 2 * DAY),
      }),
    )

    await h.runtime.start()

    expect(h.sessions.created).toHaveLength(1)
    expect(h.sessions.prompts[0]?.text).toContain("继续完成本目录下的证明任务")
    const status = await h.runtime.status()
    const provider = status.providers[0]!
    expect(provider.activeSessionID).toBe("ses_1")
    expect(provider.summary).toContain("最多还能花")
    expect(provider.level).toBe("warning")
    await h.runtime.dispose()
  })

  it("月额度花得完时不开会话", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const h = harness()
    h.setQuota(
      snapshot({
        weekly: meter(0, NOW + DAY),
        monthly: meter(10, NOW + 10 * DAY),
      }),
    )

    await h.runtime.start()

    expect(h.sessions.created).toHaveLength(0)
    await h.runtime.dispose()
  })

  it("任务还在跑时不会重复开会话", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const h = harness()
    h.setQuota(
      snapshot({
        weekly: meter(80, NOW + 5 * DAY),
        monthly: meter(0, NOW + 2 * DAY),
      }),
    )
    await h.runtime.start()
    await tick()

    expect(h.sessions.created).toHaveLength(1)
    await h.runtime.dispose()
  })

  it("任务提前结束后仍会花不完就自动开下一个", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const h = harness()
    h.setQuota(
      snapshot({
        weekly: meter(80, NOW + 5 * DAY),
        monthly: meter(0, NOW + 2 * DAY),
      }),
    )
    await h.runtime.start()
    expect(h.sessions.created).toHaveLength(1)

    h.sessions.finish("ses_1")
    await tick()

    expect(h.sessions.created).toHaveLength(2)
    await h.runtime.dispose()
  })

  it("任务结束后额度已经花得完就不再开下一个", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const h = harness()
    h.setQuota(
      snapshot({
        weekly: meter(80, NOW + 5 * DAY),
        monthly: meter(0, NOW + 2 * DAY),
      }),
    )
    await h.runtime.start()
    expect(h.sessions.created).toHaveLength(1)

    h.setQuota(
      snapshot({
        weekly: meter(0, NOW + DAY),
        monthly: meter(10, NOW + 10 * DAY),
      }),
    )
    h.sessions.finish("ses_1")
    await tick()

    expect(h.sessions.created).toHaveLength(1)
    const provider = (await h.runtime.status()).providers[0]!
    expect(provider.activeSessionID).toBeNull()
    await h.runtime.dispose()
  })

  it("5 小时额度用尽时停掉正在跑的任务", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const h = harness()
    h.setQuota(
      snapshot({
        weekly: meter(80, NOW + 5 * DAY),
        monthly: meter(0, NOW + 2 * DAY),
      }),
    )
    await h.runtime.start()
    expect(h.sessions.created).toHaveLength(1)

    h.setQuota(
      snapshot({
        rolling: meter(100, NOW + 4 * HOUR, "rate-limited"),
        weekly: meter(80, NOW + 5 * DAY),
        monthly: meter(0, NOW + 2 * DAY),
      }),
    )
    await tick()

    expect(h.sessions.interrupted).toEqual(["ses_1"])
    const provider = (await h.runtime.status()).providers[0]!
    expect(provider.activeSessionID).toBeNull()
    expect(provider.lastStopReason).toContain("5 小时额度")
    await h.runtime.dispose()
  })

  it("月额度到达停手阈值时停掉任务", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const h = harness({ optionOverrides: { stopRemainingPercent: 10 } })
    h.setQuota(
      snapshot({
        weekly: meter(0, NOW + DAY),
        monthly: meter(10, NOW + 10 * DAY),
      }),
    )
    await h.runtime.start()
    const result = await h.runtime.runNow()
    expect(result.ok).toBe(true)

    h.setQuota(snapshot({ monthly: meter(95, NOW + DAY) }))
    await tick()

    expect(h.sessions.interrupted).toEqual(["ses_1"])
    const provider = (await h.runtime.status()).providers[0]!
    expect(provider.lastStopReason).toContain("停手阈值")
    await h.runtime.dispose()
  })

  it("手动续跑不看预测", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const h = harness()
    h.setQuota(
      snapshot({
        weekly: meter(0, NOW + DAY),
        monthly: meter(10, NOW + 10 * DAY),
      }),
    )
    await h.runtime.start()
    expect(h.sessions.created).toHaveLength(0)

    const result = await h.runtime.runNow()

    expect(result.ok).toBe(true)
    expect(result.sessionID).toBe("ses_1")
    expect(h.sessions.created).toHaveLength(1)
    await h.runtime.dispose()
  })

  it("手动停手后同一额度状态下不会立刻重新触发", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const h = harness()
    const base = {
      monthly: meter(0, NOW + HOUR),
      weekly: meter(0, NOW + 5 * DAY),
      rolling: meter(75, NOW + 4 * HOUR),
    }
    h.setQuota(snapshot(base))
    await h.runtime.start()
    expect(h.sessions.created).toHaveLength(1)

    const stopped = await h.runtime.stopTask()
    expect(stopped.ok).toBe(true)
    expect(h.sessions.interrupted).toEqual(["ses_1"])

    h.setQuota(
      snapshot({
        ...base,
        monthly: meter(50, NOW + HOUR),
        rolling: meter(90, NOW + 4 * HOUR),
      }),
    )
    await tick()
    expect(h.sessions.created).toHaveLength(1)

    h.setQuota(
      snapshot({
        ...base,
        monthly: meter(50, NOW + 2 * HOUR),
        rolling: meter(90, NOW + 4 * HOUR),
      }),
    )
    await tick()
    expect(h.sessions.created).toHaveLength(2)
    await h.runtime.dispose()
  })

  it("额度查询失败时记下错误", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const h = harness({ failFetch: true })

    await h.runtime.start()

    const provider = (await h.runtime.status()).providers[0]!
    expect(provider.lastError).toContain("接口超时")
    expect(provider.detail?.snapshot).toBeNull()
    await h.runtime.dispose()
  })

  it("未配置 apiKey 时自动跟随 OpenCode 的 OpenCode Go 密钥", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    let hostKey = "host-key-1"
    const h = harness({
      optionOverrides: { apiKey: "" },
      hostProviders: async () => [
        { id: "minimax-cn", name: "MiniMax", settings: { apiKey: "minimax-key" } },
        {
          id: "opencode3",
          name: "OpenCode Go",
          activation: "enabled",
          settings: { baseURL: "https://opencode.ai/zen/go/v1", apiKey: hostKey },
        },
      ],
    })
    h.setQuota(
      snapshot({
        weekly: meter(0, NOW + DAY),
        monthly: meter(10, NOW + 10 * DAY),
      }),
    )
    await h.runtime.start()
    expect(h.request.authorization).toBe("Bearer host-key-1")
    const first = (await h.runtime.status()).providers[0]!
    expect(first.detail?.apiKeyConfigured).toBe(true)
    expect(first.detail?.apiKeySource).toBe("opencode:opencode3")

    hostKey = "host-key-2"
    await tick()
    expect(h.request.authorization).toBe("Bearer host-key-2")
    await h.runtime.dispose()
  })

  it("显式 apiKey 优先于 OpenCode 里的密钥", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const h = harness({
      optionOverrides: { apiKey: "explicit-key" },
      hostProviders: [
        {
          id: "opencode3",
          name: "OpenCode Go",
          settings: { baseURL: "https://opencode.ai/zen/go/v1", apiKey: "host-key" },
        },
      ],
    })
    h.setQuota(
      snapshot({
        weekly: meter(0, NOW + DAY),
        monthly: meter(10, NOW + 10 * DAY),
      }),
    )
    await h.runtime.start()
    expect(h.request.authorization).toBe("Bearer explicit-key")
    const provider = (await h.runtime.status()).providers[0]!
    expect(provider.detail?.apiKeySource).toBe("options")
    await h.runtime.dispose()
  })

  it("找不到 OpenCode Go 密钥时提示错误且不发请求", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const h = harness({
      optionOverrides: { apiKey: "" },
      hostProviders: [{ id: "minimax-cn", name: "MiniMax", settings: { apiKey: "other-key" } }],
    })
    await h.runtime.start()

    expect(h.request.count).toBe(0)
    const provider = (await h.runtime.status()).providers[0]!
    expect(provider.lastError).toContain("没有找到 OpenCode Go 的 API Key")
    expect(provider.summary).toContain("没有找到 OpenCode Go 的 API Key")
    expect(provider.detail?.apiKeyConfigured).toBe(false)
    expect(provider.detail?.apiKeySource).toBeNull()
    await h.runtime.dispose()
  })
})
