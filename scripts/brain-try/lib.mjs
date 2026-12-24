// Helpers brain:try and the stand-in app's check share.

import { spawn } from 'node:child_process'

/** `--name value` from argv, or `fallback` (also when the flag is last, with no value). */
export function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback
}

/**
 * The environment a headless Claude Code session runs with: the signed-in plan, never an API key or
 * another provider, and no CLAUDE.md memory, so the user's own instructions cannot steer it.
 */
function claudeEnv() {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|ANTHROPIC_BASE_URL|CLAUDE_CODE_USE_)/i.test(key)) delete env[key]
  }
  env.CLAUDE_CODE_DISABLE_CLAUDE_MDS = '1'
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1'
  return env
}

/**
 * Spawn the Claude Code executable (`CLAUDE_BIN`, else `claude` on PATH; an npm `claude.cmd` shim
 * needs `CLAUDE_BIN` set to the real executable, because there is no shell). The prompt goes on
 * stdin. On timeout the session is killed, with its whole process tree on Windows.
 * Resolves { code, stdout, stderr, error, timedOut }; it never rejects.
 */
export function runClaude(args, { prompt, cwd, timeoutMs }) {
  return new Promise((done) => {
    const out = []
    const err = []
    let settled = false
    let timedOut = false
    let timer = null
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      done({ stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), timedOut, ...result })
    }
    let child
    try {
      child = spawn(process.env.CLAUDE_BIN || 'claude', args, { cwd, env: claudeEnv(), windowsHide: true })
    } catch (error) {
      return finish({ code: null, error: error.message })
    }
    const stop = () => {
      // Windows kills the tree; elsewhere only the session, whose MCP server then exits when its stdin closes.
      if (process.platform === 'win32') spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true }).on('error', () => child.kill())
      else child.kill('SIGKILL')
    }
    timer = setTimeout(() => { timedOut = true; stop() }, timeoutMs)
    child.on('error', (error) => finish({ code: null, error: error.message }))
    child.stdin.on('error', () => {})
    child.stdout.on('data', (d) => out.push(d))
    child.stderr.on('data', (d) => err.push(d))
    child.on('close', (code) => finish({ code, ...(timedOut ? { error: `timed out after ${Math.round(timeoutMs / 1000)}s` } : {}) }))
    child.stdin.end(prompt)
  })
}
