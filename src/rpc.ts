import { Rpc } from "@opencode/plugin/rpc"
import { z } from "zod"
import { runResultSchema, statusSchema } from "./status"

/**
 * 插件对外的 RPC 契约。
 *
 * TUI 通过 `context.client.rpc(TokenToTask)` 调用服务端注册的同一份定义，
 * 服务端在 `setup` 里用 `ctx.rpc.register` 注册实现。
 */
export const TokenToTask = Rpc.define({
  id: "opencode-token-to-task",
  methods: {
    /** 读取当前状态。 */
    status: {
      input: z.object({}),
      output: statusSchema,
    },
    /** 打开或关闭自动续跑。 */
    setEnabled: {
      input: z.object({ enabled: z.boolean() }),
      output: statusSchema,
    },
    /** 立刻手动续跑一次，不看额度。 */
    runNow: {
      input: z.object({}),
      output: runResultSchema,
    },
    /** 停掉正在跑的续跑任务。 */
    stop: {
      input: z.object({}),
      output: runResultSchema,
    },
  },
  events: {},
})
