# 多 Provider 插件架构设计

## 目标

把当前内嵌 MiniMax 额度逻辑的单体插件改造成 provider 无关的运行时：

- 核心只负责通用能力：配置加载、选主锁、调度循环、会话任务控制、状态存储、RPC、TUI。
- 每个 provider 是一份独立脚本模块，拥有自己的配置、额度探测、触发时机（阈值/轮询/窗口）和触发机制（开始/停止/续开任务或自定义动作）。
- 新增 provider 只需新增一个模块并注册（或通过配置加载外部模块），核心无需改动。

## 分层

```
src/
  index.ts                     # OpenCode 服务端入口：装配核心与 provider
  tui.tsx / tui-status.tsx     # 通用 TUI 命令、面板、底栏徽标
  core/
    provider.ts                # Provider 契约、defineProvider
    registry.ts                # 内置 + 外部模块加载
    config.ts                  # 顶层配置 + provider 选项委托校验
    runtime.ts                 # 全局开关、选主锁、通用 tick、生命周期
    tasks.ts                   # 通用 TaskController（会话生命周期/去重/停止）
    status.ts / rpc.ts         # 通用状态结构与 RPC
    storage.ts                 # 按 provider 实例命名空间隔离的状态
    lock.ts / logger.ts / home.ts / format.ts / async.ts
  providers/
    index.ts                   # 内置 provider 注册表
    opencode-go/
      index.ts                 # defineProvider 入口
      options.ts               # zod 选项 schema 与默认值
      api.ts                   # 三档用量 API 拉取解析
      credentials.ts           # 复用 OpenCode 宿主里 OpenCode Go 的密钥
      policy.ts                # 可花额度预测与触发/停止判定
    minimax/
      index.ts                 # defineProvider 入口
      options.ts               # zod 选项 schema 与默认值
      api.ts                   # 额度 API 拉取解析
      policy.ts                # 触发/停止判定
```

`src/core/` 不出现任何 provider 专有字段（如 `apiKey`、`remainingMs`、`windowEnd`）。

## Provider 契约

```ts
export interface TaskSpec {
  directory: string
  prompt: string
  title: string
  agent?: string
  model?: ModelRef
}

export interface ProviderStatusView {
  level: "idle" | "ok" | "info" | "warning" | "error"
  summary: string
  detail?: Record<string, unknown>
  lastError?: string | null
  checkedAt?: number
}

export interface ProviderContext<TOptions> {
  instanceId: string
  options: TOptions
  task: TaskSpec
  logger: Logger
  state: ProviderStateStore // 按 instanceId 隔离的持久 KV
  tasks: TaskController
  now(): number
  signal: AbortSignal
  listHostProviders(): Promise<HostProviderInfo[]> // 宿主已解析的 provider 配置（含密钥）
  setStatus(view: ProviderStatusView): void
}

export interface ProviderInstance {
  /** provider 自己决定这一轮做什么，以及下一次唤醒间隔。 */
  tick(ctx: ProviderContext<TOptions>): Promise<void | { nextDelayMs?: number }>
  /** 手动触发（可选）；缺省由核心按 task 启动会话。 */
  runNow?(ctx: ProviderContext<TOptions>): Promise<RunResult>
  /** 手动停止（可选）；缺省由核心停掉 active 会话。 */
  stop?(ctx: ProviderContext<TOptions>): Promise<RunResult>
  /** 状态视图（可选）。也可在 tick 中 setStatus。 */
  status?(ctx: ProviderContext<TOptions>): ProviderStatusView | Promise<ProviderStatusView>
  dispose?(): Promise<void> | void
}

export interface ProviderDefinition<TOptions> {
  id: string
  title: string
  optionsSchema: ZodType<TOptions>
  create(ctx: ProviderContext<TOptions>): ProviderInstance
}
```

职责下移方式：

- 触发时机：`tick` 内部决定何时拉取额度、按什么阈值触发/停止、何时返回 `nextDelayMs`；核心只按基础 tick 调用到期的 provider，不解释任何 provider 字段。
- 触发机制：provider 决定调用 `ctx.tasks.start` / `ctx.tasks.stop` / 任务结束后续开，或在自己的代码里实现其他动作；核心提供可复用的会话任务能力，不强制流程。
- 展示：provider 通过 `setStatus` 提供 `level`、`summary`、`detail`，核心和 TUI 只做通用渲染。

## 通用 TaskController

```ts
export interface TaskController {
  active(): Promise<ActiveTask | null>
  state(sessionID?: string): Promise<SessionState | null>
  start(
    spec: TaskSpec,
    options?: {
      key?: string
      force?: boolean
      metadata?: Record<string, JsonValue>
      replaceActive?: boolean
    },
  ): Promise<TaskResult>
  stop(reason: string): Promise<StopResult>
  forget(): Promise<void>
}
```

