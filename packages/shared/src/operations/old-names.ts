/**
 * THE NAMES TOOLS USED TO HAVE. A saved prompt, a script on the CLI, a guide and the app people already have all name
 * tools by the name they had then, so a merged or renamed tool keeps its old name here: one row, never a second copy.
 *
 * An old name is not listed, searched, grouped or completed. Every host looks a name up through `operationNamed`
 * (index.ts), which hands back the tool that replaced it, so an old name costs, asks and is gated as that tool.
 */

type Fields = Record<string, unknown>

export interface OldName {
  id: string
  to: string
  /** What was sent in the old shape, in the shape `to` takes. A field it does not know goes through, and is refused there by name. */
  input: (given: Fields) => Fields
  /**
   * The package version `to` first ships in, when `to` is itself a new name. The brain's guides reach the app people
   * already have too, so brain-lint refuses the new name in one until slate pins this version.
   */
  since?: string
  /** It took no project and read an id from any: a host's default project would now refuse what it answered. */
  noProject?: true
}

/** Fields under the names the new tool gives them; the rest as they are. Sent under both names, the old one stays and is refused. */
const renamed = (names: Record<string, string>) => (given: Fields): Fields =>
  Object.fromEntries(Object.entries(given).map(([field, value]) => [names[field] && !(names[field] in given) ? names[field] : field, value]))
const same = renamed({})
// Only the adapter can request a historical reply. A symbol stays out of the
// tool schema, command-line flags and JSON sent to the app.
export const oldView = Symbol('oldView')
type View = 'character' | 'environment' | 'style' | 'image' | 'batch' | 'frames'
const asView = (view: View, convert: OldName['input'] = same) => (given: Fields) => ({ ...convert(given), [oldView]: view })
export function oldViewOf(input: object): View | undefined {
  return (input as { [oldView]?: View })[oldView]
}
/** One asset, which was `id` (or `assetId`, the name most tools use), in the list the new tool takes. */
const oneAsset = ({ id, assetId = id, ...rest }: Fields): Fields => ({ ...rest, ...(assetId === undefined ? {} : { assets: [assetId] }) })
const inCategory = (categoryId: string) => (given: Fields): Fields => ({ ...given, categoryId })
// An old name is tied to its target. A call that picks only the other target must still fail.
const sameTarget = (required: string, ...others: string[]) => (given: Fields): Fields =>
  given[required] === undefined && others.some(field => given[field] !== undefined) ? { ...given, [required]: null } : given
/** The old deletes took an item of their own kind only. */
const ofKind = (kind: 'thing' | 'look', idField: string) => (given: Fields): Fields => ({ ...renamed({ [idField]: 'itemId' })(given), kind })
const BLANK_IS_ABSENT = new Set(['name', 'model', 'jobId'])

const MERGED_IN = '0.7.40'

