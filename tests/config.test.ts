import { describe, expect, it } from "vitest"
import {
  DEFAULT_API_BASE_URL,
  DEFAULT_MODEL_NAME,
  DEFAULT_PROMPT,
  DEFAULT_TITLE,
  defaultConfig,
  resolveConfig,
} from "../src/config"
import { FakeLogger } from "./helpers"

describe("resolveConfig", () => {
  it("没有配置时用默认值", () => {
    const logger = new FakeLogger()
    const config = resolveConfig(undefined, undefined, logger)
    expect(config).toEqual(defaultConfig())
    expect(config.apiBaseUrl).toBe(DEFAULT_API_BASE_URL)
    expect(config.modelName).toBe(DEFAULT_MODEL_NAME)
    expect(config.prompt).toBe(DEFAULT_PROMPT)
    expect(config.title).toBe(DEFAULT_TITLE)
    expect(config.triggerRemainingHours).toBe(2)
    expect(config.stopRemainingMinutes).toBe(5)
    expect(config.stopRemainingPercent).toBe(0)
    expect(logger.warnings()).toEqual([])
  })

  it("配置文件覆盖默认值", () => {
    const logger = new FakeLogger()
    const config = resolveConfig(
      { directory: "/tmp/work", intervalSeconds: 120 },
      undefined,
      logger,
    )
    expect(config.directory).toBe("/tmp/work")
    expect(config.intervalSeconds).toBe(120)
    expect(config.triggerRemainingHours).toBe(2)
  })

  it("插件选项覆盖配置文件", () => {
    const logger = new FakeLogger()
    const config = resolveConfig({ directory: "/tmp/work" }, { directory: "/tmp/other" }, logger)
    expect(config.directory).toBe("/tmp/other")
  })

  it("未知配置项只警告", () => {
    const logger = new FakeLogger()
    const config = resolveConfig({ nope: 1 }, undefined, logger)
    expect((config as unknown as Record<string, unknown>).nope).toBeUndefined()
    expect(logger.warnings()).toHaveLength(1)
    expect(logger.warnings()[0]).toContain("nope")
  })

  it("不合法的值退回上一层的结果", () => {
    const logger = new FakeLogger()
    const config = resolveConfig({ intervalSeconds: 120 }, { intervalSeconds: 5 }, logger)
    expect(config.intervalSeconds).toBe(120)
    expect(logger.warnings().some((message) => message.includes("intervalSeconds"))).toBe(true)
  })

  it("不是对象的配置层被忽略", () => {
    const logger = new FakeLogger()
    const config = resolveConfig("nope", undefined, logger)
    expect(config).toEqual(defaultConfig())
    expect(logger.warnings()).toHaveLength(1)
  })

  it("展开目录里的 ~ 并去掉基地址末尾的斜杠", () => {
    const logger = new FakeLogger()
    const config = resolveConfig(
      { directory: "~/work/", apiBaseUrl: "https://example.com///" },
      undefined,
      logger,
    )
    expect(config.directory.startsWith("/")).toBe(true)
    expect(config.directory.endsWith("/work")).toBe(true)
    expect(config.apiBaseUrl).toBe("https://example.com")
  })

  it("空目录保持为空", () => {
    const logger = new FakeLogger()
    const config = resolveConfig({ directory: "   " }, undefined, logger)
    expect(config.directory).toBe("")
  })
})
