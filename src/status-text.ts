import { formatClock } from "./format"
import type { StatusReport } from "./core/status"

/**
 * 把状态报告渲染成一段可以放进提示条的文字。
 *
 * 只展示通用字段和 provider 自己给出的摘要，不依赖具体 provider 类型。
 */
export function formatStatus(status: StatusReport): string {
  const lines: string[] = []
  lines.push(`自动续跑：${status.enabled ? "已开启" : "已关闭"}`)
  lines.push(`监控：${status.monitoring ? "运行中" : "未运行"}`)
  if (status.providers.length === 0) {
    lines.push("Provider：还没有配置")
  }
  for (const provider of status.providers) {
    lines.push("")
    const state = provider.enabled ? "" : "（已关闭）"
    lines.push(`[${provider.title}] ${provider.id}${state}`)
    lines.push(`状态：${provider.summary}`)
    if (provider.activeSessionID) {
      lines.push(`任务：正在跑（${provider.activeSessionID}）`)
    } else if (provider.lastSessionID) {
      lines.push(`任务：上一次是 ${provider.lastSessionID}`)
    } else {
      lines.push("任务：没有正在跑的会话")
    }
    if (provider.lastStopReason) {
      lines.push(`上次停手：${provider.lastStopReason}`)
    }
    if (provider.lastCheckAt !== null) {
      lines.push(`检查：${formatClock(provider.lastCheckAt)}`)
    }
    if (provider.lastError) {
      lines.push(`错误：${provider.lastError}`)
    }
  }
  if (status.lastError) {
    lines.push("")
    lines.push(`全局错误：${status.lastError}`)
  }
  return lines.join("\n")
}
