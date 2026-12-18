import { loadActiveTask, stopActiveTask, trackActiveTask, type ActiveTaskDeps } from "./active"
import { hoursToMs } from "./format"
import type { PluginConfig } from "./config"
import { acquireMonitorLock, monitorLockPath, type MonitorLock } from "./lock"
import type { Logger } from "./logger"
import type { QuotaSnapshot } from "./minimax"
import type { RunResult, StatusReport } from "./status"
import {
  clearActiveSession,
  readEnabled,
  readLastWindow,
  readSharedStatus,
  writeEnabled,
  writeSharedStatus,
  type StorageAdapter,
} from "./state"
import { evaluateStop } from "./stop"
import { runTask, type SessionAdapter } from "./task"
import { evaluateTrigger } from "./trigger"

/** 监控循环的默认间隔（毫秒）：刷新租约、读开关、决定要不要查额度。 */
export const DEFAULT_TICK_MS = 3_000

/** 监控需要的依赖。 */
export interface MonitorOptions {
  /** 解析后的配置。 */
  config: PluginConfig
  /** 续跑任务的工作目录。 */
  directory: string
  /** 日志器。 */
  logger: Logger
  /** 插件存储。 */
  storage: StorageAdapter
  /** 会话接口。 */
  sessions: SessionAdapter
  /** 查询额度。 */
  fetchQuota: () => Promise<QuotaSnapshot>
  /** 本实例的标识。 */
  owner: string
  /** 锁路径；默认按用户隔离的临时目录。 */
  lockPath?: string
  /** 循环间隔（毫秒）。 */
  tickMs?: number
  /** 取当前时间用。 */
  now?: () => number
}

/**
 * 额度监控。
 *
 * opencode 的服务端是共享的，同一个插件会在每个项目里各加载一份，
 * 所以监控用一把机器级文件锁选主：同一时刻只有一个实例查额度、只触发一次任务。
 */
export class TokenTaskMonitor {
  private readonly options: MonitorOptions
  private readonly now: () => number
  private readonly tickMs: number
  private readonly lockPath: string
  private timer: ReturnType<typeof setTimeout> | null = null
  private lock: MonitorLock | null = null
  private running = false
  private ticking = false
  private owner = false
  private enabled = false
  private snapshot: QuotaSnapshot | null = null
  private lastError: string | null = null
  private lastTriggeredAt: number | null = null
  private lastSessionID: string | null = null
  /** 正在跑的会话；undefined 表示还没从存储里读到。 */
  private activeSessionID: string | null | undefined = undefined
  private lastTriggeredWindowEnd: number | null = null
  private lastCheckAt: number | null = null
  private lastStopAt: number | null = null
  private lastStopReason: string | null = null
  private lastQuotaCheckAt = 0

  constructor(options: MonitorOptions) {
    this.options = options
    this.now = options.now ?? Date.now
    this.tickMs = options.tickMs ?? DEFAULT_TICK_MS
    this.lockPath = options.lockPath ?? monitorLockPath()
  }

  /** 管理正在跑的续跑任务用的依赖。 */
  private get deps(): ActiveTaskDeps {
    return {
      sessions: this.options.sessions,
      storage: this.options.storage,
      logger: this.options.logger,
    }
  }

  /**
   * 启动监控。
   *
   * 启动后立刻跑一轮：能拿到锁的实例马上开始查额度，
   * 拿不到的实例安静等着，每隔一轮再试一次。
   */
  async start(): Promise<void> {
    if (this.running) return
    this.running = true
    this.enabled = await this.resolveEnabled()
    this.activeSessionID = (await loadActiveTask(this.deps))?.sessionID ?? null
    await this.tick()
  }

  /**
   * 停掉监控并交还锁。
   *
   * 不动正在跑的会话：插件热重载不该打断任务。
   */
  async stop(): Promise<void> {
    this.running = false
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    await this.releaseLock()
  }

