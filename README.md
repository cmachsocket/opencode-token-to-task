# opencode-token-to-task

可扩展的额度监控与续跑插件。核心只负责通用能力（选主锁、调度、任务会话控制、状态、RPC、TUI），具体 provider 是一个独立脚本模块，自己决定触发时机（阈值、轮询、窗口）和触发机制（开会话、停任务、续开等）。

内置 provider：

- MiniMax 保留原有行为：5 小时限额还剩 `triggerRemainingHours` 时在指定目录自动续跑任务，任务提前结束会接着开下一个；额度快用完时停掉正在跑的任务，避免和切换模型的插件抢额度。
- OpenCode Go 关注月额度：结合 5 小时限额（月额度的 1/5）和周限额（1/2）预测到月重置前还能花多少，提前发现月额度花不完时自动续跑，三档额度用尽时停手。

功能可以在 TUI 里一条命令开关，也可按 provider 单独开关。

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

## 配置

配置文件默认在 `~/.config/opencode/token-to-task/config.json`，也可以在 `opencode.json` 里用插件选项覆盖：

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "/home/cmach_socket/projects/opencode-token-to-task",
      "options": {
        "enabled": true,
        "providers": [
          {
            "type": "minimax",
            "task": {
              "directory": "/home/cmach_socket/projects/opengoat",
              "prompt": "继续完成本目录下的证明任务"
            },
            "options": { "apiKey": "your-minimax-api-key" }
          }
        ]
      }
    }
  ]
}
```

完整示例见 `config.example.json`。优先级：默认值 < 配置文件 < 插件选项；`providers` 按整层替换，其余字段逐项覆盖。写错的键只会被忽略并记一条警告日志。

顶层字段：

| 键          | 默认值  | 说明                                                    |
| ----------- | ------- | ------------------------------------------------------- |
| `enabled`   | `false` | 总开关初始状态，只在插件存储里还没有记录时生效          |
| `logLevel`  | `info`  | 日志级别：`debug`、`info`、`warn`、`error`              |
| `providers` | `[]`    | provider 实例列表，同类 provider 可配多个不同 `id` 实例 |

每个 provider 实例：

| 键        | 说明                                                                                      |
| --------- | ----------------------------------------------------------------------------------------- |
| `type`    | provider 类型；使用外部模块时的默认类型名                                                 |
| `id`      | 实例 ID，默认等于 `type`，同一插件配置内唯一                                              |
| `enabled` | 该实例是否开启，默认 `true`                                                               |
| `module`  | 可选：外部 provider 模块路径（支持 `~`，相对路径相对于配置文件所在目录）                  |
| `task`    | 通用任务描述：`directory`、`prompt`（必填）、`title`（默认 `自动续跑`）、`agent`、`model` |
| `options` | provider 自己的选项，由 provider 的 schema 校验，非法值回退默认                           |

MiniMax provider 的 `options`：

| 键                      | 默认值                     | 说明                                       |
| ----------------------- | -------------------------- | ------------------------------------------ |
| `apiKey`                | `""`                       | MiniMax 开放平台 API Key                   |
| `apiBaseUrl`            | `https://www.minimaxi.com` | 额度查询基地址                             |
| `modelName`             | `general`                  | 额度条目名，`general` 表示汇总的大模型额度 |
| `intervalSeconds`       | `60`                       | 轮询间隔（秒）                             |
| `triggerRemainingHours` | `2`                        | 额度还剩多少小时时开始续跑                 |
| `stopRemainingMinutes`  | `5`                        | 额度还剩多少分钟时停掉正在跑的任务         |
| `stopRemainingPercent`  | `0`                        | 额度百分比剩多少时停掉正在跑的任务         |
| `requestTimeoutMs`      | `15000`                    | 额度查询超时（毫秒）                       |

旧版扁平配置（顶层直接写 `apiKey`、`directory`、`triggerRemainingHours` 等）会自动迁移为一个 `minimax` provider，原有行为不变。

OpenCode Go provider（`type: "opencode-go"`）的 `options`：

