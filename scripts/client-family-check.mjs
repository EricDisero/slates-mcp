import assert from 'node:assert/strict'
import { mapClientFamily, setAgentSurface, SlatesCloudClient, SlatesDesktopClient } from '@slatesvideo/shared'

for (const [name, family] of [['OpenAI Codex', 'codex'], ['claude-code', 'claude'], ['Cursor', 'cursor'], ['Antigravity', 'antigravity'], ['private@example.com', 'unknown']]) {
  assert.equal(mapClientFamily(name), family)
}
const cloud = new SlatesCloudClient('test')
const desktop = new SlatesDesktopClient({ port: 1234, token: 'test' })
let surface = 'mcp', name = 'Codex CLI private@example.com', calls = 0
setAgentSurface('mcp', () => name)
const previous = globalThis.fetch
try {
  globalThis.fetch = async (_, init) => {
    const headers = new Headers(init.headers)
    assert.equal(headers.get('X-Slates-Client-Family'), surface === 'cli' ? 'unknown' : mapClientFamily(name))
    assert.equal(headers.get('X-Slates-Surface'), surface)
    assert.ok(!JSON.stringify(init.headers).includes('private'))
    calls++
    return Response.json({})
  }
  await cloud.get('/test')
  await desktop.post('/test', {})
  name = 'private'
  await cloud.post('/test', {})
  surface = 'cli'
  setAgentSurface('cli')
  await desktop.get('/test')
  await cloud.get('/test')
  assert.equal(calls, 5)
} finally { globalThis.fetch = previous }
console.log('Client families and both transports passed')
