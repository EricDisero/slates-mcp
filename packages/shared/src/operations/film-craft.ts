import { randomUUID } from 'node:crypto'
import { DesktopUnreachableError, isDesktopDown } from '../auth.js'
import { DesktopTimeoutError, type SlatesDesktopClient } from '../clients/desktop.js'
import { buildCharacterIdentityPrompt } from '../prompts/character-sheet.js'

// What the tools say so that a film gets proper character sheets and varied shots without being asked: agents wrote
// their own sheet prompts past the sheet tool, and nobody was told that a board's sizes and cameras were all blank
// (Eric, the Closing Time film, 2026-12-24). The craft is in the guides: slates-character-identity, slates-one-prompt-film.

// ── A character sheet written by hand ──────────────────────────────

/** The sheet's name: "character sheet", "character identity reference sheet", "character turnaround". */
const SHEET_NAME = String.raw`characters?(?:['’]s)?[ -](?:(?:identity|reference|design|model|concept|turn[- ]?around)[ -])*(?:sheet|turn[- ]?around)\b`
/** Words that mean the sheet is cited or in the scene ("the woman from the character sheet", "image 1 is a character sheet"), not asked for. */
const CITES = String.raw`(?:from|in|on|with|using|uses?|cite|match(?:es|ing)?|keep|follow(?:s|ing)?|like|per|to|of|beside|holding|at|and|is|are|as|shows?|images?|attached)\b`
/** A sentence that opens by asking for one, with up to eight words before its name. */
const ASKS_FOR_SHEET = new RegExp(String.raw`^\W*(?:(?!${CITES})[\w'’-]+,?\s+){0,8}?${SHEET_NAME}(?!\s*(?:\(|in\b|from\b|is\b|as\b|images?\b|pinned\b|taped\b))`, 'i')

/** One side of a body asked for as a view: "front view", "from the back", "front, side and back views". */
const view = (side: string): RegExp =>
  new RegExp(String.raw`\b(?:${side})(?:[- ](?:body|facing))?[- ](?:view|panel|pose)s?\b|\bfrom (?:the )?(?:${side})\b|\b(?:${side})\b[^.]{0,40}\b(?:views|panels|angles|poses)\b`, 'i')
const FRONT = view('front')
const BACK = view('back|rear|behind')
/** One person laid out to be looked at, not a scene. */
const LAID_OUT = /\b(?:panels?|side by side|turn[- ]?around|(?:reference|model|design) sheet|[at]-pose|(?:plain|flat|neutral|seamless|solid|white|gr[ea]y)\b[\w\s,-]{0,24}\b(?:background|backdrop|plate))\b/i
const PERSON = /\b(?:characters?|person|m[ae]n|wom[ae]n|boy|girl|child|kid|people|creature|robot|warrior|chef|cook|hero|heroine|villain|he|she|his|her)\b/i
/** A sheet of something that is not a person: a prop, a product, a place. */
const THING_SHEET = /\b(?:props?|products?|objects?|items?|vehicles?|cars?|weapons?|locations?|environments?|places?|buildings?|interiors?|sets?|rooms?|packaging|logos?|textures?|materials?|furniture)\b[^.]{0,40}\b(?:sheet|turn[- ]?around|views|panels)\b|\b(?:sheet|turn[- ]?around|views|panels) (?:of|for) (?:(?:a|an|the|one|two|three|\d+) )?(?:[\w-]+ ){0,3}?(?:props?|products?|objects?|items?|vehicles?|cars?|weapons?|locations?|places?|buildings?|interiors?|rooms?)\b/i

/** The two sentences that are only ever together in a prompt the sheet tool built. */
const [BUILT_OPENING, BUILT_SMILE] = (() => {
  const sentences = buildCharacterIdentityPrompt().split('. ')
  return [sentences[0], sentences.find((s) => /smile/.test(s))!]
})()

/** Whether an image prompt is a character sheet written by hand. */
export function isHandwrittenSheet(prompt: string | null | undefined): boolean {
  if (!prompt || (prompt.includes(BUILT_OPENING) && prompt.includes(BUILT_SMILE))) return false
  const sentences = prompt.split(/(?<=[.!?:;\n])\s+/)
  if (sentences.some((s) => ASKS_FOR_SHEET.test(s))) return true
  const at = prompt.search(FRONT)
  if (at < 0 || !BACK.test(prompt) || !LAID_OUT.test(prompt) || THING_SHEET.test(prompt)) return false
  return PERSON.test(`${sentences[0]} ${prompt.slice(Math.max(0, at - 200), at + 200)}`)
}

