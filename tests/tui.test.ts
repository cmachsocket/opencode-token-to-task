import { describe, expect, it } from "vitest"
import { parseCommand } from "../src/command"

describe("parseCommand", () => {
  it("没有参数时返回空字符串", () => {
    expect(parseCommand(undefined)).toBe("")
    expect(parseCommand("")).toBe("")
    expect(parseCommand("   ")).toBe("")
  })

  it("取出子命令", () => {
    expect(parseCommand("enable")).toBe("enable")
    expect(parseCommand("  Disable  ")).toBe("disable")
  })

  it("命令名带不带都认", () => {
    expect(parseCommand("token-task")).toBe("")
    expect(parseCommand("/token-task run")).toBe("run")
    expect(parseCommand("token-task stop")).toBe("stop")
  })

  it("只取第一个词", () => {
    expect(parseCommand("run 别的参数")).toBe("run")
  })
})

import { parseArgs } from "../src/command"

describe("parseArgs", () => {
  it("解析子命令与 provider 参数", () => {
    expect(parseArgs("/token-task enable minimax")).toEqual(["enable", "minimax"])
    expect(parseArgs("token2task run account-a")).toEqual(["run", "account-a"])
    expect(parseArgs("/token2task")).toEqual([])
  })
})
