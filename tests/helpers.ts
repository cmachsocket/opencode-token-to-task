import type { ModelRef } from "../src/config"
import type { Logger } from "../src/logger"
import type { JsonValue, StorageAdapter } from "../src/state"
import type { SessionAdapter, SessionOutcome, SessionState, SessionSummary } from "../src/task"

/** 记录日志的假日志器。 */
export class FakeLogger implements Logger {
  readonly entries: { level: string; message: string }[] = []

  debug(message: string): void {
    this.entries.push({ level: "debug", message })
  }

  info(message: string): void {
    this.entries.push({ level: "info", message })
  }

  warn(message: string): void {
    this.entries.push({ level: "warn", message })
  }

  error(message: string): void {
    this.entries.push({ level: "error", message })
  }

  /** 取出全部警告信息。 */
  warnings(): string[] {
    return this.entries.filter((entry) => entry.level === "warn").map((entry) => entry.message)
  }
}

/** 内存版插件存储。 */
export class MemoryStorage implements StorageAdapter {
  private readonly data = new Map<string, JsonValue>()

  async get(key: string): Promise<JsonValue | undefined> {
    return this.data.get(key)
  }

  async set(key: string, value: JsonValue): Promise<void> {
    this.data.set(key, value)
  }

  async remove(key: string): Promise<void> {
    this.data.delete(key)
  }

  /** 直接塞一条数据进去，用来模拟别的插件写过状态。 */
  seed(key: string, value: JsonValue): void {
    this.data.set(key, value)
  }
}

/** 一次会话创建请求。 */
export interface CreatedSession {
  title: string
  directory: string
  agent?: string
  model?: ModelRef
  metadata: Record<string, JsonValue>
}

/** 假会话接口：记录所有调用，方便断言。 */
export class FakeSessions implements SessionAdapter {
  readonly created: CreatedSession[] = []
  readonly prompts: { sessionID: string; text: string }[] = []
  readonly interrupted: string[] = []
  readonly listed: { directory: string; limit: number }[] = []
  private readonly sessions: SessionSummary[] = []
  private readonly states = new Map<string, SessionState>()
  private counter = 0

  async create(input: {
    title: string
    directory: string
    agent?: string
    model?: ModelRef
    metadata: Record<string, JsonValue>
  }): Promise<{ id: string }> {
    this.counter += 1
    const id = `ses_${this.counter}`
    this.created.push({
      title: input.title,
      directory: input.directory,
      ...(input.agent ? { agent: input.agent } : {}),
      ...(input.model ? { model: input.model } : {}),
      metadata: input.metadata,
    })
    this.sessions.unshift({ id, title: input.title, metadata: input.metadata })
    this.states.set(id, { running: true, completed: false })
    return { id }
  }

  async prompt(input: { sessionID: string; text: string }): Promise<void> {
    this.prompts.push(input)
  }

  async list(input: { directory: string; limit: number }): Promise<SessionSummary[]> {
    this.listed.push(input)
    return this.sessions
  }

  async interrupt(input: { sessionID: string }): Promise<void> {
    this.interrupted.push(input.sessionID)
  }

  async get(input: { sessionID: string }): Promise<SessionState | null> {
    return this.states.get(input.sessionID) ?? null
  }

  /** 把某个会话标成已经跑完。 */
  finish(sessionID: string, outcome: SessionOutcome = "succeeded"): void {
    this.states.set(sessionID, { running: false, completed: true, outcome })
  }
}

/** 让 `interrupt` 失败的会话接口。 */
export class FailingInterruptSessions extends FakeSessions {
  override async interrupt(): Promise<void> {
    throw new Error("中断失败")
  }
}
