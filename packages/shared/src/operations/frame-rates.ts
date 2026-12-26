import { z } from 'zod/v3'

// The frame rates a timeline and an export run at. Slate's `src/shared/frameRates.ts` is their home;
// `agent-surface-lockstep-check.mjs` holds the list, what is taken and what is refused equal to it.
// A TV rate is a fraction (24000/1001), and a read gives it as that number, so both it and the short name are taken.

const tv = (base: number): number => (base * 1000) / 1001
export const FRAME_RATES: readonly number[] = [tv(24), 24, 25, tv(30), 30, 50, tv(60), 60]
/** The ones Slates 1.6.28 and older take. */
const FIRST_RATES: readonly number[] = [24, 30, 60]

/** The rate a number names, written short or in full, or null for none of them. */
export const frameRateOf = (value: number): number | null => FRAME_RATES.find((r) => Math.abs(r - value) < (Number.isInteger(r) ? 1e-9 : 0.0051)) ?? null
/** A rate as a person reads it: 23.976, 29.97, 30. */
export const frameRateName = (fps: number): string => String(Math.round((frameRateOf(fps) ?? fps) * 1000) / 1000)
export const FRAME_RATE_NAMES = FRAME_RATES.map(frameRateName).join(', ')

const REFUSAL = `must be one of ${FRAME_RATE_NAMES}`
export const frameRateInput = z.number().refine((v) => frameRateOf(v) !== null, { message: REFUSAL }).transform((v) => frameRateOf(v) ?? v)

/**
 * An older desktop refuses the other rates. The app has no capability of its own for them, so this asks for
 * `timeline-import`, which first ships in the same version.
 */
export async function requireFrameRates(desktop: { requireCapability(capability: string, feature: string): Promise<void> }, ...rates: Array<number | null | undefined>): Promise<void> {
  const newer = rates.find((r) => r != null && !FIRST_RATES.includes(r))
  if (newer != null) await desktop.requireCapability('timeline-import', `${frameRateName(newer)} frames a second (it takes ${FIRST_RATES.join(', ')})`)
}
