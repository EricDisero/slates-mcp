import assert from 'node:assert/strict'
import { toolNote } from '../packages/mcp/dist/tool-note.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ToolListChangedNotificationSchema, ElicitRequestSchema, LoggingMessageNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ALL_OPERATIONS, ROUTER_NOTICE, toolDefinitions } from '../packages/shared/dist/index.js'
import { mcpFixture } from './ad-variant-export-check.mjs'
import { useBrainSource } from '../packages/shared/dist/skills/served.js'
import { brainOrSkip } from './brain-source.mjs'

{
  const emoji = '👩🏽‍🎬'
  const head = 'a'.repeat(1049)
  assert.equal(toolNote(`${head}${emoji}${'b'.repeat(600)}`, {}), `${head}\n…`)
  const prompt = `${'a'.repeat(37)}${emoji}${'b'.repeat(600)}`
  assert.equal(toolNote(`Prompt: ${prompt} is ready.`, { prompt }), `Prompt: ${'a'.repeat(37)}… is ready.`)
}

// The guides are the brain's (slates-api brain/), held as a member's server holds them, here and in any server this spawns.
const brain = brainOrSkip('compact-mcp')
process.env.SLATES_DEV = '1'
process.env.SLATES_BRAIN_DIR = brain
useBrainSource(brain)

const serverPath = fileURLToPath(new URL('../packages/mcp/dist/server.js', import.meta.url))

const startup = toolDefinitions(ALL_OPERATIONS, { surface: 'desktop' })
const startupBytes = startup.reduce((sum, tool) => sum + Buffer.byteLength(tool.name + tool.description + JSON.stringify(tool.inputSchema)), 0)
assert.ok(startupBytes <= 11_000, `the desktop startup tool schemas use ${startupBytes} of 11,000 bytes`)
assert.ok(!startup.some(tool => ['slates_image_studio', 'slates_generate_antigravity_image'].includes(tool.name)))

// Every launch has the full list, including legacy flags retained for compatibility.
// Tool discovery returns schemas; it never changes capability availability.
for (const flags of [[], ['--tools=compact'], ['--tools=flat']]) {
  const isolated = await mcpFixture()
  const transport = new StdioClientTransport({ command: process.execPath, args: [...isolated.args, ...flags], env: isolated.env, stderr: 'pipe' })
  const client = new Client({ name: 'fixed-surface-check', version: '1.0.0' })
  let changed = 0
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => { changed++ })
  try {
    await client.connect(transport)
    const initial = (await client.listTools()).tools
    assert.equal(initial.length, ALL_OPERATIONS.length, 'every launch lists every operation')
    for (const name of ['slates_generate_image', 'slates_generate_video', 'slates_create_shot', 'slates_generate_from_shots', 'slates_image_studio', 'slates_generate_antigravity_image']) {
      assert.ok(initial.some(tool => tool.name === name), `${name} is listed at startup`)
    }
    const search = await client.callTool({ name: 'slates_load_tools', arguments: { query: 'animate these photos' } })
    assert.ok(search.structuredContent.matches.slice(0, 3).some(match => match.name === 'slates_generate_video'))
    const group = await client.callTool({ name: 'slates_load_tools', arguments: { group: 'timeline' } })
    assert.ok(group.structuredContent.matches.length > 20)
    assert.ok(group.structuredContent.matches.every(tool => tool.name && tool.description && !tool.inputSchema))
    assert.equal(group.structuredContent.tools, undefined)
    const groupBytes = Buffer.byteLength(JSON.stringify(group.structuredContent))
    assert.ok(groupBytes <= 8_000, `the timeline catalog uses ${groupBytes} bytes, over 8,000`)
    const first = await client.callTool({ name: 'slates_load_tools', arguments: { names: ['slates_generate_image'] } })
    assert.ok(first.structuredContent.tools[0].inputSchema)
    const second = await client.callTool({ name: 'slates_load_tools', arguments: { names: ['slates_generate_video'] } })
    assert.deepEqual(second.structuredContent.loadedNames, ['slates_generate_image', 'slates_generate_video'])
    assert.deepEqual((await client.listTools()).tools, initial, 'queries, exact loads and group loads never change the list')
    assert.equal(changed, 0, 'no tools/list_changed notification is sent')
    const image = initial.find(tool => tool.name === 'slates_generate_image')
    assert.deepEqual(image, toolDefinitions(ALL_OPERATIONS, { surface: 'mcp' }).find(tool => tool.name === image.name))
    assert.equal(image.annotations.readOnlyHint, false)
    assert.equal(initial.find(tool => tool.name === 'slates_delete_project').annotations.destructiveHint, true)
    const invalid = await client.callTool({ name: 'slates_load_tools', arguments: { names: ['slates_missing'] } })
    assert.match(invalid.content[0].text, /No tool is named slates_missing/)
    assert.deepEqual((await client.listTools()).tools, initial, 'an invalid load preserves the list')
    // A fresh connection refuses generation but delivers the guide. No separate lookup is needed.
    const generation = { name: 'slates_generate_image', arguments: { prompt: 'photorealistic cinematic room', model: 'gpt-image-2-6-sunburst' } }
    const gated = await client.callTool(generation)
    assert.equal(gated.isError, true)
    assert.match(gated.content[0].text, /Read the guide below.*Nothing was generated or charged/)
    // Missing required settings returns before any transport or generation, once the model's guide is read.
    const call = await client.callTool(generation)
    assert.equal(call.structuredContent.requires_clarification, true)
    assert.equal(call.structuredContent.prompt_warning, undefined)
    for (const args of [{ topic: 'sunburst' }, { topic: 'cinematic', query: 'near-silhouette' }, { topic: 'cinematic', depth: 'full' }]) {
      const result = await client.callTool({ name: 'slates_get_prompting_guide', arguments: args })
      assert.equal(result.isError, undefined)
      assert.equal(result.structuredContent.guide, result.content[0].text)
      assert.ok(result.structuredContent.guide.length > 100)
    }
    console.log(`fixed-mcp ${flags.join(' ') || 'default'}: ${initial.length} tools / ${Buffer.byteLength(JSON.stringify(initial))} bytes; timeline catalog ${groupBytes} bytes; discovery, permission hints, errors and guides passed`)
  } finally { await client.close(); await transport.close(); await isolated.close() }
}

