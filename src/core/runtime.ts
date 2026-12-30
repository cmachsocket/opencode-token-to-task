import { acquireMonitorLock, monitorLockPath, type MonitorLock } from "../lock"
import type { Logger } from "../logger"
import type { PluginConfig, ProviderEntryConfig } from "./config"
import type {
  ErasedProvider,
  ErasedProviderInstance,
  ProviderContext,
  ProviderTickResult,
  TaskController,
} from "./provider"
import type { ProviderStatus, RunResult, StatusReport } from "./status"
import {
  createProviderState,
  readEnabled,
  readProviderEnabled,
  readSharedStatus,
  writeEnabled,
  writeProviderEnabled,
  writeSharedStatus,
} from "./storage"
import { SessionTaskController } from "./tasks"
import type {
  HostProviderInfo,
  ProviderStatusView,
  SessionAdapter,
  StorageAdapter,
  TaskSpec,
} from "./types"

/** 核心调度一个 provider 需要的输入。 */
export interface ProviderInput {
  entry: ProviderEntryConfig
  definition: ErasedProvider
  /** 已经按 provider 的 schema 校验过的选项。 */
  options: unknown
}

/** 运行时选项。 */
export interface RuntimeOptions {
  config: PluginConfig
  /** 任务目录为空时回退到当前 opencode 的目录。 */
  directory: string
  logger: Logger
  storage: StorageAdapter
  sessions: SessionAdapter
  /** 本实例的标识。 */
  owner: string
  providers: ProviderInput[]
  lockPath?: string
  tickMs?: number
  now?: () => number
  listHostProviders?: () => Promise<HostProviderInfo[]>
}

/** 单个 provider 的运行期包装。 */
interface ProviderRuntime {
  entry: ProviderEntryConfig
  definition: ErasedProvider
  options: unknown
  task: TaskSpec
  tasks: TaskController
  context: ProviderContext
  instance: ErasedProviderInstance
  controller: AbortController
  lastError: string | null
  lastStatusView: ProviderStatusView | null
  nextDueAt: number
  ticking: boolean
  enabled: boolean | undefined
}

/** 调度循环的默认间隔（毫秒）。 */
export const DEFAULT_TICK_MS = 3_000

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function prefixLogger(logger: Logger, prefix: string): Logger {
  return {
    debug: (message, ...meta) => logger.debug(`[${prefix}] ${message}`, ...meta),
    info: (message, ...meta) => logger.info(`[${prefix}] ${message}`, ...meta),
    warn: (message, ...meta) => logger.warn(`[${prefix}] ${message}`, ...meta),
    error: (message, ...meta) => logger.error(`[${prefix}] ${message}`, ...meta),
  }
}

/**
 * 通用的多 provider 调度运行时。
 *
 * 持有机器级锁的实例负责按各 provider 返回的节奏调用 tick，
 * 汇总状态写进共享存储；其它实例和 TUI 直接读共享状态。
 */
export class TokenTaskRuntime {
  private readonly options: RuntimeOptions
  private readonly now: () => number
  private readonly tickMs: number
  private readonly lockPath: string
  private readonly providers: ProviderRuntime[] = []
  private timer: ReturnType<typeof setTimeout> | null = null
  private lock: MonitorLock | null = null
  private running = false
  private ticking = false
  private owner = false
  private enabled = false
  private publishedMonitoring: boolean | null = null

  constructor(options: RuntimeOptions) {
    this.options = options
    this.now = options.now ?? Date.now
    this.tickMs = options.tickMs ?? DEFAULT_TICK_MS
    this.lockPath = options.lockPath ?? monitorLockPath()
    for (const input of options.providers) {
      const runtime = this.buildProvider(input)
      if (runtime) this.providers.push(runtime)
    }
  }

