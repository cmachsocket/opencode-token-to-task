/** 插件在 TUI 里注册的命令名与别名。 */
const COMMAND_NAMES = ["token-task", "token2task"]

/**
 * 从斜杠命令的原始输入里取出参数列表。
 *
 * 有的版本会把命令名一起传进来（还可能带斜杠），这里都认。
 * 第一个元素是子命令（保持原始大小写），后面的元素原样返回。
 */
export function parseArgs(input: string | undefined): string[] {
  let text = (input ?? "").trim()
  if (text.startsWith("/")) text = text.slice(1).trim()
  const lower = text.toLowerCase()
  for (const name of COMMAND_NAMES) {
    if (lower === name) return []
    if (lower.startsWith(`${name} `)) {
      text = text.slice(name.length).trim()
      break
    }
  }
  return text ? text.split(/\s+/).filter(Boolean) : []
}

/**
 * 从斜杠命令的原始输入里取出子命令（小写）。
 *
 * @param input 原始输入。
 * @returns 子命令；没有子命令时返回空字符串。
 */
export function parseCommand(input: string | undefined): string {
  return parseArgs(input)[0]?.toLowerCase() ?? ""
}
