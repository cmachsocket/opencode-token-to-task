import { ProviderRegistry } from "../core/registry"
import { minimaxProvider } from "./minimax"
import { openCodeGoProvider } from "./opencode-go"

/** 创建注册好内置 provider 的注册表。 */
export function createRegistry(): ProviderRegistry {
  const registry = new ProviderRegistry()
  registry.register(minimaxProvider)
  registry.register(openCodeGoProvider)
  return registry
}

export { minimaxProvider, openCodeGoProvider }
