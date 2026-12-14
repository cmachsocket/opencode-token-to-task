/**
 * 把毫秒时长写成人类看得懂的短句。
 *
 * 用于日志与 TUI 提示：`2h30m`、`45m`、`12s`。
 *
 * @param ms 时长（毫秒）；不是有限正数时返回 `-`。
 * @returns 格式化后的时长。
 */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "-"
  const totalSeconds = Math.floor(ms / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return `${hours}h${minutes}m`
  if (minutes > 0) return `${minutes}m`
  return `${seconds}s`
}

/**
 * 把小时数换算成毫秒。
 *
 * @param hours 小时数。
 * @returns 毫秒数。
 */
export function hoursToMs(hours: number): number {
  return Math.round(hours * 60 * 60 * 1000)
}

/**
 * 把 epoch 毫秒格式化成 `MM-DD HH:mm`。
 *
 * @param ms epoch 毫秒；无效时返回 `-`。
 * @returns 格式化后的时间。
 */
export function formatClock(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "-"
  const date = new Date(ms)
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
