import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"

/** 插件在 XDG 体系下的名字：配置、日志、状态都按它分目录。 */
export const PLUGIN_NAME = "opencode-token-to-task"

/**
 * 默认配置目录：`$XDG_CONFIG_HOME/opencode-token-to-task`。
 *
 * 没设置 `XDG_CONFIG_HOME` 时退回 `~/.config/opencode-token-to-task`。
 */
export function defaultConfigDir(): string {
  const config = process.env.XDG_CONFIG_HOME?.trim()
  const base = config && isAbsolute(config) ? config : join(homedir(), ".config")
  return join(base, PLUGIN_NAME)
}

/** 默认配置文件：配置目录下的 `config.json`。 */
export function defaultConfigFile(): string {
  return join(defaultConfigDir(), "config.json")
}

/**
 * 默认日志目录：`$XDG_STATE_HOME/opencode-token-to-task/logs`。
 *
 * 没设置 `XDG_STATE_HOME` 时退回 `~/.local/state/opencode-token-to-task/logs`。
 */
export function defaultLogDir(): string {
  const state = process.env.XDG_STATE_HOME?.trim()
  const base = state && isAbsolute(state) ? state : join(homedir(), ".local", "state")
  return join(base, PLUGIN_NAME, "logs")
}

/** 展开路径开头的 `~` 或 `~/`，其余原样返回。 */
export function expandTilde(value: string): string {
  if (value === "~") return homedir()
  if (value.startsWith("~/")) return join(homedir(), value.slice(2))
  return value
}
