import { describe, expect, it } from "vitest"
import { evaluateStop } from "../src/providers/minimax/policy"

describe("evaluateStop", () => {
  it("额度还充足时不停", () => {
    const decision = evaluateStop({
      remainingMs: 60 * 60 * 1000,
      remainingPercent: 40,
      thresholdMs: 5 * 60_000,
      percentThreshold: 0,
    })
    expect(decision.stop).toBe(false)
    expect(decision.reason).toContain("任务继续跑")
  })

  it("窗口结束就停", () => {
    const decision = evaluateStop({
      remainingMs: 0,
      remainingPercent: 5,
      thresholdMs: 5 * 60_000,
      percentThreshold: 0,
    })
    expect(decision.stop).toBe(true)
    expect(decision.reason).toContain("窗口已经结束")
  })

  it("剩余时间低于阈值就停", () => {
    const decision = evaluateStop({
      remainingMs: 2 * 60_000,
      remainingPercent: 5,
      thresholdMs: 5 * 60_000,
      percentThreshold: 0,
    })
    expect(decision.stop).toBe(true)
    expect(decision.reason).toContain("即将耗尽")
  })

  it("百分比低于阈值就停", () => {
    const decision = evaluateStop({
      remainingMs: 60 * 60 * 1000,
      remainingPercent: 3,
      thresholdMs: 5 * 60_000,
      percentThreshold: 5,
    })
    expect(decision.stop).toBe(true)
    expect(decision.reason).toContain("停手阈值")
  })

  it("百分比为 0 表示额度用尽，立刻停", () => {
    const decision = evaluateStop({
      remainingMs: 60 * 60 * 1000,
      remainingPercent: 0,
      thresholdMs: 5 * 60_000,
      percentThreshold: 0,
    })
    expect(decision.stop).toBe(true)
  })

  it("额度数据无效时保持任务运行", () => {
    const decision = evaluateStop({
      remainingMs: Number.NaN,
      remainingPercent: null,
      thresholdMs: 5 * 60_000,
      percentThreshold: 0,
    })
    expect(decision.stop).toBe(false)
    expect(decision.reason).toContain("额度数据无效")
  })

  it("接口没给百分比时只按时间判断", () => {
    const decision = evaluateStop({
      remainingMs: 60 * 60 * 1000,
      remainingPercent: null,
      thresholdMs: 5 * 60_000,
      percentThreshold: 0,
    })
    expect(decision.stop).toBe(false)
  })
})
