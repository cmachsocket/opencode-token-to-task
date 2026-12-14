import { mkdirSync } from "node:fs"
import { inspect } from "node:util"
import winston from "winston"
import DailyRotateFile from "winston-daily-rotate-file"
import { defaultLogDir } from "./home"

/** 日志级别。 */
export type LogLevel = "debug" | "info" | "warn" | "error"

/**
 * 日志器。
 *
 * 只有级别和消息，附加信息用 `...meta` 传。
 */
export interface Logger {
  debug(message: string, ...meta: unknown[]): void
  info(message: string, ...meta: unknown[]): void
  warn(message: string, ...meta: unknown[]): void
  error(message: string, ...meta: unknown[]): void
}

/** 日志器选项。 */
export interface LoggerOptions {
  /** 最低输出级别，默认 info。 */
  level?: LogLevel
  /** 是否写日志文件，默认 true。 */
  file?: boolean
  /** 日志目录，空表示用 XDG 状态目录。 */
  dir?: string
  /** 单个日志文件的大小上限，默认 5m。 */
  maxSize?: string
  /** 保留的历史日志份数，默认 5。 */
  maxFiles?: number
  /** 已知凭证明文，日志里会被额外打码。 */
  knownSecrets?: string[]
}

/** winston 存放最终输出的符号键。 */
const MESSAGE = Symbol.for("message")

/** 默认的单文件大小上限。 */
const DEFAULT_MAX_SIZE = "5m"
/** 默认保留的日志份数。 */
const DEFAULT_MAX_FILES = 5
/** 日志文件名模板，%DATE% 会替换成当天日期。 */
const FILE_NAME = "token-task-%DATE%.log"
/** meta 最多递归几层，再深就原样留下。 */
const MAX_META_DEPTH = 3

/** 已创建的日志器，插件卸载时按实例关闭。 */
interface LoggerHandle {
  api: Logger
  logger: winston.Logger
  level: LogLevel
  closed: boolean
}

const handles = new Set<LoggerHandle>()

/**
 * 把已知凭证明文换成占位符。
 *
 * 只处理字符串和对象里的字符串，日志里最常出现的就是这两类。
 */
export function maskSecrets(value: string, knownSecrets: string[]): string {
  let result = value
  for (const secret of knownSecrets) {
    const trimmed = secret.trim()
    if (trimmed.length < 8) continue
    result = result.split(trimmed).join("***")
  }
  return result
}

/** 判断是不是普通对象；Date、Map 之类的原样留下。 */
function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * 规整 meta 里的值。
 *
 * Error 变成 `{name, message}`，普通对象与数组递归处理，别的类型原样保留。
 */
function normalizeValue(value: unknown, depth: number): unknown {
  if (value instanceof Error) {
    return {
      name: value.name,
      // 有些上游错误没有 message，只能用名字顶上。
      message: value.message || value.name,
    }
  }
  if (depth >= MAX_META_DEPTH) return value
  if (Array.isArray(value)) return value.map((entry) => normalizeValue(entry, depth + 1))
  if (value && typeof value === "object" && isPlainObject(value)) {
    const result: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      result[key] = normalizeValue(entry, depth + 1)
    }
    return result
  }
  return value
}

/**
 * 打码格式：把最终序列化出来的那一行里的凭证换成占位符。
 *
 * 放在管道最后，console 与文件两条输出用的是同一套规则。
 */
function maskFormat(knownSecrets: string[]): winston.Logform.Format {
  return winston.format((info) => {
    const line = info[MESSAGE]
    if (typeof line === "string") {
      info[MESSAGE] = maskSecrets(line, knownSecrets)
    }
    return info
  })()
}

/**
 * 控制台格式：`[时间] 级别 前缀 消息 附加信息`。
 */
