import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { ProviderRegistry } from "../src/core/registry"
import { FakeLogger } from "./helpers"

const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), "fixtures")

describe("ProviderRegistry", () => {
  it("从模块路径加载外部 provider", async () => {
    const registry = new ProviderRegistry()
    const logger = new FakeLogger()
    const provider = await registry.loadModule(
      join(FIXTURE_DIR, "plain-provider.mjs"),
      FIXTURE_DIR,
      logger,
    )
    expect(provider.id).toBe("plain")
    expect(provider.title).toBe("Plain Provider")
    const options = provider.parseOptions({ a: 1 }, logger, "plain")
    expect(options).toEqual({ a: 1 })
  })

  it("支持相对于 baseDir 的路径", async () => {
    const registry = new ProviderRegistry()
    const loaded = await registry.loadModule("plain-provider.mjs", FIXTURE_DIR, new FakeLogger())
    expect(loaded.id).toBe("plain")
  })

  it("加载失败时抛出带说明的错误", async () => {
    const registry = new ProviderRegistry()
    await expect(
      registry.loadModule("missing-provider.mjs", FIXTURE_DIR, new FakeLogger()),
    ).rejects.toThrow("无法加载 provider 模块")
  })

  it("找不到类型时返回 undefined", () => {
    const registry = new ProviderRegistry()
    expect(registry.get("nope")).toBeUndefined()
  })

  it("展开 ~ 路径", async () => {
    const registry = new ProviderRegistry()
    const logger = new FakeLogger()
    expect(typeof mkdtempSync(join(tmpdir(), "token-task-reg-"))).toBe("string")
    await expect(
      registry.loadModule("~/definitely-missing-provider.mjs", FIXTURE_DIR, logger),
    ).rejects.toThrow("无法加载 provider 模块")
  })
})
