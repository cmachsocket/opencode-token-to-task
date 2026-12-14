import { Plugin } from "@opencode/plugin/tui"
import { Show } from "solid-js"
import { parseCommand } from "./command"
import { PLUGIN_NAME } from "./home"
import { TokenToTask } from "./rpc"
import { formatStatus } from "./status-text"
import { PANEL_NAME, StatusBadge, StatusPanel } from "./tui-status"

/** 命令用法。 */
const HELP = [
  "/token-task            查看状态",
  "/token-task panel      打开状态面板",
  "/token-task enable     打开自动续跑",
  "/token-task disable    关闭自动续跑（会停掉正在跑的任务）",
  "/token-task run        立刻手动续跑一次",
  "/token-task stop       停掉正在跑的续跑任务",
].join("\n")

/** 提示条的种类。 */
type Variant = "info" | "success" | "warning" | "error"

export default Plugin.define({
  id: PLUGIN_NAME,
  setup(context) {
    const rpc = context.client.rpc(TokenToTask)
    const toast = (message: string, variant: Variant = "info") => {
      context.ui.toast.show({ title: "额度续跑", message, variant })
    }

    const run = async (input?: string) => {
      const command = parseCommand(input)
      try {
        if (command === "" || command === "status") {
          const status = await rpc.status({})
          toast(formatStatus(status), status.enabled ? "info" : "warning")
          return
        }
        if (command === "panel") {
          if (!context.ui.panel.open(PANEL_NAME)) {
            toast("当前没有选中的会话，打不开状态面板", "warning")
          }
          return
        }
        if (command === "enable" || command === "on") {
          const status = await rpc.setEnabled({ enabled: true })
          toast(formatStatus(status), "success")
          return
        }
        if (command === "disable" || command === "off") {
          const status = await rpc.setEnabled({ enabled: false })
          toast(formatStatus(status), "success")
          return
        }
        if (command === "run") {
          const result = await rpc.runNow({})
          toast(result.message, result.ok ? "success" : "error")
          return
        }
        if (command === "stop") {
          const result = await rpc.stop({})
          toast(result.message, result.ok ? "success" : "warning")
          return
        }
        if (command === "help") {
          toast(HELP, "info")
          return
        }
        toast(`未知子命令：${command}\n${HELP}`, "warning")
      } catch (error) {
        toast(`命令失败：${error instanceof Error ? error.message : String(error)}`, "error")
      }
    }

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "token-task",
          title: "MiniMax 额度续跑",
          description: "查看额度续跑状态，开关自动续跑，手动续跑或停手",
          group: "Token Task",
          palette: true,
          slash: { name: "token-task", aliases: ["token2task"], arguments: true },
          run,
        },
      ],
    }))

    const disposePanel = context.ui.slot({
      append: "session.panel",
      render: (panel) => (
        <Show when={panel.name === PANEL_NAME}>
          <StatusPanel source={rpc} theme={context.theme} onClose={panel.close} />
        </Show>
      ),
    })

    const disposeBadge = context.ui.slot({
      append: "home.footer.status",
      render: () => <StatusBadge source={rpc} theme={context.theme} />,
    })

    return () => {
      disposePanel()
      disposeBadge()
    }
  },
})
