// Portable Slates Prompt Builder exporter.
//
// The downloadable .skill is a BUILD, never a prompting source. Its model,
// character, and policy references are copied from the exact production skill
// markdown embedded into @slatesvideo/shared for MCP, CLI, and Studio Agent.
// The references are license-tier model guides from the private brain (slates-api brain/), so `generated/` is
// gitignored and outside the npm package: `--check` renders everything in memory and fails when that folder would
// publish (tracked, not ignored, or in `files`). The download is served from the private slates-web repo
// (public/slates-prompt-builder.skill, copied there from generated/ when it is refreshed); the vault's lead-magnet
// mirror is synced from generated/ by this script.

import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { loadTypeScriptModule } from '../../../scripts/load-typescript.mjs'
import { brainDir, unpublishedProblems } from '../../../scripts/brain-source.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const pkgRoot = join(here, '..')
const exportRoot = join(pkgRoot, 'exports', 'slates-prompt-builder')
const generatedDir = join(exportRoot, 'generated')
const modelFactsPath = join(pkgRoot, 'src', 'prompts', 'model-facts.ts')
const checkOnly = process.argv.includes('--check')
// The model guides it renders are the brain's (slates-api brain/); single-repo CI has none and skips.
const brain = brainDir()
if (!brain) process.exit(0)
/** A source's path in the manifest: under the package, or `brain/<file>` for the brain's. */
const sourcePath = (path) => (path.startsWith(brain) ? `brain/${relative(brain, path)}` : relative(pkgRoot, path)).split(sep).join('/')
const validateOnly = process.argv.includes('--validate')
const canonicalSources = new Map()
const onSource = (path, raw) => canonicalSources.set(path, raw)
const { parseSkillMetadata } = loadTypeScriptModule(join(pkgRoot, 'src/skills/metadata.ts'))
const { MODEL_FACTS } = loadTypeScriptModule(modelFactsPath, { onSource })
const { buildCharacterIdentityPrompt } = loadTypeScriptModule(join(pkgRoot, 'src/prompts/character-sheet.ts'), { onSource })
const { INHERIT_SOURCE_STYLE } = loadTypeScriptModule(join(pkgRoot, 'src/prompts/reference-rules.ts'), { onSource })
const archiveName = 'slates-prompt-builder.skill'
const manifestName = 'slates-prompt-builder-manifest.json'
// DOS ZIP timestamps are local-time and reject anything before 1980. Using
// the local constructor avoids a western timezone converting UTC midnight to
// 1979 while keeping the archive deterministic on the same build platform.
const zipEpoch = new Date(1980, 0, 1, 0, 0, 0)

// The header ships to customers, so it carries no internal build command.
// Editing protection comes from the manifest + `--check`, not from this line.
const generatedComment =
  '<!-- Generated from the Slates production prompting guides. Do not edit — this file is rebuilt from source. -->'

// Production skills are written for operators who have the Slates tools
// connected. Anything fenced with these markers is transport (tool names,
// params, billing mechanics, error codes) that a standalone reader cannot run,
// so it is stripped from the portable export. Capability statements stay —
// "Slates composes the naming for you" is doctrine a reader benefits from and
// a reason to buy. Only unrunnable instruction is fenced.
const slatesOnlyOpen = '<!-- slates-only -->'
const slatesOnlyClose = '<!-- /slates-only -->'

// If a fence is forgotten, these tokens reach the download and the build fails
// rather than silently shipping dead instructions to a prospect.
const leakPatterns = [
  /\bslates_[a-z][a-z0-9_]*/,
  /\bslate\/src\//,
  /\brequires_confirm\b/,
  /\bconfirm=true\b/,
  /\brealFaceConsent\b/,
  /\bseedanceRealFace\b/,
  /\b[a-z][a-zA-Z0-9]*AssetId\b/,
  // Cross-references to sibling production skills — dead pointers in a download.
  /\bslates-(?:prompting|model|cost|content)[a-z0-9-]*/,
  /\b(?:the op will build it|skip binding|omit `model`)\b/i,
]

