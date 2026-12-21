import { describe, expect, it } from "vitest"
import { evaluateTrigger } from "../src/providers/minimax/policy"

const WINDOW_END = 1_700_018_000_000

describe("evaluateTrigger", () => {
  it("剩余时间低于阈值时触发", () => {
    const decision = evaluateTrigger({
      remainingMs: 2 * 60 * 60 * 1000 - 1000,
      windowEnd: WINDOW_END,
      thresholdMs: 2 * 60 * 60 * 1000,
      lastTriggeredWindowEnd: null,
      remainingPercent: 50,
      stopThresholdMs: 5 * 60_000,
    })
    expect(decision.trigger).toBe(true)
    expect(decision.reason).toContain("达到触发阈值")
  })

  it("剩余时间还很多时不触发", () => {
    const decision = evaluateTrigger({
      remainingMs: 3 * 60 * 60 * 1000,
      windowEnd: WINDOW_END,
      thresholdMs: 2 * 60 * 60 * 1000,
      lastTriggeredWindowEnd: null,
      remainingPercent: 80,
      stopThresholdMs: 5 * 60_000,
    })
    expect(decision.trigger).toBe(false)
    expect(decision.reason).toContain("未到触发阈值")
  })

  it("额度用尽时不触发", () => {
    const decision = evaluateTrigger({
      remainingMs: 60_000,
      windowEnd: WINDOW_END,
      thresholdMs: 2 * 60 * 60 * 1000,
      lastTriggeredWindowEnd: null,
      remainingPercent: 0,
      stopThresholdMs: 5 * 60_000,
    })
    expect(decision.trigger).toBe(false)
    expect(decision.reason).toContain("额度已经用尽")
  })

  it("窗口已经结束时触发", () => {
    const decision = evaluateTrigger({
      remainingMs: 0,
      windowEnd: WINDOW_END,
      thresholdMs: 2 * 60 * 60 * 1000,
      lastTriggeredWindowEnd: null,
      remainingPercent: 10,
      stopThresholdMs: 5 * 60_000,
    })
    expect(decision.trigger).toBe(false)
  })

  it("窗口结束时间无效时不触发", () => {
    const decision = evaluateTrigger({
      remainingMs: 30 * 60_000,
      windowEnd: 0,
      thresholdMs: 2 * 60 * 60 * 1000,
      lastTriggeredWindowEnd: null,
      remainingPercent: 10,
      stopThresholdMs: 5 * 60_000,
    })
    expect(decision.trigger).toBe(false)
    expect(decision.reason).toContain("结束时间无效")
  })

  it("同一窗口只触发一次", () => {
    const decision = evaluateTrigger({
      remainingMs: 30 * 60_000,
      windowEnd: WINDOW_END,
      thresholdMs: 2 * 60 * 60 * 1000,
      lastTriggeredWindowEnd: WINDOW_END,
      remainingPercent: 10,
      stopThresholdMs: 5 * 60_000,
    })
    expect(decision.trigger).toBe(false)
    expect(decision.reason).toContain("已经触发过")
  })

  it("换了窗口可以再次触发", () => {
    const decision = evaluateTrigger({
      remainingMs: 30 * 60_000,
      windowEnd: WINDOW_END,
      thresholdMs: 2 * 60 * 60 * 1000,
      lastTriggeredWindowEnd: WINDOW_END - 1,
      remainingPercent: 10,
      stopThresholdMs: 5 * 60_000,
    })
    expect(decision.trigger).toBe(true)
  })

  it("接口没给百分比时照常判断", () => {
    const decision = evaluateTrigger({
      remainingMs: 30 * 60_000,
      windowEnd: WINDOW_END,
      thresholdMs: 2 * 60 * 60 * 1000,
      lastTriggeredWindowEnd: null,
      remainingPercent: null,
      stopThresholdMs: 5 * 60_000,
    })
    expect(decision.trigger).toBe(true)
  })

  it("额度快用完时不再开新任务", () => {
    const decision = evaluateTrigger({
      remainingMs: 60_000,
      windowEnd: WINDOW_END,
      thresholdMs: 2 * 60 * 60 * 1000,
      lastTriggeredWindowEnd: null,
      remainingPercent: 10,
      stopThresholdMs: 5 * 60_000,
    })
    expect(decision.trigger).toBe(false)
    expect(decision.reason).toContain("即将耗尽")
  })
})
