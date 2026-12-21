import { isAbsolute, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { expandTilde } from "../home"
import type { Logger } from "../logger"
import { adaptProvider, isPlainObject, type ErasedProvider } from "./provider"
import type { ProviderDefinition } from "./provider"

/**
 * provider 注册表：内置 provider 与外部模块加载都汇到这里。
 */
export class ProviderRegistry {
  private readonly providers = new Map<string, ErasedProvider>()

  /** 注册一个内置 provider 定义。 */
  register<TOptions>(definition: ProviderDefinition<TOptions>): void {
    this.providers.set(definition.id, adaptProvider(definition))
  }

  /** 按类型 ID 取 provider。 */
  get(type: string): ErasedProvider | undefined {
    return this.providers.get(type)
  }

  /** 列出全部已注册 provider 类型。 */
  list(): ErasedProvider[] {
    return [...this.providers.values()]
  }

  /**
   * 加载外部 provider 模块。
   *
   * 模块默认导出 `defineProvider` 的结果（或同形状的普通对象）。
   * `specifier` 支持 `~` 和相对于 `baseDir` 的路径。
   */
  async loadModule(specifier: string, baseDir: string, logger: Logger): Promise<ErasedProvider> {
    const expanded = expandTilde(specifier)
    const target = isAbsolute(expanded) ? expanded : resolve(baseDir, expanded)
    let loaded: unknown
    try {
      loaded = await import(pathToFileURL(target).href)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`无法加载 provider 模块 ${specifier}：${message}`)
    }
    const candidate = readDefaultExport(loaded)
    if (!isPlainObject(candidate)) {
      throw new Error(`provider 模块 ${specifier} 没有导出对象`)
    }
    if (typeof candidate.id !== "string" || !candidate.id.trim()) {
      throw new Error(`provider 模块 ${specifier} 缺少 id`)
    }
    if (typeof candidate.title !== "string" || !candidate.title.trim()) {
      throw new Error(`provider 模块 ${specifier} 缺少 title`)
    }
    const schema = candidate.optionsSchema as { safeParse?: unknown } | undefined
    if (!schema || typeof schema !== "object" || typeof schema.safeParse !== "function") {
      throw new Error(`provider 模块 ${specifier} 缺少 optionsSchema`)
    }
    if (typeof candidate.create !== "function") {
      throw new Error(`provider 模块 ${specifier} 缺少 create`)
    }
    const definition = candidate as unknown as ProviderDefinition<unknown>
    logger.debug(`已加载外部 provider 模块：${specifier}`)
    return adaptProvider(definition)
  }
}

/** 取模块的默认导出；兼容直接导出对象的情况。 */
function readDefaultExport(loaded: unknown): unknown {
  if (loaded && typeof loaded === "object" && "default" in loaded) {
    return (loaded as { default: unknown }).default
  }
  return loaded
}
