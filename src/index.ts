import { readFile } from "node:fs/promises"
import { dirname } from "node:path"
import { Plugin } from "@opencode/plugin"
import { resolveConfig } from "./core/config"
import type { ProviderInput } from "./core/runtime"
import { TokenTaskRuntime } from "./core/runtime"
import { TokenToTask } from "./core/rpc"
import type { SessionAdapter, StorageAdapter, JsonValue } from "./core/types"
import { defaultConfigFile, defaultLogDir, PLUGIN_NAME } from "./home"
import { closeLogger, createLogger, setLogLevel } from "./logger"
import { createRegistry } from "./providers"
import { migrateLegacyConfig } from "./providers/minimax/legacy"

/**
 * 读配置文件。
 *
 * 文件不存在是正常情况；文件坏了也只当没有配置，不能让插件起不来。
 */
async function readConfigFile(
  path: string,
  logger: { warn: (m: string) => void },
): Promise<unknown> {
  let text: string
  try {
    text = await readFile(path, "utf8")
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== "ENOENT") {
      logger.warn(`配置文件读取失败：${path}`)
    }
    return undefined
  }
  try {
    return JSON.parse(text)
  } catch {
    logger.warn(`配置文件不是合法的 JSON：${path}`)
    return undefined
  }
}

/** 生成本次实例的标识。 */
function instanceID(): string {
  return `${process.pid}-${Math.random().toString(36).slice(2, 8)}`
}

/** 把异常转成可读消息。 */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 把会话时间字段转换成毫秒时间戳。 */
function timeMs(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (value instanceof Date) return value.getTime()
  if (typeof value === "string") {
    const parsed = Date.parse(value)
    return Number.isNaN(parsed) ? undefined : parsed
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>
    if (typeof record.epochMillis === "number") return record.epochMillis
    if (typeof record.millis === "number") return record.millis
  }
  return undefined
}

/** 从会话信息里判断当前是不是正在执行。 */
function sessionState(session: { outcome?: string; time?: { busy?: unknown; idle?: unknown } }): {
  running: boolean
  completed: boolean
  outcome?: "succeeded" | "failed" | "interrupted"
} {
  const busy = timeMs(session.time?.busy)
  const idle = timeMs(session.time?.idle)
  const outcome =
    session.outcome === "succeeded" ||
    session.outcome === "failed" ||
    session.outcome === "interrupted"
      ? session.outcome
      : undefined
  const running = busy !== undefined && (idle === undefined || busy > idle)
  const completed = outcome !== undefined || idle !== undefined
  return { running, completed, ...(outcome ? { outcome } : {}) }
}

export default Plugin.define({
  id: PLUGIN_NAME,
  async setup(ctx) {
    const logger = createLogger(PLUGIN_NAME, { dir: defaultLogDir() })
    const fileRaw = migrateLegacyConfig(await readConfigFile(defaultConfigFile(), logger), logger)
    const optionsRaw = migrateLegacyConfig(ctx.options, logger)
    const config = resolveConfig(fileRaw, optionsRaw, logger)
    setLogLevel(logger, config.logLevel)

    const storage: StorageAdapter = {
      get: async (key) => (await ctx.storage.get(key)) as unknown as JsonValue | undefined,
      set: async (key, value) => {
        await ctx.storage.set(key, value as unknown as Parameters<typeof ctx.storage.set>[1])
      },
      remove: async (key) => {
        await ctx.storage.remove(key)
      },
    }

    const sessions: SessionAdapter = {
      create: async (input) => {
        const session = await ctx.session.create({
          title: input.title,
          location: { directory: input.directory },
          ...(input.agent ? { agent: input.agent } : {}),
          ...(input.model ? { model: input.model } : {}),
          metadata: input.metadata,
        })
        return { id: session.id }
      },
      prompt: async (input) => {
        await ctx.session.prompt({ sessionID: input.sessionID, text: input.text })
      },
      list: async (input) => {
        const result = await ctx.session.list({ directory: input.directory, limit: input.limit })
        return result.data.map((session) => ({
          id: session.id,
          title: session.title,
          metadata: session.metadata,
        }))
      },
      interrupt: async (input) => {
        await ctx.session.interrupt({ sessionID: input.sessionID })
      },
      get: async (input) => {
        try {
          const session = await ctx.session.get({ sessionID: input.sessionID })
          return sessionState(session)
        } catch (error) {
          if (error instanceof Error && error.name === "Session.NotFoundError") return null
          throw error
        }
      },
    }

    const registry = createRegistry()
    const configDir = dirname(defaultConfigFile())
    const providers: ProviderInput[] = []
    for (const entry of config.providers) {
      try {
        const definition = entry.module
          ? await registry.loadModule(entry.module, configDir, logger)
          : registry.get(entry.type)
        if (!definition) {
          logger.warn(`忽略 provider ${entry.id}：未知类型 ${entry.type}`)
          continue
        }
        const resolvedOptions = definition.parseOptions(
          entry.options,
          logger,
          `providers[${entry.id}].options`,
        )
        providers.push({ entry, definition, options: resolvedOptions })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        logger.warn(`忽略 provider ${entry.id}：${message}`)
      }
    }

    logger.info("插件已加载", {
      directory: ctx.location.directory,
      enabled: config.enabled,
      providers: providers.map((input) => `${input.entry.id}(${input.entry.type})`),
    })

    const runtime = new TokenTaskRuntime({
      config,
      directory: ctx.location.directory,
      logger,
      storage,
      sessions,
      owner: instanceID(),
      providers,
      listHostProviders: async () => {
        try {
          const result = await ctx.provider.list()
          return result.data.map((provider) => ({
            id: provider.id,
            name: provider.name,
            activation: provider.activation,
            ...(provider.settings
              ? { settings: provider.settings as Record<string, unknown> }
              : {}),
          }))
        } catch (error) {
          logger.warn("读取 OpenCode provider 配置失败", { error: errorMessage(error) })
          return []
        }
      },
    })
    await runtime.start()

    const registration = await ctx.rpc.register(TokenToTask, {
      status: async () => runtime.status(),
      setEnabled: async (input) => {
        await runtime.setEnabled(input.enabled, input.provider)
        return runtime.status()
      },
      runNow: async (input) => runtime.runNow(input.provider),
      stop: async (input) => runtime.stopTask(input.provider),
    })

    return async () => {
      await registration.dispose()
      await runtime.dispose()
      await closeLogger(logger)
    }
  },
})