export const OLD_NAMES: readonly OldName[] = [
  { id: 'slates_quote_draft_finish', to: 'slates_quote_drafts', input: sameTarget('assetId', 'timelineId'), since: MERGED_IN },
  { id: 'slates_quote_cut_drafts', to: 'slates_quote_drafts', input: sameTarget('timelineId', 'assetId'), since: MERGED_IN },
  { id: 'slates_finish_draft', to: 'slates_finish_drafts', input: sameTarget('assetId', 'timelineId'), since: MERGED_IN },
  { id: 'slates_finish_cut_drafts', to: 'slates_finish_drafts', input: sameTarget('timelineId', 'assetId'), since: MERGED_IN },

  { id: 'slates_get_script', to: 'slates_get_script_document', input: sameTarget('sceneId', 'storyboardId') },
  { id: 'slates_edit_script', to: 'slates_update_script_document', input: sameTarget('sceneId', 'storyboardId') },

  { id: 'slates_remove_clip', to: 'slates_remove_timeline_clips', input: sameTarget('clipId', 'startFrame', 'startSec', 'ranges'), since: MERGED_IN },
  { id: 'slates_remove_range', to: 'slates_remove_timeline_clips', input: sameTarget('startFrame', 'clipId', 'ranges'), since: MERGED_IN },
  { id: 'slates_overwrite_range', to: 'slates_remove_timeline_clips', input: sameTarget('ranges', 'clipId', 'startFrame', 'startSec'), since: MERGED_IN },

  { id: 'slates_reorder_folders', to: 'slates_reorder_dock', input: sameTarget('folderIds', 'assetIds'), since: MERGED_IN },
  { id: 'slates_reorder_pins', to: 'slates_reorder_dock', input: sameTarget('assetIds', 'folderIds'), since: MERGED_IN },
  { id: 'slates_blender_search_docs', to: 'slates_blender_docs', input: sameTarget('query', 'identifier') },
  { id: 'slates_delete_frame', to: 'slates_delete_shot', input: sameTarget('frameId', 'shotId'), since: MERGED_IN, noProject: true },

  { id: 'slates_get_asset_image', to: 'slates_look_at_assets', input: asView('image', oneAsset), since: MERGED_IN, noProject: true },
  { id: 'slates_get_assets_batch', to: 'slates_look_at_assets', input: asView('batch', renamed({ ids: 'assets' })), since: MERGED_IN, noProject: true },
  { id: 'slates_get_asset_video_frames', to: 'slates_look_at_assets', input: asView('frames', (given) => renamed({ count: 'frames' })(oneAsset(given))), since: MERGED_IN, noProject: true },

  { id: 'slates_get_ad_winners', to: 'slates_get_my_ad_results', input: same, since: MERGED_IN },
  { id: 'slates_break_down_winning_ad', to: 'slates_break_down_reference', input: (given) =>
    Object.fromEntries(Object.entries(given).filter(([field, value]) => value !== '' || !BLANK_IS_ABSENT.has(field))) },

  { id: 'slates_list_characters', to: 'slates_list_library', input: asView('character') },
  { id: 'slates_list_environments', to: 'slates_list_library', input: asView('environment') },
  { id: 'slates_list_styles', to: 'slates_list_library', input: asView('style') },
  { id: 'slates_create_character', to: 'slates_create_library_item', input: asView('character', inCategory('characters')) },
  { id: 'slates_create_environment', to: 'slates_create_library_item', input: asView('environment', inCategory('locations')) },
  { id: 'slates_create_style', to: 'slates_create_library_item', input: asView('style', inCategory('looks')) },
  // A new identity, or none, also dropped the expression sheet drawn from the old one.
  { id: 'slates_set_character_identity_asset', to: 'slates_update_library_item', noProject: true, input: asView('character', (given) =>
    ({ ...renamed({ characterId: 'itemId', assetId: 'imageAssetId' })(given), ...('assetId' in given ? { sheetAssetId: null } : {}) })) },
  { id: 'slates_update_character', to: 'slates_update_library_item', noProject: true, input: asView('character', renamed({ characterId: 'itemId' })) },
  { id: 'slates_update_environment', to: 'slates_update_library_item', noProject: true, input: asView('environment', renamed({ environmentId: 'itemId', referenceAssetId: 'imageAssetId' })) },
  { id: 'slates_update_style', to: 'slates_update_library_item', noProject: true, input: asView('style', renamed({ styleId: 'itemId' })) },
  { id: 'slates_delete_character', to: 'slates_delete_library_item', input: ofKind('thing', 'characterId') },
  { id: 'slates_delete_environment', to: 'slates_delete_library_item', input: ofKind('thing', 'environmentId') },
  { id: 'slates_delete_style', to: 'slates_delete_library_item', input: ofKind('look', 'styleId') },
]

const BY_ID = new Map(OLD_NAMES.map((old) => [old.id, old]))

export const oldName = (id: string): OldName | undefined => BY_ID.get(id)

/** The name a tool goes by now. */
export const currentName = (id: string): string => BY_ID.get(id)?.to ?? id

/** Text with every tool under the name it goes by now: a guide written for the app people have names tools this package no longer lists. */
export const withCurrentNames = (text: string): string => text.replace(/\bslates_[a-z0-9_]+/g, currentName)