  /**
   * 打开或关闭自动续跑。
   *
   * 开关写进插件存储，所有实例都能看到；
   * 监控持有者会在下一轮里跟着切换。关闭时会把正在跑的任务停掉。
   *
   * @param enabled 新的开关状态。
   */
  async setEnabled(enabled: boolean): Promise<void> {
    await writeEnabled(this.options.storage, enabled)
    this.enabled = enabled
    this.options.logger.info(enabled ? "自动续跑已开启" : "自动续跑已关闭")
    if (!enabled) await this.stopRunningTask("自动续跑已关闭")
    // 刚打开就查一次，别让用户等满一个轮询周期。
    if (enabled && this.owner) await this.checkQuota()
    await this.publishStatus()
  }

  /**
   * 读取当前状态。
   *
   * @returns 状态报告。
   */
  async status(): Promise<StatusReport> {
    const stored = await readEnabled(this.options.storage)
    const shared = await readSharedStatus(this.options.storage)
    const config = this.options.config
    return {
      enabled: stored ?? config.enabled,
      monitoring: shared?.monitoring ?? false,
      owner: this.owner,
      directory: this.options.directory,
      prompt: config.prompt,
      title: config.title,
      agent: config.agent,
      model: config.model ?? null,
      intervalSeconds: config.intervalSeconds,
      triggerRemainingHours: config.triggerRemainingHours,
      stopRemainingMinutes: config.stopRemainingMinutes,
      stopRemainingPercent: config.stopRemainingPercent,
      apiKeyConfigured: config.apiKey.trim().length > 0,
      apiBaseUrl: config.apiBaseUrl,
      modelName: config.modelName,
      quota: shared?.snapshot ?? null,
      lastError: shared?.lastError ?? null,
      lastTriggeredWindowEnd: shared?.lastTriggeredWindowEnd ?? null,
      lastTriggeredAt: shared?.lastTriggeredAt ?? null,
      lastSessionID: shared?.lastSessionID ?? null,
      activeSessionID:
        this.activeSessionID !== undefined
          ? this.activeSessionID
          : (shared?.activeSessionID ?? null),
      lastStopAt: this.lastStopAt ?? shared?.lastStopAt ?? null,
      lastStopReason: this.lastStopReason ?? shared?.lastStopReason ?? null,
      lastCheckAt: shared?.lastCheckAt ?? null,
    }
  }

  /**
   * 立刻手动续跑一次，不看额度。
   *
   * @returns 执行结果。
   */
  async runNow(): Promise<RunResult> {
    const windowEnd = this.snapshot?.windowEnd ?? 0
    try {
      const result = await this.startTask(windowEnd, this.snapshot?.remainingMs ?? 0, true)
      return {
        ok: !result.skipped,
        sessionID: result.sessionID,
        message: result.reason,
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.lastError = message
      this.options.logger.error("手动续跑失败", { error: message })
      await this.publishStatus()
      return { ok: false, sessionID: null, message }
    }
  }

  /**
   * 手动停掉正在跑的续跑任务。
   *
   * @returns 执行结果。
   */
  async stopNow(): Promise<RunResult> {
    const result = await this.stopRunningTask("手动停掉")
    await this.publishStatus()
    return { ok: result.stopped, sessionID: result.sessionID, message: result.reason }
  }

  /** 读开关：存储里有记录就用它，没有才用配置里的初始值。 */
  private async resolveEnabled(): Promise<boolean> {
    const stored = await readEnabled(this.options.storage)
    return stored ?? this.options.config.enabled
  }

  /** 排下一轮循环。 */
  private schedule(): void {
    if (!this.running) return
    const timer = setTimeout(() => {
      void this.tick()
    }, this.tickMs)
    timer.unref?.()
    this.timer = timer
  }

  /** 跑一轮循环。 */
  private async tick(): Promise<void> {
    if (!this.running) return
    if (this.ticking) return
    this.ticking = true
    try {
      await this.step()
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error)
      this.options.logger.error("监控循环出错", { error: this.lastError })
    } finally {
      this.ticking = false
      this.schedule()
    }
  }

