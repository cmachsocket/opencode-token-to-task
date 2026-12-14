import { formatClock, formatDuration } from "./format"
import type { StatusReport } from "./status"

/**
 * 把状态报告渲染成一段可以放进提示条的文字。
 *
 * @param status 状态报告。
 * @returns 多行文本。
 */
export function formatStatus(status: StatusReport): string {
  const lines: string[] = []
  lines.push(`自动续跑：${status.enabled ? "已开启" : "已关闭"}`)
  lines.push(`监控：${status.monitoring ? "运行中" : "未运行"}`)
  lines.push(`目录：${status.directory}`)
  if (status.quota) {
    const percent =
      status.quota.remainingPercent === null ? "未知" : `${status.quota.remainingPercent}%`
    lines.push(
      `额度：还剩 ${formatDuration(status.quota.remainingMs)}（${percent}），窗口 ${formatClock(status.quota.windowEnd)} 结束`,
    )
  } else {
    lines.push("额度：还没有数据")
  }
  if (status.activeSessionID) {
    lines.push(`任务：正在跑（${status.activeSessionID}）`)
  } else if (status.lastSessionID) {
    lines.push(`任务：上一次是 ${status.lastSessionID}`)
  } else {
    lines.push("任务：没有正在跑的会话")
  }
  if (status.lastStopReason) {
    lines.push(`上次停手：${status.lastStopReason}`)
  }
  lines.push(
    `触发：还剩 ${status.triggerRemainingHours}h 时开始；还剩 ${status.stopRemainingMinutes}m 或 ${status.stopRemainingPercent}% 时停手`,
  )
  if (!status.apiKeyConfigured) {
    lines.push("提示：没有配置 API Key，查不到额度")
  }
  if (status.lastError) {
    lines.push(`错误：${status.lastError}`)
  }
  return lines.join("\n")
}
