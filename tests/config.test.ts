import { describe, expect, it } from "vitest"
import { defaultConfig, resolveConfig } from "../src/core/config"
import { DEFAULT_MINIMAX_PROMPT, migrateLegacyConfig } from "../src/providers/minimax/legacy"
import { minimaxOptionsSchema } from "../src/providers/minimax/options"
import { FakeLogger } from "./helpers"

describe("resolveConfig", () => {
  it("没有配置时用默认值", () => {
    const logger = new FakeLogger()
    const config = resolveConfig(undefined, undefined, logger)
    expect(config).toEqual(defaultConfig())
    expect(config.providers).toEqual([])
    expect(logger.warnings()).toEqual([])
  })

  it("解析新的 providers 配置并给默认值", () => {
    const logger = new FakeLogger()
    const config = resolveConfig(
      {
        enabled: true,
        providers: [
          {
            type: "minimax",
            task: { prompt: "继续", directory: "~/work/" },
            options: { apiKey: "k" },
          },
        ],
      },
      undefined,
      logger,
    )
    expect(config.enabled).toBe(true)
    expect(config.providers).toHaveLength(1)
    expect(config.providers[0]).toMatchObject({
      type: "minimax",
      id: "minimax",
      enabled: true,
      task: { prompt: "继续", title: "自动续跑" },
      options: { apiKey: "k" },
    })
    const directory = config.providers[0]?.task.directory ?? ""
    expect(directory.startsWith("/")).toBe(true)
    expect(directory.endsWith("/work")).toBe(true)
    expect(logger.warnings()).toEqual([])
  })

  it("插件选项覆盖配置文件，providers 整层替换", () => {
    const logger = new FakeLogger()
    const config = resolveConfig(
      {
        enabled: false,
        providers: [{ type: "minimax", task: { prompt: "旧的" } }],
      },
      {
        enabled: true,
        providers: [
          { type: "minimax", id: "a", task: { prompt: "新的" } },
          { type: "minimax", id: "b", task: { prompt: "另一个" } },
        ],
      },
      logger,
    )
    expect(config.enabled).toBe(true)
    expect(config.providers.map((entry) => entry.id)).toEqual(["a", "b"])
    expect(config.providers[0]?.task.prompt).toBe("新的")
  })

  it("未知配置项只警告，重复 ID 跳过，坏条目跳过", () => {
    const logger = new FakeLogger()
    const config = resolveConfig(
      {
        nope: 1,
        providers: [
          { type: "minimax", id: "a", task: { prompt: "p" }, extra: 1 },
          { type: "minimax", id: "a", task: { prompt: "dup" } },
          { type: "minimax", id: "b", task: {} },
          { type: "minimax", id: "c", task: { prompt: "ok" } },
        ],
      },
      undefined,
      logger,
    )
    expect(config.providers.map((entry) => entry.id)).toEqual(["a", "c"])
    expect((config as unknown as Record<string, unknown>).nope).toBeUndefined()
    expect(logger.warnings().some((message) => message.includes("nope"))).toBe(true)
    expect(logger.warnings().some((message) => message.includes("重复"))).toBe(true)
    expect(logger.warnings().some((message) => message.includes("prompt"))).toBe(true)
  })

  it("不是对象的配置层被忽略", () => {
    const logger = new FakeLogger()
    const config = resolveConfig("nope", undefined, logger)
    expect(config).toEqual(defaultConfig())
    expect(logger.warnings()).toHaveLength(1)
  })
})

describe("migrateLegacyConfig", () => {
  it("旧版扁平配置迁移为 minimax provider", () => {
    const logger = new FakeLogger()
    const migrated = migrateLegacyConfig(
      {
        enabled: true,
        apiKey: "key",
        directory: "~/work/",
        intervalSeconds: 120,
        triggerRemainingHours: 1.5,
        model: { providerID: "minimax-cn", id: "MiniMax-M3.1-Flash" },
      },
      logger,
    ) as {
      enabled: boolean
      providers: {
        type: string
        id: string
        task: { directory: string; prompt: string; model?: unknown }
        options: Record<string, unknown>
      }[]
    }
    expect(migrated.enabled).toBe(true)
    expect(migrated.providers).toHaveLength(1)
    expect(migrated.providers[0]?.type).toBe("minimax")
    expect(migrated.providers[0]?.task.directory).toBe("~/work/")
    expect(migrated.providers[0]?.task.prompt).toBe(DEFAULT_MINIMAX_PROMPT)
    expect(migrated.providers[0]?.task.model).toEqual({
      providerID: "minimax-cn",
      id: "MiniMax-M3.1-Flash",
    })
    expect(migrated.providers[0]?.options).toMatchObject({
      apiKey: "key",
      intervalSeconds: 120,
      triggerRemainingHours: 1.5,
    })
    expect(logger.warnings()).toHaveLength(1)
  })

  it("已有 providers 数组时不迁移", () => {
    const logger = new FakeLogger()
    const raw = { providers: [] as unknown[], directory: "/tmp/work" }
    expect(migrateLegacyConfig(raw, logger)).toBe(raw)
    expect(logger.warnings()).toEqual([])
  })
})

describe("parseProviderOptions", () => {
  it("逐项校验，非法值回退默认并警告", async () => {
    const { parseProviderOptions } = await import("../src/core/provider")
    const logger = new FakeLogger()
    const options = parseProviderOptions(
      minimaxOptionsSchema,
      { apiKey: "k", intervalSeconds: 5, unknown: 1 },
      logger,
      "minimax",
    )
    const record = options as Record<string, unknown>
    expect(record.apiKey).toBe("k")
    expect(record.intervalSeconds).toBe(60)
    expect(logger.warnings().some((message) => message.includes("intervalSeconds"))).toBe(true)
    expect(logger.warnings().some((message) => message.includes("unknown"))).toBe(true)
  })
})
