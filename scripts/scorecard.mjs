// The brain's measured numbers, one JSON line per check, written only when SLATES_SCORECARD names a file. The weekly
// brain health job (second-brain tools/slates_brain_health.py) sets it and compares each number with last week's.
import { appendFileSync } from 'node:fs'

export const score = (numbers) => {
  if (process.env.SLATES_SCORECARD) appendFileSync(process.env.SLATES_SCORECARD, JSON.stringify(numbers) + '\n')
}
