import type { ResolvedTheme } from "@opencode/theme/tui"
import { createSignal, For, onCleanup, Show } from "solid-js"
import type { ProviderStatus, StatusReport } from "./core/status"
import type { ProviderLevel } from "./core/types"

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

type ThemeColor = ResolvedTheme["text"]["base"]

function levelColor(theme: ResolvedTheme, level: ProviderLevel): ThemeColor {
  switch (level) {
    case "error":
      return theme.text.feedback.error.base
    case "warning":
      return theme.text.feedback.warning.base
    case "ok":
      return theme.text.feedback.success.base
    case "info":
      return theme.text.feedback.info.base
    default:
      return theme.text.muted
  }
}

function levelSeverity(level: ProviderLevel): number {
  switch (level) {
    case "error":
      return 4
    case "warning":
      return 3
    case "ok":
      return 2
    case "info":
      return 1
    default:
      return 0
  }
}

/** 挑出最需要展示的 provider：等级最高的那个。 */
function worstProvider(report: StatusReport): ProviderStatus | undefined {
  let worst: ProviderStatus | undefined
  for (const provider of report.providers) {
    if (!worst || levelSeverity(provider.level) > levelSeverity(worst.level)) {
      worst = provider
    }
  }
  return worst
}

/** 面板里的一行：左边是标签，右边是值。 */
function Row(props: { label: string; value: string; theme: ResolvedTheme; color?: ThemeColor }) {
  return (
    <box flexDirection="row" gap={2}>
      <text fg={props.theme.text.muted}>{props.label.padEnd(8)}</text>
      <text fg={props.color ?? props.theme.text.base}>{props.value}</text>
    </box>
  )
}

/** 单个 provider 的状态块。 */
function ProviderBlock(props: { provider: ProviderStatus; theme: ResolvedTheme }) {
  const color = () => levelColor(props.theme, props.provider.level)
  const state = () => (props.provider.enabled ? "" : "（已关闭）")
  const task = () => {
    const provider = props.provider
    if (provider.activeSessionID) return `正在跑（${provider.activeSessionID}）`
    if (provider.lastSessionID) return `上一次是 ${provider.lastSessionID}`
    return "没有正在跑的会话"
  }
  return (
    <box flexDirection="column">
      <Row
        label="Provider"
        value={`${props.provider.title} · ${props.provider.id}${state()}`}
        color={color()}
        theme={props.theme}
      />
      <Row label="状态" value={props.provider.summary} color={color()} theme={props.theme} />
      <Row label="任务" value={task()} theme={props.theme} />
      <Show when={props.provider.lastStopReason}>
        {(reason: () => string) => (
          <Row
            label="上次停手"
            value={reason()}
            color={props.theme.text.feedback.warning.base}
            theme={props.theme}
          />
        )}
      </Show>
      <Show when={props.provider.lastError}>
        {(message: () => string) => (
          <Row
            label="错误"
            value={message()}
            color={props.theme.text.feedback.error.base}
            theme={props.theme}
          />
        )}
      </Show>
    </box>
  )
}

/** 面板正文：根据状态报告渲染全局状态与各 provider。 */
function StatusBody(props: { status: StatusReport; theme: ResolvedTheme }) {
  const enabledColor = () =>
    props.status.enabled
      ? props.theme.text.feedback.success.base
      : props.theme.text.feedback.warning.base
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
      </box>
      <Show
        when={props.status.providers.length > 0}
        fallback={<text fg={props.theme.text.feedback.warning.base}>还没有配置 provider</text>}
      >
        <For each={props.status.providers}>
          {(provider) => <ProviderBlock provider={provider} theme={props.theme} />}
        </For>
      </Show>
      <Show when={props.status.lastError}>
        {(message: () => string) => (
          <text fg={props.theme.text.feedback.error.base}>全局错误：{message()}</text>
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
  const hints = [
    "/token-task enable [provider]",
    "/token-task disable [provider]",
    "/token-task run [provider]",
    "/token-task stop [provider]",
  ]
  return (
    <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingTop={1} gap={1}>
      <box flexDirection="row" justifyContent="space-between">
        <text fg={props.theme.text.base}>
          <b>额度续跑</b>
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

/** 首页状态栏里的角标：一眼看到开关与各 provider 的概况。 */
export function StatusBadge(props: { source: StatusSource; theme: ResolvedTheme }) {
  const { status } = createStatus(props.source, BADGE_POLL_MS)
  const text = () => {
    const report = status()
    if (!report) return "额度续跑"
    if (!report.enabled) return "额度续跑 关"
    const provider = worstProvider(report)
    if (!provider) return "额度续跑 开"
    return `额度续跑 开 · ${provider.summary}`
  }
  const color = () => {
    const report = status()
    if (!report || !report.enabled) return props.theme.text.muted
    const provider = worstProvider(report)
    if (!provider) return props.theme.text.feedback.success.base
    return levelColor(props.theme, provider.level)
  }
  return <text fg={color()}>{text()}</text>
}
