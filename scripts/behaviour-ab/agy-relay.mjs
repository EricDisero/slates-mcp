// Stands between Antigravity and one arm's MCP server and copies each tool call and its whole answer to a log, since
// Antigravity's own stream leaves out long answers and shows the prose, not the structured answer the scorer reads.
//   node agy-relay.mjs <log.jsonl> <server.js>
import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const [log, server] = process.argv.slice(2)
const child = spawn(process.execPath, [server], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
const asked = new Map()
const note = (entry) => appendFileSync(log, JSON.stringify(entry) + '\n')
const parsed = (line) => { try { return JSON.parse(line) } catch { return null } }

createInterface({ input: process.stdin }).on('line', (line) => {
  const m = parsed(line)
  if (m?.id != null && (m.method === 'tools/call' || m.method === 'tools/list')) asked.set(m.id, m)
  child.stdin.write(line + '\n')
}).on('close', () => child.stdin.end())
createInterface({ input: child.stdout }).on('line', (line) => {
  const m = parsed(line)
  const ask = m?.method ? undefined : asked.get(m?.id)
  if (ask) {
    asked.delete(m.id)
    if (ask.method === 'tools/list') note({ listed: m.result?.tools?.length ?? 0 })
    else note({ name: ask.params?.name, input: ask.params?.arguments ?? {}, error: !!m.error || !!m.result?.isError, result: m.result ?? m.error })
  }
  process.stdout.write(line + '\n')
})
child.on('exit', (code) => process.exit(code ?? 1))