- `key` 为通用去重键（可替代原 `windowEnd`）：核心记录每个实例最后一次 key，并扫描带实例标记的会话元数据。
- `start` 负责创建目录、创建会话、写入带实例标识的 metadata、发送提示词；`replaceActive` 默认 true，新任务接手时停掉旧任务。
- 任务状态查询（`SessionAdapter.get` 的 `running/completed/outcome`）留在核心，provider 用它决定是否续开下一个。
- `stop` 只打断会话并清 active 记录；`forget` 仅清除跟踪不打断。

## 配置

顶层配置：

```json
{
  "enabled": true,
  "logLevel": "info",
  "providers": [
    {
      "type": "minimax",
      "id": "minimax",
      "enabled": true,
      "task": {
        "directory": "/home/cmach_socket/projects/research",
        "prompt": "...",
        "title": "研究任务续跑",
        "agent": "",
        "model": { "providerID": "minimax-cn", "id": "MiniMax-M3.1-Flash" }
      },
      "options": {
        "apiKey": "...",
        "apiBaseUrl": "https://www.minimaxi.com",
        "modelName": "general",
        "intervalSeconds": 60,
        "triggerRemainingHours": 2,
        "stopRemainingMinutes": 5,
        "stopRemainingPercent": 0,
        "requestTimeoutMs": 15000
      }
    }
  ]
}
```

- 同一 provider 类型可配置多个实例（不同 `id`，如不同账号），状态按实例隔离。
- 顶层 `enabled` 是总开关；每个实例有独立 `enabled`，运行时也可单独开关。
- `task` 是核心通用字段，默认 `directory` 取 OpenCode 当前 location 目录，`prompt` 必填，`title` 默认通用标题，`agent/model` 可选。
- `options` 由 provider 的 `optionsSchema` 校验：未知字段警告并忽略，非法值告警并回退默认值。
- **兼容旧版扁平配置**：检测到顶层 `apiKey`/`triggerRemainingHours` 等旧字段时，自动包装为 `minimax` provider（保留当前全部行为），只打印一次迁移提示。

## 扩展方式

1. 内置 provider：在 `src/providers/<name>/index.ts` 用 `defineProvider(...)` 实现，加入 `src/providers/index.ts`。
2. 外部 provider：配置项指定模块路径，核心动态 `import` 其默认导出并校验契约；加载失败只告警并跳过该 provider，不影响插件启动:

```json
{
  "type": "acme",
  "module": "/home/user/acme-provider.ts",
  "id": "acme-main",
  "task": { "directory": "...", "prompt": "..." },
  "options": {}
}
```

模块可从包导出 `./provider` 获取 `defineProvider` 与类型。包导出新增 `./provider`。

## 运行时与调度

- 沿用机器级文件锁选主：只有持有锁的实例运行所有 provider。
- 核心基础 tick 默认 3 秒；每个 provider 独立记录 `nextDueAt` 与重入保护，到期才调用 `tick`，按返回的 `nextDelayMs` 或基础 tick 安排下一轮；出错记录 `lastError` 并退避。
- 全局关闭（运行时开关或配置）时停掉全部 provider 的 active 任务；单实例关闭只停该实例。
- 插件热重载/释放不打断正在跑的任务。

## 状态与 TUI

通用状态结构：

```ts
interface StatusReport {
  enabled: boolean
  monitoring: boolean
  owner: boolean
  providers: ProviderStatus[]
  lastError: string | null
  updatedAt: number | null
}

interface ProviderStatus {
  id: string
  type: string
  title: string
  enabled: boolean
  level: "idle" | "ok" | "info" | "warning" | "error"
  summary: string
  detail: Record<string, JsonValue> | null
  lastError: string | null
  lastCheckAt: number | null
  activeSessionID: string | null
  lastSessionID: string | null
  lastTriggeredAt: number | null
  lastStopAt: number | null
  lastStopReason: string | null
}
```

RPC（`TokenToTask`）：

- `status({})` → `StatusReport`
- `setEnabled({ enabled, provider? })` → `StatusReport`（省略 `provider` 切总开关）
- `runNow({ provider? })` → `RunResult`
- `stop({ provider? })` → `RunResult`

TUI 保持原命令并泛化：

- `/token-task [status]` 展示总开关 + 各 provider 摘要
- `/token-task panel` 通用面板（按 provider 列表渲染状态、任务会话、最近错误）
- `/token-task enable|disable [provider]`
- `/token-task run|stop [provider]`（仅一个 provider 时可省略名称）
- `/token-task help`

## MiniMax Provider 迁移

原有 `minimax.ts`、`trigger.ts`、`stop.ts` 的额度语义和阈值规则全部搬入 `src/providers/minimax/`，在 `tick` 内保留现有顺序：

1. 若 active 任务已结束，且额度仍高于停止阈值：停旧任务/清 active 后强制开下一个（提前结束自动续开）。
2. 到轮询间隔时拉取额度：先执行停止判定（窗口结束/百分比 0/低于停手阈值），再执行触发判定（阈值 + 窗口去重 + 额度已耗尽不触发）。
3. 通过 `ctx.tasks.start/stop` 执行，统一以 `windowEnd` 作为 `key` 去重。

测试同步迁移并新增：registry、provider 配置校验、多实例隔离、外部模块加载、通用 TaskController 去重、TUI 解析。