  private buildProvider(input: ProviderInput): ProviderRuntime | null {
    const { entry, definition, options } = input
    const task: TaskSpec = {
      ...entry.task,
      directory: entry.task.directory || this.options.directory,
    }
    const logger = prefixLogger(this.options.logger, entry.id)
    const tasks = new SessionTaskController({
      instanceId: entry.id,
      storage: this.options.storage,
      sessions: this.options.sessions,
      logger,
      now: this.now,
    })
    const controller = new AbortController()
    let initialStatus: ProviderStatusView | null = null
    let runtime: ProviderRuntime | undefined
    const context: ProviderContext = {
      instanceId: entry.id,
      title: definition.title,
      options,
      task,
      logger,
      state: createProviderState(this.options.storage, entry.id),
      tasks,
      now: this.now,
      signal: controller.signal,
      listHostProviders: this.options.listHostProviders ?? (async () => []),
      setStatus: (view) => {
        initialStatus = view
        if (runtime) runtime.lastStatusView = view
      },
    }
    try {
      const instance = definition.create(context)
      runtime = {
        entry,
        definition,
        options,
        task,
        tasks,
        context,
        instance,
        controller,
        lastError: null,
        lastStatusView: initialStatus,
        nextDueAt: 0,
        ticking: false,
        enabled: undefined,
      }
      return runtime
    } catch (error) {
      logger.warn("provider 初始化失败，已跳过", { error: errorMessage(error) })
      return null
    }
  }

  /** 启动调度循环；会立刻跑一轮。 */
  async start(): Promise<void> {
    if (this.running) return
    this.running = true
    this.enabled = await this.resolveGlobalEnabled()
    await this.tick()
  }

  /**
   * 停掉调度循环并交还锁。
   *
   * 不动正在跑的任务：插件热重载不该打断任务。
   */
  async dispose(): Promise<void> {
    this.running = false
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    for (const provider of this.providers) {
      provider.controller.abort()
      if (provider.instance.dispose) {
        try {
          await provider.instance.dispose()
        } catch (error) {
          this.options.logger.warn(`provider ${provider.entry.id} 释放失败`, {
            error: errorMessage(error),
          })
        }
      }
    }
    await this.releaseLock()
  }

  private findProvider(name: string): ProviderRuntime | undefined {
    return (
      this.providers.find((provider) => provider.entry.id === name) ??
      this.providers.find((provider) => provider.entry.type === name)
    )
  }

  private requireTarget(provider?: string): ProviderRuntime {
    if (provider) {
      const found = this.findProvider(provider)
      if (!found) throw new Error(`未找到 provider：${provider}`)
      return found
    }
    if (this.providers.length === 0) throw new Error("没有配置任何 provider")
    if (this.providers.length > 1) throw new Error("配置了多个 provider，请指定 provider")
    const only = this.providers[0]
    if (!only) throw new Error("没有配置任何 provider")
    return only
  }

  private async isProviderEnabled(provider: ProviderRuntime): Promise<boolean> {
    const stored = await readProviderEnabled(this.options.storage, provider.entry.id)
    return stored ?? provider.entry.enabled
  }

  private async resolveGlobalEnabled(): Promise<boolean> {
    const stored = await readEnabled(this.options.storage)
    return stored ?? this.options.config.enabled
  }

  private async stopOne(provider: ProviderRuntime, reason: string): Promise<void> {
    try {
      await provider.tasks.stop(reason)
    } catch (error) {
      this.options.logger.warn(`provider ${provider.entry.id} 停止任务失败`, {
        error: errorMessage(error),
      })
    }
  }

  private async stopAllTasks(reason: string): Promise<void> {
    for (const provider of this.providers) {
      await this.stopOne(provider, reason)
    }
  }

  /**
   * 打开或关闭自动续跑；指定 provider 时只改该实例。
   *
   * 关闭时会停掉对应正在跑的任务。
   */
  async setEnabled(enabled: boolean, provider?: string): Promise<void> {
    let targets: ProviderRuntime[]
    if (provider) {
      const target = this.findProvider(provider)
      if (!target) throw new Error(`未找到 provider：${provider}`)
      await writeProviderEnabled(this.options.storage, target.entry.id, enabled)
      target.enabled = enabled
      targets = [target]
      this.options.logger.info(
        enabled ? `provider ${target.entry.id} 已开启` : `provider ${target.entry.id} 已关闭`,
      )
    } else {
      await writeEnabled(this.options.storage, enabled)
      this.enabled = enabled
      targets = this.providers
      this.options.logger.info(enabled ? "自动续跑已开启" : "自动续跑已关闭")
    }
    if (!enabled) {
      for (const target of targets) await this.stopOne(target, "自动续跑已关闭")
    } else if (this.owner && this.running) {
      for (const target of targets) target.nextDueAt = 0
    }
    await this.publishStatus()
    if (enabled && this.owner && this.running) {
      await this.tick()
    }
  }

