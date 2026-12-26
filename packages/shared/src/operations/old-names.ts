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
}

/** Fields under the names the new tool gives them; the rest as they are. */
const renamed = (names: Record<string, string>) => (given: Fields): Fields =>
  Object.fromEntries(Object.entries(given).map(([field, value]) => [names[field] ?? field, value]))
const same = renamed({})
/** One asset, which was `id` (or `assetId`, the name most tools use), in the list the new tool takes. */
const oneAsset = ({ id, assetId = id, ...rest }: Fields): Fields => ({ ...rest, ...(assetId === undefined ? {} : { assets: [assetId] }) })
const inCategory = (categoryId: string) => (given: Fields): Fields => ({ ...given, categoryId })

const MERGED_IN = '0.7.40'

export const OLD_NAMES: readonly OldName[] = [
  { id: 'slates_delete_frame', to: 'slates_delete_shot', input: same, since: MERGED_IN },

  { id: 'slates_get_asset_image', to: 'slates_look_at_assets', input: oneAsset, since: MERGED_IN },
  { id: 'slates_get_assets_batch', to: 'slates_look_at_assets', input: renamed({ ids: 'assets' }), since: MERGED_IN },
  { id: 'slates_get_asset_video_frames', to: 'slates_look_at_assets', input: (given) => renamed({ count: 'frames' })(oneAsset(given)), since: MERGED_IN },

  { id: 'slates_get_ad_winners', to: 'slates_get_my_ad_results', input: same, since: MERGED_IN },
  // It took a blank field as one left out, and a board name of any length.
  { id: 'slates_break_down_winning_ad', to: 'slates_break_down_reference', input: (given) => Object.fromEntries(
    Object.entries(given).filter(([, value]) => value !== '').map(([field, value]) => [field, field === 'name' && typeof value === 'string' ? value.slice(0, 80) : value])) },

  { id: 'slates_list_characters', to: 'slates_list_library', input: same },
  { id: 'slates_list_environments', to: 'slates_list_library', input: same },
  { id: 'slates_list_styles', to: 'slates_list_library', input: same },
  { id: 'slates_create_character', to: 'slates_create_library_item', input: inCategory('characters') },
  { id: 'slates_create_environment', to: 'slates_create_library_item', input: inCategory('locations') },
  { id: 'slates_create_style', to: 'slates_create_library_item', input: inCategory('looks') },
  { id: 'slates_set_character_identity_asset', to: 'slates_update_library_item', input: renamed({ characterId: 'itemId', assetId: 'imageAssetId' }) },
  { id: 'slates_update_character', to: 'slates_update_library_item', input: renamed({ characterId: 'itemId' }) },
  { id: 'slates_update_environment', to: 'slates_update_library_item', input: renamed({ environmentId: 'itemId', referenceAssetId: 'imageAssetId' }) },
  { id: 'slates_update_style', to: 'slates_update_library_item', input: renamed({ styleId: 'itemId' }) },
  { id: 'slates_delete_character', to: 'slates_delete_library_item', input: renamed({ characterId: 'itemId' }) },
  { id: 'slates_delete_environment', to: 'slates_delete_library_item', input: renamed({ environmentId: 'itemId' }) },
  { id: 'slates_delete_style', to: 'slates_delete_library_item', input: renamed({ styleId: 'itemId' }) },
]

const BY_ID = new Map(OLD_NAMES.map((old) => [old.id, old]))

export const oldName = (id: string): OldName | undefined => BY_ID.get(id)

/** The name a tool goes by now. */
export const currentName = (id: string): string => BY_ID.get(id)?.to ?? id

/** Text with every tool under the name it goes by now: a guide written for the app people have names tools this package no longer lists. */
export const withCurrentNames = (text: string): string => text.replace(/\bslates_[a-z0-9_]+/g, currentName)
