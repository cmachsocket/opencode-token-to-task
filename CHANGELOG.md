# Changelog

## [0.2.0] - 2026-12-19

- 正在跑的续跑任务提前结束后，自动在额度窗口内开下一个任务；额度不足或开关关闭时不再新开。

## [0.1.0] - 2026-12-15

- 监控 MiniMax 5 小时限额，额度还剩 `triggerRemainingHours` 时在指定目录自动续跑任务。
- 额度还剩 `stopRemainingMinutes` / `stopRemainingPercent` 时停掉正在跑的任务，额度用尽后不再触发新的续跑。
- TUI 命令 `/token-task`：查看状态、打开状态面板、开关自动续跑、手动续跑、手动停手。
- Solid JSX 的 TUI 界面：会话面板 `token-task.status` 与首页底部状态角标。
- 机器级文件锁选主，多个 OpenCode 实例只会有一个在查额度。
