import { ProviderRegistry } from "../core/registry"
import { minimaxProvider } from "./minimax"

/** 创建注册好内置 provider 的注册表。 */
export function createRegistry(): ProviderRegistry {
  const registry = new ProviderRegistry()
  registry.register(minimaxProvider)
  return registry
}

export { minimaxProvider }
