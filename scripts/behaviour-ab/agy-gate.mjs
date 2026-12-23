// The pre-tool hook of one Antigravity session (agy.mjs writes its hooks.json and gate.json). It allows the arm's
// Slates tools and Antigravity's reads of its own session folder (its MCP tool files and long results), and refuses
// everything else with a reason, so the session goes on as a Claude Code one does under `dontAsk`.
//   node agy-gate.mjs <gate.json>     the tool call on stdin, the decision on stdout
import { readFileSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const READS = new Set(['view_file', 'read_file'])
const ALWAYS = new Set(['finish', 'wait', 'wait_5_seconds'])

export function decide({ name, args = {} }, { server, allowed, folder }) {
  if (ALWAYS.has(name)) return { decision: 'allow' }
  if (name === 'call_mcp_tool') {
    if (args.ServerName === server && allowed.includes(args.ToolName)) return { decision: 'allow' }
    return { decision: 'deny', reason: `Permission to use ${args.ToolName} was denied in this session.` }
  }
  if (READS.has(name)) {
    const path = args.Path ?? args.AbsolutePath
    if (typeof path === 'string' && resolve(path).toLowerCase().startsWith((resolve(folder) + sep).toLowerCase())) return { decision: 'allow' }
  }
  return { decision: 'deny', reason: `${name} is not available in this session. Only the Slates tools are.` }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { toolCall } = JSON.parse(readFileSync(0, 'utf8'))
  process.stdout.write(JSON.stringify(decide(toolCall, JSON.parse(readFileSync(process.argv[2], 'utf8')))))
}
