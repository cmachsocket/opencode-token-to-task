import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { loadActiveTask, stopActiveTask, trackActiveTask } from "../src/active"
import { STORAGE_KEYS } from "../src/state"
import { runTask, stopTask } from "../src/task"
import { FailingInterruptSessions, FakeLogger, FakeSessions, MemoryStorage } from "./helpers"

const WINDOW_END = 1_700_018_000_000

/** 造一个临时工作目录。 */
function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "token-task-test-"))
}

describe("runTask", () => {
  it("新建会话、发提示词并记下窗口", async () => {
    const logger = new FakeLogger()
    const storage = new MemoryStorage()
    const sessions = new FakeSessions()
    const directory = tempDir()

    const result = await runTask(
      { sessions, storage, logger },
      {
        directory,
        prompt: "继续证明",
        title: "证明任务续跑",
        windowEnd: WINDOW_END,
        remainingMs: 60_000,
        now: () => 1_700_000_000_000,
      },
    )

    expect(result.skipped).toBe(false)
    expect(result.sessionID).toBe("ses_1")
    expect(sessions.prompts).toEqual([{ sessionID: "ses_1", text: "继续证明" }])
    expect(sessions.created[0]?.directory).toBe(directory)
    expect(sessions.created[0]?.metadata["token-task"]).toMatchObject({ windowEnd: WINDOW_END })
    expect(await storage.get(STORAGE_KEYS.lastWindow)).toBe(WINDOW_END)
  })

  it("同一窗口重复触发时跳过", async () => {
    const logger = new FakeLogger()
    const storage = new MemoryStorage()
    const sessions = new FakeSessions()
    const directory = tempDir()
    const request = {
      directory,
      prompt: "继续证明",
      title: "证明任务续跑",
      windowEnd: WINDOW_END,
      remainingMs: 60_000,
    }

    await runTask({ sessions, storage, logger }, request)
    const second = await runTask({ sessions, storage, logger }, request)

    expect(second.skipped).toBe(true)
    expect(second.reason).toContain("已经触发过")
    expect(sessions.created).toHaveLength(1)
  })

  it("会话列表里已经有标记会话时跳过", async () => {
    const logger = new FakeLogger()
    const storage = new MemoryStorage()
    const sessions = new FakeSessions()
    const directory = tempDir()

    await sessions.create({
      title: "旧的",
      directory,
      metadata: { "token-task": { windowEnd: WINDOW_END } },
    })

    const result = await runTask(
      { sessions, storage, logger },
      {
        directory,
        prompt: "继续证明",
        title: "证明任务续跑",
        windowEnd: WINDOW_END,
        remainingMs: 60_000,
      },
    )

    expect(result.skipped).toBe(true)
    expect(sessions.created).toHaveLength(1)
  })

  it("强制执行时忽略已触发的限制", async () => {
    const logger = new FakeLogger()
    const storage = new MemoryStorage()
    const sessions = new FakeSessions()
    const directory = tempDir()
    const request = {
      directory,
      prompt: "继续证明",
      title: "证明任务续跑",
      windowEnd: WINDOW_END,
      remainingMs: 60_000,
    }

    await runTask({ sessions, storage, logger }, request)
    const forced = await runTask({ sessions, storage, logger }, { ...request, force: true })

    expect(forced.skipped).toBe(false)
    expect(sessions.created).toHaveLength(2)
  })
})

describe("stopTask", () => {
  it("中断会话", async () => {
    const logger = new FakeLogger()
    const sessions = new FakeSessions()
    const result = await stopTask(
      { sessions, storage: new MemoryStorage(), logger },
      { sessionID: "ses_1", reason: "额度用完" },
    )
    expect(result.stopped).toBe(true)
    expect(result.reason).toBe("额度用完")
    expect(sessions.interrupted).toEqual(["ses_1"])
  })

  it("中断失败时不报成功", async () => {
    const logger = new FakeLogger()
    const sessions = new FailingInterruptSessions()
    const result = await stopTask(
      { sessions, storage: new MemoryStorage(), logger },
      { sessionID: "ses_1", reason: "额度用完" },
    )
    expect(result.stopped).toBe(false)
    expect(result.reason).toContain("停掉任务失败")
  })
})

describe("active task", () => {
  it("记下、读出并停掉正在跑的任务", async () => {
    const logger = new FakeLogger()
    const storage = new MemoryStorage()
    const sessions = new FakeSessions()

    await trackActiveTask(
      { sessions, storage, logger },
      { sessionID: "ses_9", windowEnd: WINDOW_END, startedAt: 1_700_000_000_000 },
    )
    const active = await loadActiveTask({ sessions, storage, logger })
    expect(active?.sessionID).toBe("ses_9")

    const stopped = await stopActiveTask({ sessions, storage, logger }, "额度用完")
    expect(stopped.stopped).toBe(true)
    expect(stopped.sessionID).toBe("ses_9")
    expect(sessions.interrupted).toEqual(["ses_9"])
    expect(await loadActiveTask({ sessions, storage, logger })).toBeNull()
  })

  it("没有正在跑的任务时什么都不做", async () => {
    const logger = new FakeLogger()
    const storage = new MemoryStorage()
    const sessions = new FakeSessions()
    const stopped = await stopActiveTask({ sessions, storage, logger }, "额度用完")
    expect(stopped.stopped).toBe(false)
    expect(stopped.sessionID).toBeNull()
    expect(sessions.interrupted).toEqual([])
  })
})
