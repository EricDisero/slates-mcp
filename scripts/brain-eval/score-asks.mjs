#!/usr/bin/env node
// How often guide search puts the right playbook first. No model, no network.
//
//   node scripts/brain-eval/score-asks.mjs <cases.json>     {"cases": [{"ask", "expect": [guide names]}]} -> JSON
//
// guide-discovery-check.mjs holds routing-cases-56.json to its floors with it. The weekly brain health job scores asks
// nobody tuned the search for, because a fixed list only shows that the search still passes that list.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

/** `search(ask)` returns guide names, best first. `misses` holds every ask whose first answer was wrong. */
export async function scoreAsks(cases, search) {
  const out = { asks: cases.length, top1: 0, top3: 0, top8: 0, misses: [] }
  for (const { ask, expect } of cases) {
    const got = await search(ask)
    const at = got.findIndex((name) => expect.includes(name))
    if (at === 0) out.top1++
    else out.misses.push({ ask, expect, got: got.slice(0, 3) })
    if (at >= 0 && at < 3) out.top3++
    if (at >= 0 && at < 8) out.top8++
  }
  return out
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) {
  const { useBrainSource } = await import('../../packages/shared/dist/index.js')
  const { getPromptingGuide } = await import('../../packages/shared/dist/operations/index.js')
  const { brainDir } = await import('../brain-source.mjs')
  const { cases } = JSON.parse(readFileSync(process.argv[2], 'utf8'))
  useBrainSource(brainDir())
  const offline = () => { throw Object.assign(new Error('no token'), { code: 'CLOUD_TOKEN_MISSING' }) }
  const search = async (query) => {
    const { data } = await getPromptingGuide.run(getPromptingGuide.input.parse({ query }), { cloud: offline, desktop: offline })
    return data.guides.map((guide) => guide.name)
  }
  console.log(JSON.stringify(await scoreAsks(cases, search)))
}