  private async resolveProviderView(
    provider: ProviderRuntime,
  ): Promise<{ view: ProviderStatusView | null; error: string | null }> {
    if (!provider.instance.status) {
      return { view: provider.lastStatusView, error: null }
    }
    try {
      return { view: await provider.instance.status(provider.context), error: null }
    } catch (error) {
      return { view: provider.lastStatusView, error: errorMessage(error) }
    }
  }

  private async collectProviderStatus(
    provider: ProviderRuntime,
    sharedEntry?: ProviderStatus,
  ): Promise<ProviderStatus> {
    const enabled = await this.isProviderEnabled(provider)
    const [active, meta] = await Promise.all([provider.tasks.active(), provider.tasks.meta()])
    const common = {
      id: provider.entry.id,
      type: provider.entry.type,
      title: provider.definition.title,
      enabled,
      activeSessionID: active?.sessionID ?? null,
      lastSessionID: meta.lastSessionID,
      lastTriggeredAt: meta.lastTriggeredAt,
      lastStopAt: meta.lastStopAt,
      lastStopReason: meta.lastStopReason,
    }
    if (this.owner) {
      const { view, error } = await this.resolveProviderView(provider)
      const lastError = provider.lastError ?? error ?? view?.lastError ?? null
      return {
        ...common,
        level: provider.lastError ? "error" : (view?.level ?? "idle"),
        summary: view?.summary ?? "还没有数据",
        detail: view?.detail ?? null,
        lastError,
        lastCheckAt: view?.checkedAt ?? null,
      }
    }
    if (sharedEntry) {
      return {
        ...sharedEntry,
        ...common,
        lastError: sharedEntry.lastError ?? provider.lastError,
      }
    }
    return {
      ...common,
      level: provider.lastError ? "error" : "idle",
      summary: "还没有数据",
      detail: null,
      lastError: provider.lastError,
      lastCheckAt: null,
    }
  }

  /** 汇总当前状态；非持有者把共享状态和本地任务信息合并。 */
  async status(): Promise<StatusReport> {
    const stored = await readEnabled(this.options.storage)
    const globalEnabled = stored ?? this.options.config.enabled
    const shared = await readSharedStatus(this.options.storage)
    const providers = await Promise.all(
      this.providers.map((provider) => {
        const sharedEntry =
          shared?.providers.find((item) => item.id === provider.entry.id) ??
          shared?.providers.find((item) => item.type === provider.entry.type)
        return this.collectProviderStatus(provider, sharedEntry)
      }),
    )
    const lastError =
      providers.find((item) => item.lastError)?.lastError ??
      (this.owner ? null : (shared?.lastError ?? null))
    const monitoring = this.owner
      ? this.owner && globalEnabled && this.running
      : (shared?.monitoring ?? false)
    return {
      enabled: globalEnabled,
      monitoring,
      owner: this.owner,
      providers,
      lastError,
      updatedAt: shared?.updatedAt ?? null,
    }
  }

  private async publishStatus(): Promise<void> {
    if (!this.owner) return
    const providers = await Promise.all(
      this.providers.map((provider) => this.collectProviderStatus(provider)),
    )
    const lastError = providers.find((item) => item.lastError)?.lastError ?? null
    const monitoring = this.owner && this.enabled
    this.publishedMonitoring = monitoring
    await writeSharedStatus(this.options.storage, {
      enabled: this.enabled,
      monitoring,
      owner: this.owner,
      providers,
      lastError,
      updatedAt: this.now(),
    })
  }

  private async defaultRunNow(provider: ProviderRuntime): Promise<RunResult> {
    const result = await provider.tasks.start(provider.task, { force: true })
    return { ok: !result.skipped, sessionID: result.sessionID, message: result.reason }
  }

