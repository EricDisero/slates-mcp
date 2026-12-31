import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const DEFAULT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Every TypeScript source file under `packages/shared/src/operations/`, sorted deterministically.
 * Used by repo checks so modularizing operations across sibling `ops-*.ts` files stays zero-friction.
 */
export function readOperationsFiles(repoRoot = DEFAULT_ROOT) {
  const opsDir = join(repoRoot, 'packages', 'shared', 'src', 'operations')
  const names = readdirSync(opsDir)
    .filter((name) => name.endsWith('.ts'))
    .sort((a, b) => (a === 'index.ts' ? -1 : b === 'index.ts' ? 1 : a.localeCompare(b)))
  return names.map((name) => {
    const filePath = join(opsDir, name)
    return {
      name,
      rel: `packages/shared/src/operations/${name}`,
      path: filePath,
      content: readFileSync(filePath, 'utf8'),
    }
  })
}

/** Concatenated TypeScript source of every file under `packages/shared/src/operations/`. */
export function readAllOperationsSource(repoRoot = DEFAULT_ROOT) {
  return readOperationsFiles(repoRoot).map((f) => f.content).join('\n')
}
