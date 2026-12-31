#!/usr/bin/env node
// Hard structural ratchets for `packages/shared/src/operations/`:
//   1. Flat directory (no subdirectories) so `ops-source.mjs` and `slates-api/scripts/ads-surface-check.mjs`
//      continue to enumerate every operation module directly.
//   2. Every `.ts` file has `<= surface-budget.json.operations.maxFileLines` (900) lines.
//   3. Zero static ES import cycles across `operations/*.ts` (both value and type imports).
//   4. Zero `ops-*.ts -> ./ops-*` sibling imports (shared helpers/contracts belong in non-`ops-*` leaf modules).
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname, resolve, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '..')
const opsDir = join(repoRoot, 'packages', 'shared', 'src', 'operations')
const budget = JSON.parse(readFileSync(join(here, 'surface-budget.json'), 'utf8'))
const maxFileLines = budget.operations?.maxFileLines ?? 900

const entries = readdirSync(opsDir, { withFileTypes: true })
const failures = []

// 1. Flat directory: no subdirectories allowed.
const subdirs = entries.filter((e) => e.isDirectory()).map((e) => e.name)
if (subdirs.length) {
  failures.push(`operations/ must stay flat (no subdirectories): found ${subdirs.join(', ')}`)
}

const tsFiles = entries.filter((e) => e.isFile() && e.name.endsWith('.ts')).map((e) => e.name).sort()
const fileSet = new Set(tsFiles)
const graph = new Map() // file -> Set<targetFile>
let maxLines = 0
let largestFile = ''

for (const file of tsFiles) {
  const fullPath = join(opsDir, file)
  const src = readFileSync(fullPath, 'utf8')
  const lineCount = src.replace(/\r?\n$/, '').split(/\r?\n/).length
  if (lineCount > maxLines) {
    maxLines = lineCount
    largestFile = file
  }
  // 2. Per-file line ceiling.
  if (lineCount > maxFileLines) {
    failures.push(`${file} is ${lineCount} lines, over the ${maxFileLines}-line ceiling in scripts/surface-budget.json`)
  }

  // Parse static ES import/export-from edges inside operations/.
  const sf = ts.createSourceFile(fullPath, src, ts.ScriptTarget.Latest, true)
  const deps = new Set()
  for (const st of sf.statements) {
    let spec = null
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) spec = st.moduleSpecifier.text
    else if (ts.isExportDeclaration(st) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) spec = st.moduleSpecifier.text
    if (!spec || !spec.startsWith('.')) continue
    const resolvedPath = resolve(opsDir, spec).replace(/\.js$/, '.ts')
    const rel = relative(opsDir, resolvedPath)
    if (!rel.startsWith('..') && !rel.includes('/') && !rel.includes('\\') && fileSet.has(rel)) {
      deps.add(rel)
      // 4. Ban ops-*.ts -> ops-* sibling imports (including ../operations/ops-*).
      if (file.startsWith('ops-') && rel.startsWith('ops-')) {
        failures.push(`${file} imports sibling ${rel}; move shared contracts/helpers to a non-ops leaf module`)
      }
    }
  }
  graph.set(file, deps)
}

// 3. Zero import cycles (DFS three-color traversal).
const WHITE = 0, GRAY = 1, BLACK = 2
const color = new Map(tsFiles.map((f) => [f, WHITE]))
const stack = []
const reportedCycles = new Set()

function dfs(node) {
  color.set(node, GRAY)
  stack.push(node)
  for (const next of graph.get(node) ?? []) {
    const c = color.get(next)
    if (c === GRAY) {
      const cycle = [...stack.slice(stack.indexOf(next)), next].join(' -> ')
      if (!reportedCycles.has(cycle)) {
        reportedCycles.add(cycle)
        failures.push(`import cycle in operations/: ${cycle}`)
      }
    } else if (c === WHITE) {
      dfs(next)
    }
  }
  stack.pop()
  color.set(node, BLACK)
}

for (const file of tsFiles) {
  if (color.get(file) === WHITE) dfs(file)
}

if (failures.length) {
  console.error('ops-file-size-check FAILED:')
  for (const f of failures) console.error(`  ✗ ${f}`)
  process.exit(1)
}
console.log(`✓ ops-file-size: ${tsFiles.length} flat files in operations/, max ${maxLines} lines (${largestFile}, ceiling ${maxFileLines}), 0 cycles, 0 ops-* cross-imports`)