| 键                     | 默认值                             | 说明                                                                       |
| ---------------------- | ---------------------------------- | -------------------------------------------------------------------------- |
| `apiKey`               | `""`                               | 可选的显式 API Key；留空时自动跟随 OpenCode 里 OpenCode Go provider 的密钥 |
| `apiBaseUrl`           | `https://opencode.ai/inference/go` | 用量查询基地址                                                             |
| `intervalSeconds`      | `60`                               | 轮询间隔（秒）                                                             |
| `triggerLeadMinutes`   | `0`                                | 预测可花额度时把起点往后推的分钟数，给任务启动留余量                       |
| `stopRemainingPercent` | `0`                                | 月额度剩余百分比低于该值时停手                                             |
| `requestTimeoutMs`     | `15000`                            | 用量查询超时（毫秒）                                                       |

`apiKey` 留空时，provider 会从 OpenCode 已加载的 provider 配置中查找 `baseURL` 指向 `/zen/go`（或名称为 OpenCode Go）的 provider，并复用其密钥；每次查询都会重新读取，OpenCode 里换密钥后自动生效。

`opencode-go` 会模拟从当前时刻到月额度重置前的 5 小时滚动窗口和周限额，计算最多还能花掉多少月额度；如果小于月额度剩余量，说明不续跑会花不完，就开任务。5 小时、周或月额度用尽时停手；手动停手后，额度状态变化（任一档重置）前不会再次自动触发。

## TUI 命令

```
/token-task [status]              查看状态
/token-task panel                 打开状态面板
/token-task enable [provider]     打开自动续跑（可只开某个 provider）
/token-task disable [provider]    关闭自动续跑（会停掉正在跑的任务）
/token-task run [provider]        立刻手动续跑一次
/token-task stop [provider]       停掉正在跑的续跑任务
/token-task help                  显示帮助
```

只配置了一个 provider 时 `provider` 可省略；多个 provider 时需指定实例 `id`（找不到时按 `type` 匹配）。开关状态存在插件存储里，机器上所有 OpenCode 实例共享。

TUI 界面（`./tui` 导出的 Solid JSX 组件，使用 OpenTUI 渲染，依赖由 OpenCode 运行时提供）：

- 会话侧边面板 `token-task.status`：按 provider 渲染开关、状态摘要、正在跑的任务、上次停手原因和错误。
- 首页底部状态角标：总开关与最需要关注的 provider 摘要。

## 编写自己的 provider

从包导出 `./provider` 获取 `defineProvider` 与类型：

```ts
import { defineProvider } from "@cmach_socket/opencode-token-to-task/provider"

export default defineProvider<{ everyMinutes: number }>({
  id: "example",
  title: "示例 provider",
  optionsSchema, // zod schema，带默认值
  create(ctx) {
    let last = 0
    return {
      tick() {
        // 自己决定何时拉数据、何时触发，调用 ctx.tasks.start/stop 执行
        // 展示信息通过 ctx.setStatus({ level, summary, detail }) 上报
      },
    }
  },
})
```

把模块路径填进配置项的 `module` 字段即可加载；模块默认导出 `defineProvider` 的结果或同形状的普通对象。加载失败只告警并跳过该 provider，不影响插件启动。详细契约见 `docs/architecture.md`。

## 工作方式

- 插件在每个项目里都会被加载，所以用一把机器级文件锁选主：同一时刻只有一个实例运行所有 provider。
- 核心按基础 tick（3 秒）调度到期的 provider，由 provider 自己决定轮询节奏、触发阈值与去重键；核心不包含任何 MiniMax 字段。
- MiniMax provider：额度降到 `triggerRemainingHours` 以内时，在 `task.directory` 里新建会话并发提示词，按额度窗口去重；任务提前结束后额度仍够就再开下一个；额度降到 `stopRemainingMinutes` / `stopRemainingPercent` 以内时中断正在跑的会话。
- OpenCode Go provider：按三档额度预测月额度是否会花不完，有剩余风险时在 `task.directory` 里续跑；任务提前结束后若仍会花不完就接着开下一个；任一档用尽时停手。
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