// Mock only the billable operation to exercise the real MCP approval protocol.
// Network is disabled in the server process; no provider or account can be touched.
const fixtureDir = mkdtempSync(join(tmpdir(), 'slates-elicit-'))
const fixture = join(fixtureDir, 'fixture.mjs')
writeFileSync(fixture, `import { ALL_OPERATIONS } from ${JSON.stringify(new URL('../packages/shared/dist/index.js', import.meta.url).href)};
import { SlatesAccount } from ${JSON.stringify(new URL('../packages/shared/dist/clients/account.js', import.meta.url).href)};
// An app from before accounts were named. Which account a yes was for is quote-ops-check's subject.
SlatesAccount.prototype.signedIn = async () => undefined;
globalThis.fetch = async () => { throw Error('Network forbidden in MCP approval test') };
ALL_OPERATIONS.find(o => o.id === 'slates_generate_image').run = async input => input.confirm && input.approvedCredits === 10
  ? {text: 'Completed fixture generation', data: {status: 'completed', assetId: 'fixture-only', ...(input.prompt === 'warn' ? {prompt_warning: 'fixture warning'} : {})}}
  : input.prompt === 'clarify'
    ? {text: 'Clarify fixture prompt', data: {requires_clarification: true, confirm_sends_as_written: true, approvedCredits: 10, message: 'Pass confirm=true to send it as written.'}}
    : {text: 'Approve fixture spend', data: {requires_confirm: true, approvedCredits: 10}};
// A finish op requires confirm, so it has no call that only quotes: whatever reaches run spends.
ALL_OPERATIONS.find(o => o.id === 'slates_finish_drafts').run = async input => input.timelineId
  ? {text: 'Completed fixture cut', data: {status: 'running'}}
  : {text: 'Completed fixture finish', data: {status: 'completed', cost_credits: 500}};
ALL_OPERATIONS.find(o => o.id === 'slates_delete_project').run = async input => input.confirm
  ? {text: 'Completed fixture delete', data: {deleted: true}}
  : {text: 'Approve fixture delete', data: {requires_confirm: true, message: 'Approve fixture delete'}};
// The batch refuses a confirm that does not carry the fingerprint of the quote the user approved.
ALL_OPERATIONS.find(o => o.id === 'slates_generate_from_shots').run = async input => input.confirm && input.fingerprint === 'quote-1'
  ? {text: 'Completed fixture batch', data: {results: [], total: 0}}
  : {text: 'Approve fixture batch', data: {requires_confirm: true, fingerprint: 'quote-1', total_credits: 30}};`)