const specs = [
  {
    output: 'SKILL.md',
    source: join(exportRoot, 'prompt-builder.md'),
    kind: 'router',
  },
  {
    output: 'reference-character.md',
    source: join(brain, 'slates-character-identity.md'),
    kind: 'production-skill',
  },
  {
    output: 'reference-seedance.md',
    source: join(brain, 'slates-prompting-seedance.md'),
    kind: 'production-skill',
  },
  {
    output: 'reference-kling.md',
    source: join(brain, 'slates-prompting-kling-v4-5.md'),
    kind: 'production-skill',
  },
  {
    output: 'reference-nano-banana.md',
    source: join(brain, 'slates-prompting-nano-banana-3.md'),
    kind: 'production-skill',
  },
  {
    output: 'reference-seedance-2-5.md',
    source: join(brain, 'slates-prompting-seedance-2-5.md'),
    kind: 'production-skill',
  },
  {
    output: 'reference-gpt-image-2-6.md',
    source: join(brain, 'slates-prompting-gpt-image-2-6.md'),
    kind: 'production-skill',
  },
  {
    output: 'reference-seedream-5-5.md',
    source: join(brain, 'slates-prompting-seedream-5-5.md'),
    kind: 'production-skill',
  },
  {
    output: 'reference-happywan.md',
    source: join(brain, 'slates-prompting-happywan.md'),
    kind: 'production-skill',
  },
  {
    output: 'reference-omni-flash.md',
    source: join(brain, 'slates-prompting-omni-flash.md'),
    kind: 'production-skill',
  },
  {
    output: 'reference-content-policy.md',
    source: join(brain, 'slates-content-policy.md'),
    kind: 'production-skill',
  },
]

const portableModels = [
  { id: 'seedream-5-5', guide: 'reference-seedream-5-5.md' },
  { id: 'gpt-image-2-6-sunburst', guide: 'reference-gpt-image-2-6.md' },
  { id: 'gpt-image-2-6-flare', guide: 'reference-gpt-image-2-6.md' },
  { id: 'nano-banana-3', guide: 'reference-nano-banana.md' },
  { id: 'happywan', guide: 'reference-happywan.md' },
  { id: 'seedance-2.5', guide: 'reference-seedance-2-5.md' },
  { id: 'seedance-2', guide: 'reference-seedance.md' },
  { id: 'kling-v4.5', guide: 'reference-kling.md' },
  { id: 'omni-flash-1-2', guide: 'reference-omni-flash.md' },
  { id: 'omni-flash-1-2-edit', guide: 'reference-omni-flash.md' },
  { id: 'seedance-2.5-edit', guide: 'reference-seedance-2-5.md' },
]
for (const fact of MODEL_FACTS.filter((fact) => fact.tier === 'default' && fact.kind !== 'audio')) {
  if (!portableModels.some(({ id }) => id === fact.id)) {
    throw new Error(`portable routing omits the current ${fact.kind}/${fact.route} default ${fact.id}`)
  }
}

