import { Rpc } from "@opencode/plugin/rpc"
import { z } from "zod"
import { runResultSchema, statusSchema } from "./status"

/**
 * 插件对外的 RPC 契约。
 *
 * TUI 通过 `context.client.rpc(TokenToTask)` 调用服务端注册的同一份定义。
 */
export const TokenToTask = Rpc.define({
  id: "opencode-token-to-task",
  methods: {
    /** 读取当前状态。 */
    status: {
      input: z.object({}),
      output: statusSchema,
    },
    /** 打开或关闭自动续跑；可只针对某个 provider。 */
    setEnabled: {
      input: z.object({ enabled: z.boolean(), provider: z.string().min(1).optional() }),
      output: statusSchema,
    },
    /** 立刻手动触发一次；可指定 provider。 */
    runNow: {
      input: z.object({ provider: z.string().min(1).optional() }),
      output: runResultSchema,
    },
    /** 停掉正在跑的任务；可指定 provider。 */
    stop: {
      input: z.object({ provider: z.string().min(1).optional() }),
      output: runResultSchema,
    },
  },
  events: {},
})
