import { describe, expect, it } from "vitest"
import { fetchQuota, parseQuotaPayload } from "../src/providers/minimax/api"

/** 构造一份正常的额度响应。 */
function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    model_remains: [
      {
        start_time: 1_700_000_000_000,
        end_time: 1_700_018_000_000,
        remains_time: 7_200_000,
        current_interval_remaining_percent: 60,
        weekly_start_time: 1_699_000_000_000,
        weekly_end_time: 1_700_100_000_000,
        weekly_remains_time: 86_400_000,
        current_weekly_remaining_percent: 90,
        model_name: "general",
      },
    ],
    base_resp: { status_code: 0, status_msg: "success" },
    ...overrides,
  }
}

describe("parseQuotaPayload", () => {
  it("取出 general 这一条", () => {
    const snapshot = parseQuotaPayload(payload(), "general", () => 1_700_010_000_000)
    expect(snapshot.modelName).toBe("general")
    expect(snapshot.windowEnd).toBe(1_700_018_000_000)
    expect(snapshot.remainingMs).toBe(7_200_000)
    expect(snapshot.remainingPercent).toBe(60)
    expect(snapshot.weeklyRemainingPercent).toBe(90)
    expect(snapshot.fetchedAt).toBe(1_700_010_000_000)
  })

  it("接口没给剩余时间时用窗口结束时间倒推", () => {
    const raw = payload()
    const entry = (raw.model_remains as Record<string, unknown>[])[0]!
    delete entry.remains_time
    const snapshot = parseQuotaPayload(raw, "general", () => 1_700_010_000_000)
    expect(snapshot.remainingMs).toBe(8_000_000)
  })

  it("百分比为 0 表示用尽，缺字段才是 null", () => {
    const raw = payload()
    const entry = (raw.model_remains as Record<string, unknown>[])[0]!
    entry.current_interval_remaining_percent = 0
    delete entry.current_weekly_remaining_percent
    const snapshot = parseQuotaPayload(raw, "general")
    expect(snapshot.remainingPercent).toBe(0)
    expect(snapshot.weeklyRemainingPercent).toBeNull()
  })

  it("响应格式不对时报错", () => {
    expect(() => parseQuotaPayload({ oops: true }, "general")).toThrow("额度响应格式不对")
  })

  it("接口报错时报错", () => {
    const raw = payload({ base_resp: { status_code: 1004, status_msg: "invalid key" } })
    expect(() => parseQuotaPayload(raw, "general")).toThrow("额度接口返回错误")
  })

  it("找不到对应条目时报错", () => {
    expect(() => parseQuotaPayload(payload(), "other")).toThrow("没有 other 这一条")
  })
})

describe("fetchQuota", () => {
  it("带上 Authorization 头请求额度接口", async () => {
    let seenURL = ""
    let seenAuth: string | undefined
    const snapshot = await fetchQuota({
      apiKey: "secret-key",
      apiBaseUrl: "https://example.com/",
      modelName: "general",
      timeoutMs: 1000,
      now: () => 1_700_010_000_000,
      fetchImpl: (async (url: string, init: { headers: Record<string, string> }) => {
        seenURL = url
        seenAuth = init.headers.Authorization
        return new Response(JSON.stringify(payload()), { status: 200 })
      }) as unknown as typeof fetch,
    })
    expect(seenURL).toBe("https://example.com/v1/token_plan/remains")
    expect(seenAuth).toBe("Bearer secret-key")
    expect(snapshot.remainingMs).toBe(7_200_000)
  })

  it("HTTP 状态码不对时报错", async () => {
    await expect(
      fetchQuota({
        apiKey: "secret-key",
        apiBaseUrl: "https://example.com",
        modelName: "general",
        timeoutMs: 1000,
        fetchImpl: (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch,
      }),
    ).rejects.toThrow("HTTP 500")
  })

  it("响应不是合法 JSON 时报错", async () => {
    await expect(
      fetchQuota({
        apiKey: "secret-key",
        apiBaseUrl: "https://example.com",
        modelName: "general",
        timeoutMs: 1000,
        fetchImpl: (async () =>
          new Response("not json", { status: 200 })) as unknown as typeof fetch,
      }),
    ).rejects.toThrow("不是合法的 JSON")
  })
})