  /** 一轮循环要做的事。 */
  private async step(): Promise<void> {
    await this.ensureLock()
    const enabled = await this.resolveEnabled()
    if (enabled !== this.enabled) {
      this.enabled = enabled
      this.options.logger.info(enabled ? "自动续跑已开启" : "自动续跑已关闭")
      if (!enabled) await this.stopRunningTask("自动续跑已关闭")
    }
    if (!this.owner || !this.enabled) return
    await this.maybeContinue()
    const elapsed = this.now() - this.lastQuotaCheckAt
    if (elapsed < this.options.config.intervalSeconds * 1000) return
    await this.checkQuota()
  }

  /** 正在跑的任务结束后，趁额度还没用完再开下一个。 */
  private async maybeContinue(): Promise<void> {
    const active = await loadActiveTask(this.deps)
    if (!active) {
      this.activeSessionID = null
      return
    }
    let state
    try {
      state = await this.options.sessions.get({ sessionID: active.sessionID })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.options.logger.warn("读取任务状态失败", { sessionID: active.sessionID, error: message })
      return
    }
    if (state && (state.running || !state.completed)) return

    await clearActiveSession(this.options.storage)
    this.activeSessionID = null
    this.options.logger.info("续跑任务已结束，准备开下一个", { sessionID: active.sessionID })

    const snapshot = this.snapshot
    if (!snapshot) {
      await this.publishStatus()
      return
    }
    const elapsed = Math.max(0, this.now() - snapshot.fetchedAt)
    const remainingMs = Math.max(0, snapshot.remainingMs - elapsed)
    const decision = evaluateStop({
      remainingMs,
      remainingPercent: snapshot.remainingPercent,
      thresholdMs: this.options.config.stopRemainingMinutes * 60_000,
      percentThreshold: this.options.config.stopRemainingPercent,
    })
    if (decision.stop) {
      this.options.logger.info("任务已结束，额度不足，不再开下一个", { reason: decision.reason })
      await this.publishStatus()
      return
    }
    try {
      await this.startTask(snapshot.windowEnd, remainingMs, true)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.lastError = message
      this.options.logger.error("续跑任务启动失败", { error: message })
      await this.publishStatus()
    }
  }

  /** 拿到锁的实例才是监控持有者。 */
  private async ensureLock(): Promise<void> {
    if (this.lock?.isHeld()) return
    if (this.lock) {
      await this.lock.release().catch(() => undefined)
      this.lock = null
      this.owner = false
    }
    const lock = await acquireMonitorLock(this.lockPath)
    if (!lock) {
      this.owner = false
      return
    }
    this.lock = lock
    this.owner = true
    this.options.logger.info("已接管额度监控", { lockPath: this.lockPath })
  }

  /** 交还锁。 */
  private async releaseLock(): Promise<void> {
    if (!this.lock) return
    const lock = this.lock
    this.lock = null
    this.owner = false
    await lock.release().catch(() => undefined)
  }

