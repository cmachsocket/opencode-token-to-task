import type { HostProviderInfo } from "../../core/types"

/** 从 OpenCode 宿主配置里解析出的 OpenCode Go 凭据。 */
export interface OpenCodeGoCredential {
  apiKey: string
  providerID: string
}

function stringSetting(settings: Record<string, unknown> | undefined, key: string): string {
  const value = settings?.[key]
  return typeof value === "string" ? value.trim() : ""
}

function isOpenCodeGoProvider(provider: HostProviderInfo): boolean {
  const baseURL = stringSetting(provider.settings, "baseURL")
  if (baseURL) {
    try {
      const url = new URL(baseURL)
      if (url.hostname === "opencode.ai" || url.hostname.endsWith(".opencode.ai")) {
        if (/\/zen\/go(?:\/|$)/i.test(url.pathname)) return true
      }
    } catch {
      // 不是合法 URL 时继续按名称或 ID 判断。
    }
  }
  const name = provider.name.trim().toLowerCase()
  if (name === "opencode go" || name.includes("opencode go")) return true
  return provider.id === "opencode-go"
}

/** 从 OpenCode 的 provider 列表里找到 OpenCode Go 的 API Key。 */
export function findOpenCodeGoCredential(
  providers: readonly HostProviderInfo[],
): OpenCodeGoCredential | null {
  const candidates = providers
    .filter(isOpenCodeGoProvider)
    .sort(
      (left, right) =>
        Number(left.activation === "disabled") - Number(right.activation === "disabled"),
    )
  for (const provider of candidates) {
    const apiKey = stringSetting(provider.settings, "apiKey")
    if (apiKey) return { apiKey, providerID: provider.id }
  }
  return null
}
