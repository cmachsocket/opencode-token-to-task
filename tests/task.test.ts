import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { SessionTaskController } from "../src/core/tasks"
import type { TaskSpec } from "../src/core/types"
import { FailingInterruptSessions, FakeLogger, FakeSessions, MemoryStorage } from "./helpers"

const WINDOW_END = 1_700_018_000_000

/** 造一个临时工作目录。 */
function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "token-task-test-"))
}

/** 构造一个通用任务控制器。 */
function controller(
  sessions = new FakeSessions(),
  storage = new MemoryStorage(),
  logger = new FakeLogger(),
) {
  return {
    sessions,
    storage,
    logger,
    tasks: new SessionTaskController({
      instanceId: "minimax",
      storage,
      sessions,
      logger,
      now: () => 1_700_000_000_000,
    }),
  }
}

/** 一份任务描述。 */
function spec(directory: string): TaskSpec {
  return { directory, prompt: "继续证明", title: "证明任务续跑" }
}

describe("SessionTaskController", () => {
  it("新建会话、发提示词并记下活动任务", async () => {
    const h = controller()
    const directory = tempDir()
    const result = await h.tasks.start(spec(directory), {
      key: String(WINDOW_END),
      metadata: { windowEnd: WINDOW_END },
    })

    expect(result.skipped).toBe(false)
    expect(result.sessionID).toBe("ses_1")
    expect(h.sessions.prompts).toEqual([{ sessionID: "ses_1", text: "继续证明" }])
    expect(h.sessions.created[0]?.directory).toBe(directory)
    expect(h.sessions.created[0]?.metadata["token-task"]).toMatchObject({
      instanceId: "minimax",
      key: String(WINDOW_END),
    })
    expect((await h.tasks.active())?.sessionID).toBe("ses_1")
    expect((await h.tasks.meta()).lastSessionID).toBe("ses_1")
  })

  it("同一 key 重复触发时跳过", async () => {
    const h = controller()
    const directory = tempDir()
    const options = { key: String(WINDOW_END) }
    await h.tasks.start(spec(directory), options)
    const second = await h.tasks.start(spec(directory), options)

    expect(second.skipped).toBe(true)
    expect(second.reason).toContain("已经触发过")
    expect(h.sessions.created).toHaveLength(1)
  })

  it("会话列表里已经有标记会话时跳过", async () => {
    const h = controller()
    const directory = tempDir()
    await h.sessions.create({
      title: "旧的",
      directory,
      metadata: { "token-task": { instanceId: "minimax", key: String(WINDOW_END) } },
    })
    const result = await h.tasks.start(spec(directory), { key: String(WINDOW_END) })
    expect(result.skipped).toBe(true)
    expect(h.sessions.created).toHaveLength(1)
  })

  it("兼容旧版 windowEnd 标记", async () => {
    const h = controller()
    const directory = tempDir()
    await h.sessions.create({
      title: "旧的",
      directory,
      metadata: { "token-task": { windowEnd: WINDOW_END } },
    })
    const result = await h.tasks.start(spec(directory), { key: String(WINDOW_END) })
    expect(result.skipped).toBe(true)
    expect(h.sessions.created).toHaveLength(1)
  })

  it("强制执行时忽略已触发的限制，并停掉旧任务", async () => {
    const h = controller()
    const directory = tempDir()
    await h.tasks.start(spec(directory), { key: String(WINDOW_END) })
    const forced = await h.tasks.start(spec(directory), { key: String(WINDOW_END), force: true })

    expect(forced.skipped).toBe(false)
    expect(h.sessions.created).toHaveLength(2)
    expect(h.sessions.interrupted).toEqual(["ses_1"])
    expect((await h.tasks.meta()).lastStopReason).toBe("被新的续跑任务接手")
  })

  it("stop 中断会话并清掉活动任务", async () => {
    const h = controller()
    const directory = tempDir()
    await h.tasks.start(spec(directory), { key: String(WINDOW_END) })
    const result = await h.tasks.stop("额度用完")

    expect(result.stopped).toBe(true)
    expect(result.reason).toBe("额度用完")
    expect(h.sessions.interrupted).toEqual(["ses_1"])
    expect(await h.tasks.active()).toBeNull()
    expect((await h.tasks.meta()).lastStopReason).toBe("额度用完")
  })

  it("没有任务时 stop 不报成功", async () => {
    const h = controller()
    const result = await h.tasks.stop("额度用完")
    expect(result.stopped).toBe(false)
    expect(result.sessionID).toBeNull()
  })

  it("中断失败时不报成功", async () => {
    const sessions = new FailingInterruptSessions()
    const h = controller(sessions)
    const directory = tempDir()
    await h.tasks.start(spec(directory), { key: String(WINDOW_END) })
    const result = await h.tasks.stop("额度用完")
    expect(result.stopped).toBe(false)
    expect(result.reason).toContain("停掉任务失败")
    expect(await h.tasks.active()).toBeNull()
  })

  it("forget 只清跟踪，不打断会话", async () => {
    const h = controller()
    const directory = tempDir()
    await h.tasks.start(spec(directory), { key: String(WINDOW_END) })
    await h.tasks.forget()
    expect(await h.tasks.active()).toBeNull()
    expect(h.sessions.interrupted).toEqual([])
  })
})