  /** 查一次额度，并按阈值决定要不要停任务、要不要续跑。 */
  private async checkQuota(): Promise<void> {
    this.lastQuotaCheckAt = this.now()
    try {
      const snapshot = await this.options.fetchQuota()
      this.snapshot = snapshot
      this.lastError = null
      this.lastCheckAt = snapshot.fetchedAt
      await this.maybeStop(snapshot)
      await this.maybeTrigger(snapshot)
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error)
      this.options.logger.warn("额度查询失败", { error: this.lastError })
    }
    await this.publishStatus()
  }

  /** 额度快用完时把正在跑的任务停掉。 */
  private async maybeStop(snapshot: QuotaSnapshot): Promise<void> {
    const active = await loadActiveTask(this.deps)
    this.activeSessionID = active?.sessionID ?? null
    const decision = evaluateStop({
      remainingMs: snapshot.remainingMs,
      remainingPercent: snapshot.remainingPercent,
      thresholdMs: this.options.config.stopRemainingMinutes * 60_000,
      percentThreshold: this.options.config.stopRemainingPercent,
    })
    if (!decision.stop) {
      this.options.logger.debug(decision.reason)
      return
    }
    if (!active) {
      this.options.logger.debug(`${decision.reason}，但没有正在跑的任务`)
      return
    }
    this.options.logger.warn(`额度不足，停掉续跑任务：${decision.reason}`)
    await this.stopRunningTask(decision.reason)
  }

  /** 按阈值判断要不要续跑。 */
  private async maybeTrigger(snapshot: QuotaSnapshot): Promise<void> {
    const lastWindow = await readLastWindow(this.options.storage)
    const decision = evaluateTrigger({
      remainingMs: snapshot.remainingMs,
      windowEnd: snapshot.windowEnd,
      thresholdMs: hoursToMs(this.options.config.triggerRemainingHours),
      lastTriggeredWindowEnd: lastWindow,
      remainingPercent: snapshot.remainingPercent,
      stopThresholdMs: this.options.config.stopRemainingMinutes * 60_000,
    })
    if (!decision.trigger) {
      this.options.logger.debug(decision.reason)
      return
    }
    this.options.logger.info(decision.reason)
    await this.startTask(snapshot.windowEnd, snapshot.remainingMs, false)
  }

  /** 开一个会话跑续跑任务。 */
  private async startTask(
    windowEnd: number,
    remainingMs: number,
    force: boolean,
  ): Promise<{ sessionID: string | null; skipped: boolean; reason: string }> {
    const config = this.options.config
    const previous = await loadActiveTask(this.deps)
    const result = await runTask(
      {
        sessions: this.options.sessions,
        storage: this.options.storage,
        logger: this.options.logger,
      },
      {
        directory: this.options.directory,
        prompt: config.prompt,
        title: config.title,
        agent: config.agent || undefined,
        model: config.model,
        windowEnd,
        remainingMs,
        force,
        now: this.now,
      },
    )
    if (!result.skipped && result.sessionID) {
      this.lastSessionID = result.sessionID
      this.lastTriggeredAt = this.now()
      this.lastTriggeredWindowEnd = windowEnd
      // 旧任务还在跑就停掉它：新任务已经接手，两份一起跑只会白烧额度。
      if (previous && previous.sessionID !== result.sessionID) {
        await this.stopRunningTask("被新的续跑任务接手")
      }
      await trackActiveTask(this.deps, {
        sessionID: result.sessionID,
        windowEnd,
        startedAt: this.lastTriggeredAt,
      })
      this.activeSessionID = result.sessionID
    }
    await this.publishStatus()
    return result
  }

  /** 停掉正在跑的任务并记下结果。 */
  private async stopRunningTask(reason: string): Promise<{
    stopped: boolean
    sessionID: string | null
    reason: string
  }> {
    const result = await stopActiveTask(this.deps, reason)
    if (result.sessionID) {
      this.activeSessionID = null
      this.lastStopAt = this.now()
      this.lastStopReason = result.reason
    }
    return result
  }

  /** 把共享状态写进存储，其它实例和 TUI 都读它。 */
  private async publishStatus(): Promise<void> {
    await writeSharedStatus(this.options.storage, {
      snapshot: this.snapshot,
      lastError: this.lastError,
      lastTriggeredAt: this.lastTriggeredAt,
      lastSessionID: this.lastSessionID,
      activeSessionID: this.activeSessionID ?? null,
      lastStopAt: this.lastStopAt,
      lastStopReason: this.lastStopReason,
      lastTriggeredWindowEnd: this.lastTriggeredWindowEnd,
      lastCheckAt: this.lastCheckAt,
      monitoring: this.owner && this.enabled,
      owner: this.options.owner,
      updatedAt: this.now(),
    })
  }
}