export interface SheetAdvisory {
  kind: 'handwritten-character-sheet'
  shotCodes: string[]
  total_credits?: number
  override_param: 'confirmAdvisory'
  message: string
}

export const SHEET_ADVISORY_PARAM =
  'Pass true ONLY after telling the user what the advisory said and getting their OK to go on as written.'

/** The advisory for Shots or a prompt that ask for a character sheet in the caller's own words. Null when none do. */
export function sheetAdvisory(
  asked: Array<{ name: string; prompt?: string | null }>,
  goOn: string,
  totalCredits?: number
): SheetAdvisory | null {
  const found = asked.filter((a) => isHandwrittenSheet(a.prompt)).map((a) => a.name)
  if (found.length === 0) return null
  return {
    kind: 'handwritten-character-sheet',
    shotCodes: found,
    ...(totalCredits === undefined ? {} : { total_credits: totalCredits }),
    override_param: 'confirmAdvisory',
    message:
      `Advisory (0 credits spent): ${found.join(', ')} ${found.length > 1 ? 'read' : 'reads'} like a character sheet written by hand. ` +
      'Make the sheet with slates_generate_character_identity instead: it holds the layout that keeps one face from shot to shot, and saves the sheet to the character so @name brings it into every shot. ' +
      'Create the character first (slates_create_library_item, categoryId characters), pass their portrait as baseAssetId, and use expression or userNotes for anything special. ' +
      `Or inform the user and pass confirmAdvisory=true to ${goOn}.`,
  }
}

/** The advisory as a tool's whole answer. */
export function sheetAdvisoryAnswer(advisory: SheetAdvisory) {
  return { requires_clarification: true, requires_advisory_confirm: true, advisory, message: advisory.message }
}

// ── The sheet tool ─────────────────────────────────────────────────

export const SHEET_EXPRESSION_PARAM =
  'The face on the portrait. Omit for a slight natural smile with the teeth showing, so later shots have the real teeth to copy. Pass another when a smile is wrong for the part, e.g. "a closed, hard mouth and a cold stare".'

/** What the app adds to the sheet prompt: the chosen face, then the caller's notes. The app's own text asks for the smile, so the choice says it replaces it. */
export function sheetNotes(input: { expression?: string; userNotes?: string }): string | undefined {
  const face = input.expression?.trim().replace(/[.\s]+$/, '')
  const notes = [face && `Expression in the portrait: ${face}. This replaces the slight natural smile.`, input.userNotes?.trim()].filter(Boolean)
  return notes.length ? notes.join(' ') : undefined
}

/** Words that make a slight smile wrong for the part. */
const GRIM = /\b(?:grim(?:-faced)?|stern|angry|furious|scowl(?:s|ing)?|glar(?:es|ing)|menacing|sinister|ruthless|merciless|brooding|unsmiling|villain(?:ous|ess)?|cold[- ]?(?:eyed|blooded|hearted|stare)|hard-faced)\b/i

/** Asks for the face before a sheet is priced, when a character is written as grim and nobody chose one: the sheet smiles unless told otherwise. A place or a prop has no face. */
export function askForExpression(item: { name?: string; description?: string; isCharacter?: boolean } | undefined, input: { expression?: string; userNotes?: string; requestId?: string }) {
  if (!item?.isCharacter) return null
  const word = GRIM.exec(`${item.name ?? ''}. ${item.description ?? ''}`)?.[0]
  if (!word || input.expression?.trim() || input.requestId || /\b(?:expression|smil\w+|mouth|scowl\w*)\b/i.test(input.userNotes ?? '')) return null
  return {
    requires_clarification: true,
    missing: 'expression',
    message:
      `Which face? (0 credits spent.) ${item.name ?? 'This character'} is written as "${word}", and the portrait on a sheet smiles slightly unless expression says otherwise. ` +
      'Call again with expression from the brief, e.g. "a closed, hard mouth and a cold stare", or "a slight natural smile with the teeth showing" if the smile is wanted.',
  }
}

const NO_HAND_SHEET =
  ' What to do now: tell the person that the character sheet needs Slates open and signed in, name the step above, and wait for them to say it is done. ' +
  'Then call slates_generate_character_identity again with the same input. Other Slates tools may still work; they are not a way round this. ' +
  'Do not write a character sheet prompt by hand or make shots of this character in the meantime: a sheet written by hand loses the layout that holds the face, and it is not saved to the character.'

