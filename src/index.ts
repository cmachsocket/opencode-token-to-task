import { readFile } from "node:fs/promises"
import { Plugin } from "@opencode/plugin"
import { resolveConfig } from "./config"
import { defaultConfigFile, defaultLogDir, PLUGIN_NAME } from "./home"
import { closeLogger, createLogger, setLogLevel } from "./logger"
import { fetchQuota } from "./minimax"
import { TokenTaskMonitor } from "./monitor"
import { TokenToTask } from "./rpc"
import type { JsonValue, StorageAdapter } from "./state"
import type { SessionAdapter } from "./task"

/**
 * 读配置文件。
 *
 * 文件不存在是正常情况（用户还没配）；文件坏了也只当没有配置，
 * 不能因为一个坏文件让插件起不来。
 *
 * @param path 配置文件路径。
 * @param logger 用于报告读文件失败。
 * @returns 文件里的原始内容；读不到时返回 undefined。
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

/**
 * 把会话时间字段转换成毫秒时间戳。
 *
 * 服务端返回的时间可能是毫秒数、日期对象、带 `epochMillis` 的结构或 ISO 字符串。
 */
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
    const config = resolveConfig(
      await readConfigFile(defaultConfigFile(), logger),
      ctx.options,
      logger,
    )
    setLogLevel(logger, config.logLevel)
    logger.info("插件已加载", {
      directory: config.directory || ctx.location.directory,
      enabled: config.enabled,
      triggerRemainingHours: config.triggerRemainingHours,
      apiKeyConfigured: config.apiKey.trim().length > 0,
    })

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

    const directory = config.directory || ctx.location.directory
    const monitor = new TokenTaskMonitor({
      config,
      directory,
      logger,
      storage,
      sessions,
      owner: instanceID(),
      fetchQuota: () =>
        fetchQuota({
          apiKey: config.apiKey,
          apiBaseUrl: config.apiBaseUrl,
          modelName: config.modelName,
          timeoutMs: config.requestTimeoutMs,
        }),
    })
    await monitor.start()

    const registration = await ctx.rpc.register(TokenToTask, {
      status: async () => monitor.status(),
      setEnabled: async (input) => {
        await monitor.setEnabled(input.enabled)
        return monitor.status()
      },
      runNow: async () => monitor.runNow(),
      stop: async () => monitor.stopNow(),
    })

    return async () => {
      await registration.dispose()
      await monitor.stop()
      await closeLogger(logger)
    }
  },
})
