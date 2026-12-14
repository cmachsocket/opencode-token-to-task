import { defineConfig } from "vitest/config"

/**
 * 只有一组测试：插件的纯逻辑（配置解析、额度解析、触发判定、任务执行）跑在 Node 环境。
 *
 * 测试文件统一放在 `tests/` 下，与仓库约定一致。
 */
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "node",
          include: ["tests/**/*.test.ts"],
        },
      },
    ],
  },
})