function consoleFormat(prefix: string): winston.Logform.Format {
  return winston.format((info) => {
    const stamp = typeof info.timestamp === "string" ? info.timestamp : new Date().toISOString()
    const level = String(info.level).toUpperCase()
    const message = typeof info.message === "string" ? info.message : inspect(info.message)
    const meta = Array.isArray(info.meta) ? info.meta : []
    const details = meta.map((entry) => inspect(entry, { depth: MAX_META_DEPTH })).join(" ")
    const line = `[${stamp}] ${level} ${prefix} ${message}`
    info[MESSAGE] = details ? `${line} ${details}` : line
    return info
  })()
}

/**
 * 创建一个日志器。
 *
 * 控制台输出保持人类可读的格式，同时写一份按天轮转、大小有上限的 JSON 日志文件；
 * 两条输出都会逐行打码，凭证不会落盘。
 *
 * @param prefix 日志前缀，例如 `[token-task]`。
 * @param options 级别、目录、轮转参数等；也可以直接传一个级别字符串。
 * @returns 日志器。
 */
export function createLogger(prefix: string, options: LoggerOptions | LogLevel = {}): Logger {
  const resolved: LoggerOptions = typeof options === "string" ? { level: options } : options
  const level = resolved.level ?? "info"
  const knownSecrets = resolved.knownSecrets ?? []
  const transports: winston.transport[] = []

  transports.push(
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.errors({ stack: true }),
        consoleFormat(prefix),
        maskFormat(knownSecrets),
      ),
      stderrLevels: ["error"],
    }),
  )

  if (resolved.file !== false) {
    const dir = resolved.dir?.trim() ? resolved.dir : defaultLogDir()
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    transports.push(
      new DailyRotateFile({
        dirname: dir,
        filename: FILE_NAME,
        datePattern: "YYYY-MM-DD",
        maxSize: resolved.maxSize ?? DEFAULT_MAX_SIZE,
        maxFiles: resolved.maxFiles ?? DEFAULT_MAX_FILES,
        format: winston.format.combine(
          winston.format.errors({ stack: true }),
          winston.format.json(),
          maskFormat(knownSecrets),
        ),
      }),
    )
  }

  const logger = winston.createLogger({
    level,
    format: winston.format((info) => info)(),
    transports,
    exitOnError: false,
  })

  const handle: LoggerHandle = {
    api: undefined as unknown as Logger,
    logger,
    level,
    closed: false,
  }

  // 传输出错时不能让进程崩掉，也不能让错误本身带着凭证进日志。
  logger.on("error", (error: Error) => {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`[${prefix}] 日志写入失败：${maskSecrets(message, knownSecrets)}`)
  })

  const write = (target: LogLevel, message: string, meta: unknown[]) => {
    // 日志器已经关闭就不再写：继续写只会刷"no transports"警告。
    if (handle.closed) return
    logger.log({
      level: target,
      message,
      ...(meta.length > 0 ? { meta: meta.map((entry) => normalizeValue(entry, 0)) } : {}),
      timestamp: new Date().toISOString(),
    })
  }

  const api: Logger = {
    debug: (message, ...meta) => write("debug", message, meta),
    info: (message, ...meta) => write("info", message, meta),
    warn: (message, ...meta) => write("warn", message, meta),
    error: (message, ...meta) => write("error", message, meta),
  }
  handle.api = api
  handles.add(handle)
  return api
}

/**
 * 改日志器的最低级别。
 *
 * 日志级别是热字段：改完立即生效，不用重启。
 */
export function setLogLevel(target: Logger, level: LogLevel): void {
  const handle = [...handles].find((entry) => entry.api === target)
  if (!handle) return
  handle.level = level
  handle.logger.level = level
}

/**
 * 关闭指定日志器；不传时关闭全部。
 *
 * 插件卸载时只关自己的日志器，避免接管实例时误关新实例。
 */
export async function closeLogger(target?: Logger): Promise<void> {
  const closing = target ? [...handles].filter((handle) => handle.api === target) : [...handles]
  for (const handle of closing) {
    // 先标记关闭：卸载途中还有异步回调在写日志，这些写入直接丢弃。
    handle.closed = true
    handles.delete(handle)
    handle.logger.close()
  }
}
