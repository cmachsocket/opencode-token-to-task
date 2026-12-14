import type { ResolvedTheme } from "@opencode/theme/tui"
import { createSignal, For, onCleanup, Show } from "solid-js"
import { formatClock, formatDuration } from "./format"
import type { StatusReport } from "./status"

/** 面板用到的状态查询接口。 */
export interface StatusSource {
  status(input: Record<string, never>): Promise<StatusReport>
}

/** 状态面板的注册名。 */
export const PANEL_NAME = "token-task.status"

/** 面板与角标的刷新间隔（毫秒）。 */
const PANEL_POLL_MS = 3_000
const BADGE_POLL_MS = 15_000

/**
 * 定时拉取状态。
 *
 * @param source 状态查询接口。
 * @param intervalMs 刷新间隔。
 * @returns 当前状态、错误信息与手动刷新函数。
 */
function createStatus(source: StatusSource, intervalMs: number) {
  const [status, setStatus] = createSignal<StatusReport | null>(null)
  const [error, setError] = createSignal<string | null>(null)
  let alive = true
  const refresh = async () => {
    try {
      const next = await source.status({})
      if (!alive) return
      setStatus(next)
      setError(null)
    } catch (err) {
      if (!alive) return
      setError(err instanceof Error ? err.message : String(err))
    }
  }
  void refresh()
  const timer = setInterval(() => {
    void refresh()
  }, intervalMs)
  onCleanup(() => {
    alive = false
    clearInterval(timer)
  })
  return { status, error, refresh }
}

/** 把额度百分比写成文字。 */
function percentText(percent: number | null): string {
  return percent === null ? "未知" : `${percent}%`
}

/** 额度剩余时间短到该停手了。 */
function urgent(status: StatusReport): boolean {
  const quota = status.quota
  if (!quota) return false
  if (quota.remainingPercent !== null && quota.remainingPercent <= status.stopRemainingPercent) {
    return true
  }
  return quota.remainingMs > 0 && quota.remainingMs <= status.stopRemainingMinutes * 60_000
}

/** 主题里的颜色类型。 */
type ThemeColor = ResolvedTheme["text"]["base"]

/** 面板里的一行：左边是标签，右边是值。 */
function Row(props: { label: string; value: string; theme: ResolvedTheme; color?: ThemeColor }) {
  return (
    <box flexDirection="row" gap={2}>
      <text fg={props.theme.text.muted}>{props.label.padEnd(8)}</text>
      <text fg={props.color ?? props.theme.text.base}>{props.value}</text>
    </box>
  )
}

/** 面板正文：根据状态报告渲染各行。 */
function StatusBody(props: { status: StatusReport; theme: ResolvedTheme }) {
  const theme = () => props.theme
  const enabledColor = () =>
    props.status.enabled ? theme().text.feedback.success.base : theme().text.feedback.warning.base
  const quotaColor = () => {
    if (!props.status.quota) return theme().text.muted
    return urgent(props.status) ? theme().text.feedback.warning.base : theme().text.base
  }
  const quotaText = () => {
    const quota = props.status.quota
    if (!quota) return "还没有数据"
    return `还剩 ${formatDuration(quota.remainingMs)}（${percentText(quota.remainingPercent)}），窗口 ${formatClock(quota.windowEnd)} 结束`
  }
  return (
    <box flexDirection="column" gap={1}>
      <box flexDirection="column">
        <Row
          label="自动续跑"
          value={props.status.enabled ? "已开启" : "已关闭"}
          color={enabledColor()}
          theme={props.theme}
        />
        <Row
          label="监控"
          value={props.status.monitoring ? "运行中" : "未运行"}
          theme={props.theme}
        />
        <Row label="额度" value={quotaText()} color={quotaColor()} theme={props.theme} />
        <Row
          label="任务"
          value={
            props.status.activeSessionID
              ? `正在跑（${props.status.activeSessionID}）`
              : props.status.lastSessionID
                ? `上一次是 ${props.status.lastSessionID}`
                : "没有正在跑的会话"
          }
          theme={props.theme}
        />
        <Show when={props.status.lastStopReason}>
          {(reason: () => string) => (
            <Row
              label="上次停手"
              value={reason()}
              color={props.theme.text.feedback.warning.base}
              theme={props.theme}
            />
          )}
        </Show>
        <Row
          label="阈值"
          value={`还剩 ${props.status.triggerRemainingHours}h 时触发；还剩 ${props.status.stopRemainingMinutes}m 或 ${props.status.stopRemainingPercent}% 时停手`}
          theme={props.theme}
        />
        <Row label="目录" value={props.status.directory} theme={props.theme} />
      </box>
      <Show when={!props.status.apiKeyConfigured}>
        <text fg={props.theme.text.feedback.warning.base}>
          没有配置 API Key，查不到额度（/token-task help 查看用法）
        </text>
      </Show>
      <Show when={props.status.lastError}>
        {(message: () => string) => (
          <text fg={props.theme.text.feedback.error.base}>错误：{message()}</text>
        )}
      </Show>
    </box>
  )
}

/** 会话面板：展示额度续跑的完整状态。 */
export function StatusPanel(props: {
  source: StatusSource
  theme: ResolvedTheme
  onClose: () => void
}) {
  const { status, error } = createStatus(props.source, PANEL_POLL_MS)
  const hints = ["/token-task enable", "/token-task disable", "/token-task run", "/token-task stop"]
  return (
    <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingTop={1} gap={1}>
      <box flexDirection="row" justifyContent="space-between">
        <text fg={props.theme.text.base}>
          <b>MiniMax 额度续跑</b>
        </text>
        <text fg={props.theme.text.muted} onMouseDown={props.onClose}>
          esc 关闭
        </text>
      </box>
      <Show when={error()}>
        {(message: () => string) => (
          <text fg={props.theme.text.feedback.error.base}>{message()}</text>
        )}
      </Show>
      <Show when={status()} fallback={<text fg={props.theme.text.muted}>读取中…</text>}>
        {(report: () => StatusReport) => <StatusBody status={report()} theme={props.theme} />}
      </Show>
      <box flexDirection="column">
        <text fg={props.theme.text.muted}>命令</text>
        <For each={hints}>
          {(hint) => (
            <text fg={props.theme.text.muted}>
              {"  "}
              {hint}
            </text>
          )}
        </For>
      </box>
    </box>
  )
}

/** 首页状态栏里的角标：一眼看到开关与额度剩余。 */
export function StatusBadge(props: { source: StatusSource; theme: ResolvedTheme }) {
  const { status } = createStatus(props.source, BADGE_POLL_MS)
  const text = () => {
    const report = status()
    if (!report) return "额度续跑"
    if (!report.enabled) return "额度续跑 关"
    const quota = report.quota
    if (!quota) return "额度续跑 开"
    return `额度续跑 开 · 剩${formatDuration(quota.remainingMs)} ${percentText(quota.remainingPercent)}`
  }
  const color = () => {
    const report = status()
    if (!report || !report.enabled) return props.theme.text.muted
    if (urgent(report)) return props.theme.text.feedback.warning.base
    return props.theme.text.feedback.success.base
  }
  return <text fg={color()}>{text()}</text>
}
