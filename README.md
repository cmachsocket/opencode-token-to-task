# opencode-token-to-task

监控 MiniMax 的 5 小时限额。额度快用完时自动在指定目录里开一个会话，把没做完的事续跑下去；额度用完（或快到停手阈值）时把正在跑的任务停掉，避免和切换模型的插件抢同一份额度。

功能可以在 TUI 里一条命令开关。

## 安装

已发布到 npm：`@cmach_socket/opencode-token-to-task`。在 `opencode.json` 里加载：

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["@cmach_socket/opencode-token-to-task"]
}
```

也可以直接用本地目录：

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/home/cmach_socket/projects/opencode-token-to-task"]
}
```

插件需要 MiniMax 开放平台的 API Key 才能查额度，配置见下面。

## 配置

配置文件默认在 `~/.config/opencode/token-to-task/config.json`，也可以在 `opencode.json` 里用插件选项覆盖：

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "/home/cmach_socket/projects/opencode-token-to-task",
      "options": {
        "apiKey": "your-minimax-api-key",
        "directory": "/home/cmach_socket/projects/opengoat"
      }
    }
  ]
}
```

优先级：默认值 < 配置文件 < 插件选项。写错的键只会被忽略并记一条警告日志。

| 键                      | 默认值                     | 说明                                             |
| ----------------------- | -------------------------- | ------------------------------------------------ |
| `enabled`               | `false`                    | 初始开关状态，只在插件存储里还没有记录时生效     |
| `apiKey`                | `""`                       | MiniMax 开放平台 API Key                         |
| `apiBaseUrl`            | `https://www.minimaxi.com` | 额度查询基地址                                   |
| `modelName`             | `general`                  | 额度条目名，`general` 表示汇总的大模型额度       |
| `intervalSeconds`       | `60`                       | 轮询间隔（秒）                                   |
| `triggerRemainingHours` | `2`                        | 额度还剩多少小时时开始续跑                       |
| `stopRemainingMinutes`  | `5`                        | 额度还剩多少分钟时停掉正在跑的任务               |
| `stopRemainingPercent`  | `0`                        | 额度百分比剩多少时停掉正在跑的任务               |
| `directory`             | `""`                       | 续跑任务的工作目录，空表示用当前 opencode 的目录 |
| `prompt`                | 见 `src/config.ts`         | 续跑时发给模型的提示词                           |
| `agent`                 | `""`                       | 续跑任务使用的 agent，空表示用默认的             |
| `model`                 | 不填                       | 续跑任务使用的模型，不填表示用默认的             |
| `title`                 | `证明任务续跑`             | 续跑任务的会话标题                               |
| `requestTimeoutMs`      | `15000`                    | 额度查询超时（毫秒）                             |
| `logLevel`              | `info`                     | 日志级别：`debug`、`info`、`warn`、`error`       |

## TUI 命令

```
/token-task            查看状态
/token-task panel      打开状态面板
/token-task enable     打开自动续跑
/token-task disable    关闭自动续跑（会停掉正在跑的任务）
/token-task run        立刻手动续跑一次
/token-task stop       停掉正在跑的续跑任务
```

开关状态存在插件存储里，机器上所有 OpenCode 实例共享。

## TUI 界面

插件也是 TUI 插件（`./tui` 导出的 Solid JSX 组件，使用 OpenTUI 渲染，依赖由 OpenCode 运行时提供）：

- 会话侧边面板 `token-task.status`：显示开关、监控状态、额度剩余、正在跑的任务、上次停手原因和阈值，随 `/token-task panel` 打开。
- 首页底部状态角标：`额度续跑 开 · 剩2h30m 60%`，一眼看到开关与额度。

## 工作方式

- 插件在每个项目里都会被加载，所以用一把机器级文件锁选主：同一时刻只有一个实例查额度、只触发一次任务。
- 额度降到 `triggerRemainingHours` 以内时，在 `directory` 里新建一个会话并发一次提示词，会话元数据里记下所属的额度窗口。
- 同一个额度窗口只续跑一次；换窗口后会再触发。
- 正在跑的续跑任务结束后，会趁着额度还够、开关还开着再开下一个任务；额度到了停手阈值就不再新开。
- 额度降到 `stopRemainingMinutes` / `stopRemainingPercent` 以内时，中断正在跑的会话；额度百分比为 0 表示额度用尽。
- 关掉开关同样会中断正在跑的会话。插件热重载不会打断任务。

## 日志

日志写在 `$XDG_STATE_HOME/opencode-token-to-task/logs`（默认 `~/.local/state/opencode-token-to-task/logs`），按天滚动，保留 5 份。

## 开发

```sh
bun install
bun run typecheck
bun run lint
bun run test
bun run format
```
