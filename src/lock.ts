import { mkdirSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import lockfile from "@bybrave/proper-lockfile2"

/**
 * 锁的过期时间：超过这么久没有心跳，锁可被其它实例接管。
 *
 * 插件与 opencode 同进程，事件循环被长任务阻塞时心跳会延迟，
 * 窗口太小会把"机器繁忙"误判成"锁失效"。
 */
export const LOCK_STALE_MS = 120_000

/** 心跳间隔：必须明显小于过期时间。 */
export const LOCK_UPDATE_MS = 15_000

/** 监控锁句柄。 */
export interface MonitorLock {
  /** 锁目录路径。 */
  readonly path: string
  /** 锁是不是还归自己：心跳失效后为 false。 */
  isHeld(): boolean
  /** 释放锁；必须等待完成，确保底层句柄真正关闭。 */
  release(): Promise<void>
}

/**
 * 监控锁路径。
 *
 * 按用户隔离：共享临时目录里的同名锁会被同机其它用户预建抢占。
 */
export function monitorLockPath(): string {
  const base = process.env.XDG_RUNTIME_DIR?.trim() || os.tmpdir()
  const uid = typeof process.getuid === "function" ? String(process.getuid()) : "user"
  return path.join(base, `opencode-token-to-task-${uid}.lock`)
}

/**
 * 独占一份路径。
 *
 * 锁本体是一个目录：库用原子 `mkdir` 抢占，心跳刷新目录的修改时间。
 * 同一个机器上只允许一个实例跑监控，其它实例安静退让。
 *
 * @param lockPath 锁目录路径。
 * @returns 取得锁时返回句柄，已被占用时返回 undefined。
 */
export async function acquireMonitorLock(lockPath: string): Promise<MonitorLock | undefined> {
  try {
    mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 })
    let compromised = false
    const release = await lockfile.lock(lockPath, {
      lockfilePath: lockPath,
      // 目标文件并不存在，只要锁目录即可，不需要解析真实路径。
      realpath: false,
      stale: LOCK_STALE_MS,
      update: LOCK_UPDATE_MS,
      onCompromised: () => {
        compromised = true
      },
    })
    return {
      path: lockPath,
      isHeld: () => !compromised,
      release: async () => {
        try {
          await release()
        } catch (error) {
          // 锁已经被判定失效时释放会报 ERELEASED，锁目录由接管方清理。
          if ((error as NodeJS.ErrnoException).code !== "ERELEASED") throw error
        }
      },
    }
  } catch (error) {
    // 锁被占用是正常情况，其它错误交给调用方处理。
    if ((error as NodeJS.ErrnoException).code === "ELOCKED") return undefined
    throw error
  }
}