function normalize(text) {
  return text.replace(/\r\n/g, '\n').replace(/\s+$/u, '') + '\n'
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

// A cross-reference to a skill that also ships in this pack is a live pointer,
// not a leak — rewrite it to the portable filename instead of deleting it.
// Longest-first so `slates-prompting-kling-v3` cannot be partly eaten.
const crossRefs = [
  ['slates-prompting-seedance-2-5', 'reference-seedance-2-5.md'],
  ['slates-prompting-happywan', 'reference-happywan.md'],
  ['slates-prompting-gpt-image-2-6', 'reference-gpt-image-2-6.md'],
  ['slates-prompting-seedream-5-5', 'reference-seedream-5-5.md'],
  ['slates-prompting-omni-flash', 'reference-omni-flash.md'],
  ['slates-model-selection', 'SKILL.md'],
  ['slates-prompting-nano-banana-3', 'reference-nano-banana.md'],
  ['slates-prompting-kling-v4-5', 'reference-kling.md'],
  ['slates-character-identity', 'reference-character.md'],
  ['slates-prompting-seedance', 'reference-seedance.md'],
  ['slates-content-policy', 'reference-content-policy.md'],
]

function rewriteCrossRefs(text) {
  let out = text
  for (const [from, to] of crossRefs) out = out.split(from).join(to)
  return out
}

function stripSlatesOnly(text, file) {
  let out = ''
  let cursor = 0
  while (true) {
    const open = text.indexOf(slatesOnlyOpen, cursor)
    if (open < 0) break
    const close = text.indexOf(slatesOnlyClose, open + slatesOnlyOpen.length)
    if (close < 0) throw new Error(`${file}: unclosed ${slatesOnlyOpen} fence`)
    const nested = text.indexOf(slatesOnlyOpen, open + slatesOnlyOpen.length)
    if (nested >= 0 && nested < close) throw new Error(`${file}: nested ${slatesOnlyOpen} fence`)
    // Only a fence that OWNS its lines takes a trailing newline with it — that
    // removes the block's own line break and lets the blank-run collapse below
    // close the gap. A fence opened mid-line is a phrase inside someone else's
    // sentence, so the newline that ends that sentence must survive; eating it
    // would weld the next paragraph or list onto the line above.
    const ownsItsLines = open === 0 || text[open - 1] === '\n'
    let end = close + slatesOnlyClose.length
    if (ownsItsLines && text[end] === '\n') end += 1
    out += text.slice(cursor, open)
    cursor = end
  }
  out += text.slice(cursor)
  const orphan = out.indexOf(slatesOnlyClose)
  if (orphan >= 0) throw new Error(`${file}: ${slatesOnlyClose} without a matching open fence`)
  // Collapse the 3+ newline runs that removing a whole section can leave.
  return out.replace(/\n{3,}/g, '\n\n')
}

function assertPortable(text, file) {
  for (const pattern of leakPatterns) {
    const hit = pattern.exec(text)
    if (hit) {
      throw new Error(
        `${file}: portable export leaks Slates-internal detail ${JSON.stringify(hit[0])} — ` +
          `wrap that block in ${slatesOnlyOpen} … ${slatesOnlyClose} in the production skill`
      )
    }
  }
}

function stripFrontmatter(text, file) {
  const normalized = normalize(text)
  if (!normalized.startsWith('---\n')) return normalized
  const end = normalized.indexOf('\n---\n', 4)
  if (end < 0) throw new Error(`${file}: unclosed YAML frontmatter`)
  return normalized.slice(end + '\n---\n'.length).trimStart()
}

function routingTable() {
  const rows = portableModels.map(({ id, guide }) => {
    const fact = MODEL_FACTS.find((fact) => fact.id === id)
    if (!fact) throw new Error(`model-facts.ts: missing ${id}`)
    // Remove the transport name, keeping the model's actual routing criteria.
    const notes = rewriteCrossRefs(fact.notes.replace(/\s+via slates_[a-z][a-z0-9_]*/g, '').replace(/\s+A bare \"seedance\"[^.]*\./g, '').replace(/\([^)]*PRO_REQUIRED[^)]*\)/g, '(Pro required in Slates)'))
    return `| **${fact.label}** | ${fact.kind} ${fact.route}; ${fact.tier} | ${notes} | \`${guide}\` |`
  })
  return [
    '| Model | Lane | Canonical route | Guide |',
    '|---|---|---|---|',
    ...rows,
  ].join('\n')
}

function stampRouter(text, file) {
  const normalized = normalize(text)
  if (!normalized.startsWith('---\n')) {
    throw new Error(`${file}: router must start with YAML frontmatter`)
  }
  const end = normalized.indexOf('\n---\n', 4)
  if (end < 0) throw new Error(`${file}: unclosed YAML frontmatter`)
  const boundary = end + '\n---\n'.length
  const open = '<!-- @generated:model-routing -->'
  const close = '<!-- @end:model-routing -->'
  const openIndex = normalized.indexOf(open)
  const closeIndex = normalized.indexOf(close)
  if (openIndex < boundary || closeIndex < openIndex) {
    throw new Error(`${file}: missing or invalid model-routing marker pair`)
  }
  if (normalized.indexOf(open, openIndex + open.length) >= 0 || normalized.indexOf(close, closeIndex + close.length) >= 0) {
    throw new Error(`${file}: model-routing markers must appear exactly once`)
  }
  const resolved =
    normalized.slice(0, openIndex + open.length) +
    '\n' + routingTable() + '\n' +
    normalized.slice(closeIndex)
  return normalize(
    resolved.slice(0, boundary) + '\n' + generatedComment + '\n\n' + resolved.slice(boundary).trimStart()
  )
}

/**
 * Build-time markers that mean nothing outside this repo.
 *
 * `@banned:start` / `@banned:end` fence the never-use list that
 * src/prompts/banned-tokens.ts extracts and inlines into the generate ops'
 * descriptions. The LIST is real content and stays; the fence is a contract
 * between two files in a repo the reader of this export does not have. Invisible
 * either way — stripped because a portable artifact should not carry the seams
 * of the machine that made it.
 */
/** Card markers and `src:` notes: where a line came from is for us, and names our tools and files. */
function stripBuildMarkers(text) {
  return text.replace(/^<!-- @(?:banned|card):(?:start|end) -->\n/gm, '').replace(/^<!-- src:.*?-->\n/gm, '').replace(/[ \t]*<!-- src:.*?-->/g, '')
}

function addContents(text) {
  if (text.split('\n').length <= 100 || /^#{1,3} (?:Contents|Table of contents)\s*$/mi.test(text)) return text
  const seen = new Map()
  const rows = []
  let fenced = false
  for (const line of text.split('\n')) {
    if (/^```/.test(line)) { fenced = !fenced; continue }
    if (fenced) continue
    const heading = /^(#{2,3}) (.+)$/.exec(line)
    if (!heading) continue
    const label = heading[2].replace(/<!--.*?-->/g, '').replace(/[*`]/g, '').trim()
    const base = label.toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, '').replace(/ /g, '-')
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    rows.push(`${heading[1].length === 3 ? '  ' : ''}- [${label}](#${base}${count ? `-${count}` : ''})`)
  }
  const title = /^# .+$/m.exec(text)
  if (!title || !rows.length) throw new Error('long portable reference has no navigable headings')
  const boundary = title.index + title[0].length
  return text.slice(0, boundary) + `\n\n## Contents\n\n${rows.join('\n')}` + text.slice(boundary)
}

function portableCharacterGuide(body) {
  const heading = '### Generate the sheet'
  if (!body.includes(heading)) throw new Error('character source has no sheet generation section')
  const prompt = buildCharacterIdentityPrompt()
  const manual = `Attach the source portrait to your image generator and submit this canonical sheet prompt. For a text-only character, add the user's visual description.\n\n\`\`\`text\n${prompt}\n\`\`\`\n\nIf the user requests a style transform, replace \`${INHERIT_SOURCE_STYLE}\` with that explicit transform; do not ask for both preservation and transformation. Append only user-specific identity details.\n\nAfter inspection, save one approved sheet under the character's name. Attach that same sheet to every shot containing the character and name its reference inline using the selected model's syntax. Keep the attachment order stable and inspect the target tool's reference limits.`
  return body.replace(heading, `${heading}\n\n${manual}`).replace('evaluate it before binding', 'evaluate the sheet before reuse')
}

function render(spec, raw) {
  parseSkillMetadata(raw, spec.kind === 'router' ? 'slates-prompt-builder' : spec.source.split(/[\\/]/).pop().replace(/\.md$/, ''))
  if (spec.kind === 'router') {
    const output = stampRouter(raw, spec.source)
    assertPortable(output, spec.source)
    return output
  }
  let body = rewriteCrossRefs(
    stripBuildMarkers(stripSlatesOnly(stripFrontmatter(raw, spec.source), spec.source))
  )
  if (spec.output === 'reference-character.md') body = portableCharacterGuide(body)
  const note =
    '> Generated from the production Slates guide. Model-specific syntax and measured examples apply to the endpoints named below. For another generation tool, check its current schema and reference handling; its limits, billing and defaults may differ.'
  const output = normalize(addContents(`${generatedComment}\n\n${note}\n\n${body}`))
  assertPortable(output, spec.source)
  return output
}

// Runs against the RENDERED export, not the source: fencing a block must not
// be able to quietly delete the contract from the shipped file.
function assertCharacterContract(renderedText) {
  const rulesPath = join(pkgRoot, 'src', 'prompts', 'reference-rules.ts')
  const builderPath = join(pkgRoot, 'src', 'prompts', 'character-sheet.ts')
  const rules = readFileSync(rulesPath, 'utf8')
  const builder = readFileSync(builderPath, 'utf8')
  const match = /export const IDENTITY_PLATE_HEX = ['"]([^'"]+)['"]/.exec(rules)
  if (!match) throw new Error('reference-rules.ts: could not resolve IDENTITY_PLATE_HEX')
  const plate = match[1].replace('#', '')
  const required = [
    'one identity sheet per character',
    plate,
    'flat and shadowless',
    'portrait, three-quarter angle, largest panel',
    'full-body front',
    'full-body back',
    buildCharacterIdentityPrompt(),
    'Attach that same sheet',
  ]
  const lower = renderedText.toLowerCase()
  for (const phrase of required) {
    if (!lower.includes(phrase.toLowerCase())) {
      throw new Error(`reference-character.md: missing canonical contract phrase ${JSON.stringify(phrase)}`)
    }
  }
  if (!builder.includes('three panels side by side on one plate') || !builder.includes('IDENTITY_LIGHTING_CLAUSE')) {
    throw new Error('character-sheet.ts: runtime builder no longer matches the one-sheet/neutral-light contract')
  }
}

function makeArchive(outputs) {
  const input = {}
  for (const [name, text] of outputs) {
    input[name] = [strToU8(text), { mtime: zipEpoch }]
  }
  return Buffer.from(zipSync(input, { level: 9 }))
}

function validateArchive(archive, outputs) {
  const unpacked = unzipSync(new Uint8Array(archive))
  const expectedNames = [...outputs.keys()].sort()
  const actualNames = Object.keys(unpacked).sort()
  if (JSON.stringify(actualNames) !== JSON.stringify(expectedNames)) {
    throw new Error(
      `${archiveName}: entries differ\n  expected: ${expectedNames.join(', ')}\n  actual:   ${actualNames.join(', ')}`
    )
  }
  for (const [name, text] of outputs) {
    const actual = Buffer.from(unpacked[name])
    const expected = Buffer.from(text, 'utf8')
    if (!actual.equals(expected)) throw new Error(`${archiveName}: ${name} content differs from generated source`)
  }
}

const rendered = new Map()
const sources = []

for (const spec of specs) {
  if (!existsSync(spec.source)) throw new Error(`missing source: ${spec.source}`)
  const raw = readFileSync(spec.source, 'utf8')
  const output = render(spec, raw)
  if (spec.output === 'reference-character.md') assertCharacterContract(output)
  rendered.set(spec.output, output)
  sources.push({
    path: sourcePath(spec.source),
    sha256: sha256(normalize(raw)),
  })
}
for (const [path, raw] of canonicalSources) sources.push({
  path: sourcePath(path),
  sha256: sha256(normalize(raw)),
})
sources.sort((a, b) => a.path.localeCompare(b.path))

// Every generated local reference must ship in this same archive.
for (const [name, text] of rendered) {
  for (const [reference] of text.matchAll(/\b(?:reference-[a-z0-9-]+\.md|SKILL\.md)\b/g)) {
    if (!rendered.has(reference)) throw new Error(`${name}: missing portable reference ${reference}`)
  }
}

const archive = makeArchive(rendered)
validateArchive(archive, rendered)

const manifest = {
  schemaVersion: 1,
  source: '@slatesvideo/shared',
  sourceFiles: sources,
  outputs: [...rendered.entries()].map(([path, text]) => ({
    path,
    bytes: Buffer.byteLength(text, 'utf8'),
    sha256: sha256(text),
  })),
  archive: {
    path: archiveName,
    bytes: archive.length,
    sha256: sha256(archive),
    entries: [...rendered.keys()].sort(),
  },
}
const manifestText = JSON.stringify(manifest, null, 2) + '\n'
const expected = new Map(rendered)
expected.set(archiveName, archive)
expected.set(manifestName, manifestText)

function bytesOf(value) {
  return Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8')
}

function checkGenerated() {
  const failures = []
  const expectedNames = [...expected.keys()].sort()
  const actualNames = existsSync(generatedDir)
    ? readdirSync(generatedDir).filter((name) => !name.startsWith('.')).sort()
    : []
  for (const name of expectedNames) {
    const path = join(generatedDir, name)
    if (!existsSync(path)) {
      failures.push(`${name}: missing`)
      continue
    }
    const actual = readFileSync(path)
    const expectedValue = expected.get(name)
    const wanted = bytesOf(expectedValue)
    // Git may check text out as CRLF on Windows. Compare normalized text
    // content, but keep the binary .skill archive byte-exact.
    const comparableActual = Buffer.isBuffer(expectedValue)
      ? actual
      : Buffer.from(normalize(actual.toString('utf8')), 'utf8')
    if (!comparableActual.equals(wanted)) {
      failures.push(`${name}: stale (${sha256(comparableActual)} != ${sha256(wanted)})`)
      if (name === archiveName) {
        try {
          validateArchive(actual, rendered)
        } catch (error) {
          failures.push(`${archiveName}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }
  }
  for (const extra of actualNames.filter((name) => !expected.has(name))) {
    failures.push(`${extra}: unexpected generated file`)
  }
  return failures
}

if (validateOnly) {
  console.log(`[prompt-builder] validated ${rendered.size} portable files, current defaults, canonical character prompt and archive entries without writing`)
} else if (checkOnly) {
  // The export copies license-tier model guides, so generated/ is private: gitignored, untracked and outside the npm
  // package. That is what fails the build; a stale local copy is only named, since nothing public reads it.
  const leaks = unpublishedProblems(generatedDir)
  if (leaks.length) {
    console.error('[prompt-builder] the export would publish the private brain:')
    for (const leak of leaks) console.error(`  - ${leak}`)
    process.exit(1)
  }
  const stale = existsSync(generatedDir) ? checkGenerated() : []
  if (stale.length) console.warn(`[prompt-builder] the local export is stale (${stale.length} file(s)); \`npm run sync-prompt-builder\` rebuilds it`)
  console.log(`[prompt-builder] verified ${rendered.size} portable files and the archive in memory; generated/ stays private`)
} else {
  mkdirSync(generatedDir, { recursive: true })
  const extras = existsSync(generatedDir)
    ? readdirSync(generatedDir).filter((name) => !name.startsWith('.') && !expected.has(name))
    : []
  if (extras.length) {
    console.error(`[prompt-builder] refusing to delete unexpected files from generated/: ${extras.join(', ')}`)
    process.exit(1)
  }
  for (const [name, value] of expected) writeFileSync(join(generatedDir, name), bytesOf(value))
  console.log(`[prompt-builder] wrote ${rendered.size} markdown files, manifest, and ${archiveName}`)
  // The vault's lead-magnet mirror is a copy of this folder and has no other
  // writer. When the second hop was a separate command in another repo it was
  // skipped every time (drift found by the vault lint on 2026-09-03, -10, -13),
  // so the generator runs it. Absent vault (CI, another machine): nothing to do.
  const vaultSync = join(pkgRoot, '..', '..', '..', '..', 'second-brain', 'tools', 'sync_slates_prompt_builder.py')
  if (existsSync(vaultSync)) {
    const result = spawnSync('python', ['-B', vaultSync], { stdio: 'inherit', windowsHide: true })
    if (result.status !== 0) {
      console.error('[prompt-builder] vault mirror sync failed; run it by hand: python tools/sync_slates_prompt_builder.py')
      process.exit(1)
    }
  }
}
