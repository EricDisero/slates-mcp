export function mapClientFamily(name?: string) {
  const normalized = name?.toLowerCase() ?? ''
  for (const family of ['codex', 'claude', 'cursor', 'antigravity'] as const) {
    if (new RegExp('(^|[^a-z0-9])' + family + '($|[^a-z0-9])').test(normalized)) return family
  }
  return 'unknown'
}

// One connection per stdio process. Read the handshake lazily, after initialization.
let headers: () => Record<string, string> = () => ({})
export function setAgentSurface(surface: 'mcp' | 'cli', clientName?: () => string | undefined) {
  headers = () => ({ 'X-Slates-Surface': surface, 'X-Slates-Client-Family': mapClientFamily(clientName?.()) })
}
export const agentHeaders = () => headers()