const isolatedApproval = await mcpFixture()
// Claude Code reads only the note and the data: a file's path of 80 letters or more was cut out of the sentence naming it.
{
  const { toolNote } = await import('../packages/mcp/dist/tool-note.js')
  const outputPath = `C:\\Users\\someone\\Videos\\${'a long folder name '.repeat(4)}\\spring-launch-final.mp4`, card = 'Write the shot as one plain sentence. '.repeat(4).trim()
  for (const [said, data] of [
    [`The export has started, exportId 1. It writes ${outputPath}, and a long cut takes minutes.`, { exportId: '1', outputPath }],
    [`Exported 72.25s MP4 (318.5 MB) to ${outputPath}.`, { outputPath, durationSec: 72.25 }],
    [`The export failed: The video is finished but could not be put in its place. It is at ${outputPath}`, { error: `The video is finished but could not be put in its place. It is at ${outputPath}` }],
    [`Wrote 2 stills:\n1. ${outputPath}\n2. ${outputPath}.png`, { files: [{ path: outputPath }, { path: `${outputPath}.png` }] }],
  ]) assert.equal(toolNote(`${said}\n${JSON.stringify(data)}`, data), said, 'an answer names its file whole')
  assert.equal(toolNote(`Two shots are one size.\n${card}`, { card }), 'Two shots are one size.', 'a card on its own line is not sent twice')
  assert.equal(toolNote(`Read this: ${card}\n\n${card}`, { card: `${card}\n\n${card}` }), 'Read this:', 'nor is a guide of several lines')
  // A long prompt on the composer's own line left no room for the lines after it.
  const prompt = 'a lighthouse at dusk, waves over the rocks '.repeat(40).trim(), after = 'Button: Generate\nSeedance is not in this app, so another model is staged.'
  assert.equal(toolNote(`Model: Kling\nWords (1600/2500): "${prompt}"\n${after}`, { report: { prompt } }), `Model: Kling\nWords (1600/2500): "${prompt.slice(0, 40).trimEnd()}…"\n${after}`, 'a long prompt is named by its first words')
  assert.equal(toolNote(`It is at ${outputPath}.\n${outputPath}`, { outputPath }), `It is at ${outputPath}.`, 'a path alone on a line goes even when a sentence names it first')
  const tools = Array.from({ length: 12 }, (_, i) => ({ name: `tool_${i}`, description: `${i} makes one picture from the words you give it, and the sheet of the person in it.`.repeat(2) }))
  assert.ok(toolNote(tools.map((t) => `${t.name}: ${t.description}`).join('\n'), { tools }).length < 800, 'a list of tools does not repeat what each does')
  const files = Array.from({ length: 30 }, (_, i) => `${outputPath}.${i}.png`), long = toolNote(`Wrote 30:\n${files.map((f) => `- ${f}`).join('\n')}\nNext: look at them.`, { files })
  assert.ok(long.length <= 1500 && long.endsWith('Next: look at them.') && long.includes(files[0]), 'a long list loses its middle, not its end')
}
const approvalTransport = new StdioClientTransport({command: process.execPath, args: ['--import', isolatedApproval.args[1], '--import', pathToFileURL(fixture).href, serverPath], env: isolatedApproval.env, stderr: 'pipe'})
const approvalClient = new Client({name: 'approval-shape-check', version: '1.0.0'}, {capabilities: {elicitation: {}}})
let approvalRequests = 0
approvalClient.setRequestHandler(ElicitRequestSchema, async () => { approvalRequests++; return {action: 'accept', content: {confirm: true}} })
try {
  await approvalClient.connect(approvalTransport)
  const result = await approvalClient.callTool({name: 'slates_generate_image', arguments: {projectId: '8652884a-16ac-4531-b1f0-3d5ec5ea2b52', prompt: 'fixture'}})
  assert.equal(approvalRequests, 1)
  // A billable op's result never carries the router, first result of the connection or not: it reports a spend,
  // and the router read there comes after the money is gone.
  assert.equal(result.content[0].text, 'Completed fixture generation')
  assert.equal(result.content.length, 1, 'the router does not ride a billable result')
  assert.deepEqual(result.structuredContent, {tool_note: 'Completed fixture generation', status: 'completed', assetId: 'fixture-only'}, 'a line only the text has rides the structured content')
  // Pure app-manual lookups skip ROUTER_NOTICE, keeping it pending for the first real production/workspace op.
  const manualLookup = await approvalClient.callTool({name: 'slates_get_prompting_guide', arguments: {topic: 'app-manual', query: 'export mp4'}})
  assert.equal(manualLookup.content.length, 1, 'pure app-manual lookup does not prepend ROUTER_NOTICE')
  assert.equal(manualLookup.structuredContent.brain_router, undefined)
  // The first result of an op that spends nothing carries it, once: a guide for a topic other than the router
  // counts, as its own text block (the op's text stays as it was) and in the structured content.
  const playbook = await approvalClient.callTool({name: 'slates_get_prompting_guide', arguments: {topic: 'slates-cuts'}})
  assert.notEqual(playbook.content[0].text, ROUTER_NOTICE)
  assert.equal(playbook.structuredContent.guide, playbook.content[0].text, "the guide's own text is unchanged")
  assert.equal(playbook.structuredContent.tool_note, undefined, 'a guide is not sent twice')
  assert.equal(playbook.content[1]?.text, ROUTER_NOTICE, 'the router rides the first non-billable result')
  assert.equal(playbook.structuredContent.brain_router, ROUTER_NOTICE)
  const batch = await approvalClient.callTool({name: 'slates_generate_from_shots', arguments: {shotIds: ['SHOT-A1']}})
  assert.equal(approvalRequests, 2)
  assert.equal(batch.content[0].text, 'Completed fixture batch', 'an approved batch fires with the fingerprint of the quote shown')
  assert.equal(batch.content.length, 1)
  assert.deepEqual(batch.structuredContent, {tool_note: 'Completed fixture batch', results: [], total: 0})
  const again = await approvalClient.callTool({name: 'slates_load_tools', arguments: {query: 'animate these photos'}})
  assert.equal(again.content.length, 1, 'the router is not sent twice')
  assert.equal(again.structuredContent.brain_router, undefined)
  console.log('MCP approval: text and structured content both describe the final operation result; an approved batch carries the fingerprint of its quote; the router skips billable results and rides the first non-billable one, once')
} finally { await approvalClient.close(); await approvalTransport.close(); await isolatedApproval.close() }