  /** 立刻手动触发一次；不指定 provider 时要求只有一个。 */
  async runNow(provider?: string): Promise<RunResult> {
    try {
      const target = this.requireTarget(provider)
      const result = target.instance.runNow
        ? await target.instance.runNow(target.context)
        : await this.defaultRunNow(target)
      await this.publishStatus()
      return result
    } catch (error) {
      const message = errorMessage(error)
      this.options.logger.error("手动续跑失败", { error: message })
      return { ok: false, sessionID: null, message }
    }
  }

  private async defaultStop(provider: ProviderRuntime): Promise<RunResult> {
    const result = await provider.tasks.stop("手动停掉")
    return { ok: result.stopped, sessionID: result.sessionID, message: result.reason }
  }

  /** 手动停掉正在跑的任务；可指定 provider。 */
  async stopTask(provider?: string): Promise<RunResult> {
    try {
      const target = this.requireTarget(provider)
      const result = target.instance.stop
        ? await target.instance.stop(target.context)
        : await this.defaultStop(target)
      await this.publishStatus()
      return result
    } catch (error) {
      const message = errorMessage(error)
      this.options.logger.error("手动停手失败", { error: message })
      return { ok: false, sessionID: null, message }
    }
  }

  private schedule(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (!this.running) return
    const timer = setTimeout(() => {
      this.timer = null
      void this.tick()
    }, this.tickMs)
    timer.unref?.()
    this.timer = timer
  }

  private async tick(): Promise<void> {
    if (!this.running) return
    if (this.ticking) return
    this.ticking = true
    try {
      await this.step()
    } catch (error) {
      this.options.logger.error("监控循环出错", { error: errorMessage(error) })
    } finally {
      this.ticking = false
      this.schedule()
    }
  }

  private async step(): Promise<void> {
    await this.ensureLock()
    const enabled = await this.resolveGlobalEnabled()
    if (enabled !== this.enabled) {
      this.enabled = enabled
      this.options.logger.info(enabled ? "自动续跑已开启" : "自动续跑已关闭")
      if (!enabled) await this.stopAllTasks("自动续跑已关闭")
    }
    if (!this.owner) return
    if (!this.enabled) {
      if (this.publishedMonitoring !== false) await this.publishStatus()
      return
    }
    await this.tickProviders()
  }

  private async tickProviders(): Promise<void> {
    const now = this.now()
    for (const provider of this.providers) {
      const enabled = await this.isProviderEnabled(provider)
      if (provider.enabled !== enabled) {
        provider.enabled = enabled
        if (!enabled) {
          this.options.logger.info(`provider ${provider.entry.id} 已关闭`)
          await this.stopOne(provider, "自动续跑已关闭")
        } else {
          this.options.logger.info(`provider ${provider.entry.id} 已开启`)
        }
      }
      if (!enabled) continue
      if (now < provider.nextDueAt || provider.ticking) continue
      provider.ticking = true
      try {
        const result: void | ProviderTickResult = await provider.instance.tick(provider.context)
        provider.lastError = null
        const delay =
          result?.nextDelayMs && result.nextDelayMs > 0 ? result.nextDelayMs : this.tickMs
        provider.nextDueAt = this.now() + delay
      } catch (error) {
        const message = errorMessage(error)
        provider.lastError = message
        this.options.logger.warn(`provider ${provider.entry.id} 执行出错`, { error: message })
        provider.nextDueAt = this.now() + this.tickMs
      } finally {
        provider.ticking = false
      }
    }
    await this.publishStatus()
  }

  private async ensureLock(): Promise<void> {
    if (this.lock?.isHeld()) return
    if (this.lock) {
      await this.lock.release().catch(() => undefined)
      this.lock = null
      this.owner = false
      this.publishedMonitoring = null
    }
    const lock = await acquireMonitorLock(this.lockPath)
    if (!lock) {
      this.owner = false
      return
    }
    this.lock = lock
    this.owner = true
    this.options.logger.info("已接管额度监控", {
      lockPath: this.lockPath,
      providers: this.providers.map((provider) => provider.entry.id),
    })
  }

  private async releaseLock(): Promise<void> {
    if (!this.lock) return
    const lock = this.lock
    this.lock = null
    this.owner = false
    this.publishedMonitoring = null
    await lock.release().catch(() => undefined)
  }
}
