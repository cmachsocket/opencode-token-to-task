# Changelog

## [0.4.0] - 2026-12-31

- 新增内置 `opencode-go` provider：轮询 OpenCode Go 的 5 小时、周、月三档用量，预测到月重置前的可花额度，月额度花不完时自动续跑、任一一档用尽时停手。
- `opencode-go` 支持自动跟随 OpenCode 里 OpenCode Go provider 的密钥，无需在插件配置里重复填写 API Key。

## [0.3.0] - 2026-12-21

- 重构为 provider 无关架构：核心（锁/调度/任务控制/状态/RPC/TUI）与 provider 模块解耦，触发时机与触发机制下放到 provider。
- 配置改为 `providers` 列表，每个实例可配置 `task` 与自己的 `options`；支持通过 `module` 加载外部 provider 脚本模块。
- MiniMax 逻辑迁入 `src/providers/minimax/`，原有触发/停止/续开行为与旧版扁平配置自动迁移保持兼容。
- TUI 命令支持可选的 `[provider]` 参数；面板与底栏角标改为通用多 provider 渲染。

## [0.2.0] - 2026-12-19

- 正在跑的续跑任务提前结束后，自动在额度窗口内开下一个任务；额度不足或开关关闭时不再新开。

## [0.1.0] - 2026-12-15

- 监控 MiniMax 5 小时限额，额度还剩 `triggerRemainingHours` 时在指定目录自动续跑任务。
- 额度还剩 `stopRemainingMinutes` / `stopRemainingPercent` 时停掉正在跑的任务，额度用尽后不再触发新的续跑。
- TUI 命令 `/token-task`：查看状态、打开状态面板、开关自动续跑、手动续跑、手动停手。
- Solid JSX 的 TUI 界面：会话面板 `token-task.status` 与首页底部状态角标。
- 机器级文件锁选主，多个 OpenCode 实例只会有一个在查额度。