// A model's confirm: true is not the user's yes. On a host that can ask, only a person's yes spends. What a
// person did not decide is no yes either: silence and a host error spend nothing. The exceptions are hosts
// where nobody can be asked, and there the spend is the model's word, never an approval.
// The real SDK timer, cut from ten minutes to keep this check short: no flag in the server, only the time.
const shortTimeout = join(fixtureDir, 'short-timeout.mjs')
writeFileSync(shortTimeout, `import { Server } from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/server/index.js'))};
const elicitInput = Server.prototype.elicitInput;
Server.prototype.elicitInput = function (params, options) { return elicitInput.call(this, params, {...options, timeout: 300}) };`)
async function approvalSession(capabilities, run, preloads = [], name = 'claimed-confirm-check') {
  const isolated = await mcpFixture()
  const imports = [fixture, ...preloads].flatMap(file => ['--import', pathToFileURL(file).href])
  const transport = new StdioClientTransport({command: process.execPath, args: ['--import', isolated.args[1], ...imports, serverPath], env: isolated.env, stderr: 'pipe'})
  const client = new Client({name, version: '1.0.0'}, {capabilities})
  try {
    await client.connect(transport)
    await run(client)
  } finally { await client.close(); await transport.close(); await isolated.close() }
}
// The fixture quotes 10 credits. `true` is a yes that names them, `'bare'` one that names no price.
const generate = (client, prompt, confirm) => client.callTool({name: 'slates_generate_image', arguments: {projectId: '8652884a-16ac-4531-b1f0-3d5ec5ea2b52', prompt, ...(confirm ? {confirm: true} : {}), ...(confirm === true ? {approvedCredits: 10} : {})}})
const textOf = async (call) => (await call).content[0].text
const SPENT = 'Completed fixture generation'
const QUOTED = 'Approve fixture spend'
const REFUSED = /declined or did not answer, so nothing ran/
/** A person: an answer that takes longer than a host's own policy does. */
const afterReading = (reply) => new Promise(done => setTimeout(() => done(reply), 700))
try {
  await approvalSession({elicitation: {}}, async (client) => {
    let asked = 0
    let answer = () => afterReading({action: 'decline'})
    client.setRequestHandler(ElicitRequestSchema, async () => { asked++; return answer() })

    assert.match(await textOf(generate(client, 'fixture', true)), REFUSED, "a person's no stops a claimed confirm")
    assert.equal(asked, 1, 'a claimed confirm still asks the user')

    answer = () => afterReading({action: 'cancel'})
    assert.match(await textOf(generate(client, 'fixture', true)), REFUSED, "and so does a person's cancel")

    answer = () => ({action: 'accept', content: {confirm: false}})
    assert.match(await textOf(generate(client, 'fixture', true)), REFUSED, 'an unticked yes is a no')

    answer = () => ({action: 'accept', content: {confirm: true}})
    assert.equal(await textOf(generate(client, 'fixture', true)), SPENT, 'and a yes runs it')
    assert.equal(asked, 4)

    assert.equal(await textOf(generate(client, 'clarify')), 'Clarify fixture prompt', 'a clarification goes to the model')
    assert.equal(asked, 4, 'without asking the user')
    assert.equal(await textOf(generate(client, 'clarify', true)), SPENT, 'until the model claims confirm, when the user decides')
    assert.equal(asked, 5)

    assert.equal(await textOf(generate(client, 'fixture', 'bare')), SPENT, 'a confirm that names no price is asked about too')
    assert.equal(asked, 6)
    // An op whose confirm is required cannot quote itself, so the user is asked before it runs at all.
    const finish = () => textOf(client.callTool({name: 'slates_finish_draft', arguments: {projectId: '8652884a-16ac-4531-b1f0-3d5ec5ea2b52', assetId: 'VID-A1', resolution: '1080p', confirm: true, maxCredits: 500}}))
    answer = () => afterReading({action: 'decline'})
    assert.match(await finish(), REFUSED, "a person's no stops an op that requires confirm")
    assert.equal(asked, 7, 'the user is asked before a required-confirm op runs')
    answer = () => ({action: 'accept', content: {confirm: true}})
    assert.equal(await finish(), 'Completed fixture finish', 'and a yes runs it')

    // A prompt warning reaches the host as a log message, not only inside the result the model reads.
    const logged = []
    client.setNotificationHandler(LoggingMessageNotificationSchema, (note) => { logged.push(note.params.data) })
    assert.equal(await textOf(generate(client, 'warn', true)), SPENT)
    assert.deepEqual(logged, ['fixture warning'], 'the server sends its warning to the host')
  })
  // D1: a prompt nobody answers. The model's confirm spends nothing, then or on the next call, and the next
  // call still asks: one unattended prompt must not switch the gate off for the connection.
  await approvalSession({elicitation: {}}, async (client) => {
    let asked = 0
    client.setRequestHandler(ElicitRequestSchema, () => { asked++; return new Promise(() => {}) })
    for (const attempt of [1, 2]) {
      const said = await textOf(generate(client, 'fixture', true))
      assert.match(said, /has not answered the approval question yet, so nothing ran.*when they say yes, call again with confirm=true/, 'an unanswered prompt spends nothing, and is not a no')
      assert.equal(asked, attempt, 'and the next call asks again')
    }
  }, [shortTimeout])
  // A person who is slow is still waited for: over a minute, on the server's own timer.
  assert.ok(Number(/const ELICIT_TIMEOUT_MS = (\d+) \* 60_000/.exec(readFileSync(new URL('../packages/mcp/src/server.ts', import.meta.url), 'utf8'))?.[1]) >= 5, 'the form waits minutes for the person')
  // The host gives up on the call while its form is open: the form goes with it, and a late yes buys nothing.
  await approvalSession({elicitation: {}}, async (client) => {
    let say
    const open = Promise.withResolvers()
    // The SDK client never cancels the form numbered 0, so one is answered first.
    client.setRequestHandler(ElicitRequestSchema, async () => ({action: 'decline'}))
    await generate(client, 'fixture', true)
    client.setRequestHandler(ElicitRequestSchema, (_request, extra) => { open.resolve(extra.signal); return new Promise(done => { say = done }) })
    const stop = new AbortController()
    const call = client.callTool({name: 'slates_generate_image', arguments: {projectId: '8652884a-16ac-4531-b1f0-3d5ec5ea2b52', prompt: 'fixture', confirm: true, approvedCredits: 10}}, undefined, {signal: stop.signal})
    const form = await open.promise
    stop.abort()
    await assert.rejects(call)
    for (let waits = 0; !form.aborted && waits < 200; waits++) await new Promise(done => setTimeout(done, 10))
    assert.ok(form.aborted, 'the open form is taken back with the call')
    say({action: 'accept', content: {confirm: true}})
  })
  // A host that errors on the question has given no yes either.
  await approvalSession({elicitation: {}}, async (client) => {
    let asked = 0
    client.setRequestHandler(ElicitRequestSchema, async () => { asked++; throw new Error('the host failed its own question') })
    for (const attempt of [1, 2]) {
      assert.match(await textOf(generate(client, 'fixture', true)), REFUSED, 'a host error spends nothing')
      assert.equal(asked, attempt)
    }
  })
  // D2: a no, fast or slow, never changes what the host counts as: the same call again asks again, and only a yes runs it.
  const NOTHING_DONE = /^Nothing was done: nothing was sent, spent or deleted\..*Ask the user in chat first/
  const tool = (client, name, args) => client.callTool({name, arguments: args})
  const project = '8652884a-16ac-4531-b1f0-3d5ec5ea2b52'
  const calls = {
    slates_generate_image: [{projectId: project, prompt: 'fixture', confirm: true, approvedCredits: 10}, SPENT],
    slates_delete_project: [{id: project, confirm: true}, 'Completed fixture delete'],
    slates_generate_from_shots: [{shotIds: ['SHOT-A1'], confirm: true, fingerprint: 'quote-1'}, 'Completed fixture batch'],
    slates_finish_drafts: [{projectId: project, assetId: 'VID-A1', resolution: '1080p', confirm: true, maxCredits: 500}, 'Completed fixture finish'],
    slates_finish_draft: [{projectId: project, assetId: 'VID-A1', resolution: '1080p', confirm: true, maxCredits: 500}, 'Completed fixture finish'],
    slates_finish_cut_drafts: [{projectId: project, timelineId: project, quoteId: 'quote', confirm: true, maxCredits: 500}, 'Completed fixture cut'],
  }
  await Promise.all(['decline', 'cancel'].flatMap((action) => [0, 700].map((ms) => approvalSession({elicitation: {}}, async (client) => {
    let asked = 0
    let answer = {action}
    client.setRequestHandler(ElicitRequestSchema, () => { asked++; return new Promise(done => setTimeout(() => done(answer), ms)) })
    for (const [name, [args, ran]] of Object.entries(calls)) {
      const cell = `${name}, ${action} after ${ms} ms`
      asked = 0
      answer = {action}
      for (const nth of [1, 2]) {
        assert.match(await textOf(tool(client, name, args)), REFUSED, `${cell}: call ${nth} does nothing`)
        assert.equal(asked, nth, `${cell}: call ${nth} asks`)
      }
      answer = {action: 'accept', content: {confirm: true}}
      assert.equal(await textOf(tool(client, name, args)), ran, `${cell}: a yes to the third runs it`)
      assert.equal(asked, 3)
    }
  }))))
  // Codex is asked like any host. With approval policy "never" it declines by itself in about 21 ms (receipt in
  // confirm-gate.ts): from that client alone, under 100 ms, that call does nothing and the rest is the text path. The server's
  // clock stands still but for the answer's own time, so 99 and 100 ms are exact.
  await Promise.all([21, 99, 100, 700].flatMap((ms) => ['codex-mcp-client', 'another-host'].map((host) => {
    const clock = join(fixtureDir, `clock-${ms}.mjs`)
    writeFileSync(clock, `import { Server } from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/server/index.js'))};
let now = 0;
performance.now = () => now;
const elicitInput = Server.prototype.elicitInput;
Server.prototype.elicitInput = async function (...args) { const answer = await elicitInput.apply(this, args); now += ${ms}; return answer };`)
    return approvalSession({elicitation: {form: {}, url: {}}}, async (client) => {
      let asked = 0
      let answer = {action: 'decline'}
      client.setRequestHandler(ElicitRequestSchema, async () => { asked++; return answer })
      const policy = host === 'codex-mcp-client' && ms < 100
      for (const [n, [name, [args, ran]]] of Object.entries(calls).entries()) {
        const cell = `${host}, ${name}, a decline in ${ms} ms`
        answer = {action: 'decline'}
        asked = 0
        if (!policy) {
          for (const nth of [1, 2]) {
            assert.match(await textOf(tool(client, name, args)), REFUSED, `${cell}: call ${nth} does nothing`)
            assert.equal(asked, nth, `${cell}: call ${nth} asks`)
          }
          answer = {action: 'accept', content: {confirm: true}}
          assert.equal(await textOf(tool(client, name, args)), ran, `${cell}: a yes to the third runs it`)
          assert.equal(asked, 3)
          continue
        }
        if (n === 0) assert.match(await textOf(tool(client, name, args)), NOTHING_DONE, `${cell}: that call does nothing`)
        assert.equal(await textOf(tool(client, name, args)), ran, `${cell}: after it the model's confirm is what runs`)
        assert.equal(asked, n === 0 ? 1 : 0, `${cell}: and nobody is asked again`)
      }
      if (policy) {
        assert.equal(await textOf(generate(client, 'fixture', 'bare')), QUOTED, 'a confirm that names no price still only quotes')
        assert.equal(await textOf(tool(client, 'slates_delete_project', {id: project})), 'Approve fixture delete', 'and so does a delete with no confirm')
      }
    }, [clock], host)
  })))
  // Under "never" every kind of call may be the first one: it does nothing.
  await Promise.all(Object.entries(calls).map(([name, [args, ran]]) => approvalSession({elicitation: {form: {}}}, async (client) => {
    client.setRequestHandler(ElicitRequestSchema, async () => ({action: 'decline'}))
    assert.match(await textOf(tool(client, name, args)), NOTHING_DONE, `Codex on "never", ${name} first: nothing`)
    assert.equal(await textOf(tool(client, name, args)), ran)
  }, [join(fixtureDir, 'clock-21.mjs')], 'codex-mcp-client')))
  // A host that advertised elicitation and has no such method: that call does nothing, and the rest is the text path.
  await approvalSession({elicitation: {}}, async (client) => {
    assert.match(await textOf(generate(client, 'fixture', true)), NOTHING_DONE)
    assert.equal(await textOf(generate(client, 'fixture', true)), SPENT, 'a host with no handler keeps the text path')
  })
  await approvalSession({}, async (client) => {
    assert.equal(await textOf(generate(client, 'fixture')), QUOTED)
    assert.equal(await textOf(generate(client, 'fixture', true)), SPENT, 'a host with no elicitation keeps the text path')
    assert.equal(await textOf(generate(client, 'fixture', 'bare')), QUOTED, 'and a confirm that names no price gets the quote')
  })
  // A url-only host is a host without elicitation: the same two answers, and nobody asked.
  await approvalSession({elicitation: {url: {}}}, async (client) => {
    let asked = 0
    client.setRequestHandler(ElicitRequestSchema, async () => { asked++; return {action: 'decline'} })
    assert.equal(await textOf(generate(client, 'fixture')), QUOTED)
    assert.equal(await textOf(generate(client, 'fixture', true)), SPENT, 'the same as no elicitation')
    assert.equal(asked, 0, 'no form question ever goes to it')
  })
  console.log("MCP approval: where a person can be asked only their yes spends, and silence, a no or a host error spend nothing; a no is asked again on the next call; on a Codex whose policy answers for its user and on a host with no form elicitation the model asks in chat, and its confirm is what runs")
} finally { rmSync(fixtureDir, { recursive: true, force: true }) }