/** The app's own words for no account (slate generation/outOfCreditsError.ts NOT_SIGNED_IN, "You are signed out"). */
const SIGNED_OUT = /\bsigned out\b|\bnot signed in\b/i
/** No sign-in to pay with: signed out, a key that is missing, ended or refused, or no app to ask. */
const needsSignIn = (error: Error): boolean => {
  const { code, status } = error as { code?: string; status?: number }
  if (error instanceof DesktopUnreachableError && error.cutOff) return false
  return code === 'CLOUD_TOKEN_MISSING' || status === 401 || SIGNED_OUT.test(error.message) || isDesktopDown(error)
}

/** Runs the sheet tool so that a refusal for the sign-in, or a closed app, also says what to do next and what not to do instead. */
export function keepingTheSheet<I, C, R>(run: (input: I, ctx: C) => Promise<R>): (input: I, ctx: C) => Promise<R> {
  return async (input, ctx) => {
    try {
      return await run(input, ctx)
    } catch (error) {
      if (error instanceof Error && needsSignIn(error)) {
        error.message = error.message.trimEnd().replace(/([^.!?])$/, '$1.') + NO_HAND_SHEET
      }
      throw error
    }
  }
}

export const SHEET_REQUEST_ID_PARAM = 'Only to ask again after an answer that never came: the requestId that reply named. It returns the picture that call bought, never a second one.'

/** A sheet still being made: the answer of a call that asked again under the same requestId. */
export const sheetUnderway = (made: unknown): string | null => {
  const { success, status, generationId } = made as { success?: boolean; status?: string; generationId?: string }
  return success === false && status === 'processing' ? `This sheet is bought and still being made. Check slates_get_generation_status with ${generationId}, and do not start another.` : null
}

/** Sends a paid sheet. If its answer never comes, it may already be bought, so what it says next never buys a second one. */
export async function buySheet<T>(desktop: Pick<SlatesDesktopClient, 'post' | 'hasCapability'>, tool: string, path: string, body: object, requestId: string | undefined): Promise<T> {
  const safe = await desktop.hasCapability('sheet-requests')
  if (requestId && !safe) throw new Error('Nothing was made or charged: this version of Slates cannot look a requestId up. Look whether the picture arrived first (slates_list_generations), and ask the person before making another.')
  const id = requestId ?? randomUUID()
  try {
    return await desktop.post<T>(path, { ...body, ...(safe ? { requestId: id } : {}) })
  } catch (error) {
    if (error instanceof Error && (error instanceof DesktopTimeoutError || (error instanceof DesktopUnreachableError && error.cutOff) || error.cause)) {
      error.message = `${error.message.trimEnd().replace(/([^.!?])$/, '$1.')} The person has said yes to this price once, and this picture may already be bought. With Slates open, look first: slates_list_generations, then the item's own picture. ` +
        (safe ? `If it is not there, call ${tool} again with the same arguments and requestId=${id}: that returns the picture this call bought, or buys it once if it never went out. Without that requestId a second one is bought.`
          : 'If it is not there and nothing is processing, ask the person before you make another: this version of Slates could charge for it twice.')
    }
    throw error
  }
}

// ── Shots nobody can count ─────────────────────────────────────────

type Counted = { cuts: number; shotSizes: Array<{ bucket: string; count: number }>; cameraMoves: Array<{ bucket: string; count: number }> }

/** The variety report's line for the cuts whose size or camera is blank or in words Slates cannot count, or ''. */
export function uncountedShots(v: Counted): string {
  const other = (counts: Counted['shotSizes']) => counts.find((b) => b.bucket === 'other')?.count ?? 0
  const missing = [
    [other(v.shotSizes), 'no shot size'],
    [other(v.cameraMoves), 'no camera'],
  ].flatMap(([count, what]) => (count ? [`${count} of ${v.cuts} cut(s) have ${what} Slates can count`] : []))
  if (missing.length === 0) return ''
  return (
    `\nNOT COUNTED: ${missing.join(', ')}, so sameness there cannot be seen. Give each Shot its shotSize (wide, medium, close-up, macro) ` +
    'and camera (static, push in, handheld, orbit, crane) with slates_update_shot. A framing needs its size beside it: "medium over-the-shoulder".'
  )
}
