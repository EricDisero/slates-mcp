const STOP_WORDS = new Set('a an and are as at be by can do for from have he her him his i in into is it its me my of on or our please she that the their them these they this those to was want we were with you your slates'.split(' '))

/** Curated general domain phrase mappings for guide discovery (plain user words → Slates craft terms). */
const GUIDE_PHRASE_MAP: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b\d+[ -]seconds?\s+(?:movie|film)\b/gi, 'short story'],
  [/\b(?:subtitles?|srt|vtt)\b/gi, 'captions'],
  [/\b(?:remove\s+silences?|dead\s+air|j[- ]?cut|l[- ]?cut|split\s+edit|slow[- ]?mo|stutters?)\b/gi, 'cuts pacing trim'],
  [/\b(?:pre-?vi[sz]|grey[- ]?box|gray[- ]?box|blockout|block\s+it)\b/gi, 'previs blocking'],
  [/\b(?:a\/b\s+test|ab\s+test|split\s+test|different\s+hooks|different\s+end\s+cards?|(?:ad|hook|cta|offer|variant)\s+versions?|versions?\s+of\s+(?:the\s+|this\s+|my\s+)?(?:ad|hook|spot|commercial))\b/gi, 'variants ad'],
  [/\b(?:walk\s+and\s+talk|over\s+the\s+shoulder|eyelines?)\b/gi, 'dialogue blocking'],
  [/\b(?:luma\s+(?:key|fade)|colou?r\s+range|bright\s+parts|reveals?\s+the\s+next\s+shot)\b/gi, 'matte transitions'],
  [/\b(?:swish\s+pans?|whip\s+pans?|camera\s+swing|swung\s+the\s+camera)\b/gi, 'whip pans'],
  [/\b(?:object\s+wipes?|passes?\s+in\s+front\s+of\s+the\s+lens|walks?\s+(?:right\s+)?past\s+(?:the\s+)?(?:camera|lens)|(?:wipe|transition|mask|reveal|cut)\b[\s\S]*\bwalks?\s+(?:right\s+)?past|\bwalks?\s+(?:right\s+)?past[\s\S]*\b(?:wipe|transition|mask|reveal|cut|next\s+shot))\b/gi, 'object wipes'],
  [/\b(?:behind\s+me|(?:background|subject|selective|colou?r\s+pop|in\s+colou?r)\b[\s\S]*\bblack\s+and\s+white|\bblack\s+and\s+white[\s\S]*\b(?:background|subject|selective|colou?r\s+pop|in\s+colou?r))\b/gi, 'layered effects'],
  [/\b(?:lower\s+thirds?|end\s+cards?|kinetic\s+text|pin\s+.*logo|stuck\s+on)\b/gi, 'motion layers'],
  [/\b(?:fix\s+it|almost\s+right|without\s+changing|(?:redo|refine)\s+(?:that|this|the|my)\s+(?:take|clip|shot|frame|render|generation|image|video)|(?:take|clip|shot)\b[\s\S]*\b(?:redo|refine)|change\s+.*to\s+(?:red|blue|green|black|white))\b/gi, 'edit iterate fix refine redo'],
  [/\b(?:where\b[\s\S]*\b(?:made|saved|stored|went)|where\s+did\b[\s\S]*\bgo|(?:which|where)\b[\s\S]*\b(?:project|workspace)|can'?t\s+find|in\s+any\s+project|old\s+project|into\s+the\s+new\s+one)\b/gi, 'project organization move find'],
  [/\b(?:recognizable|(?:lock|same|consistent|identical)\b[\s\S]*\b(?:look|appearance|actor|character|face)|mascot|(?:character|face|identity|person|actor|appearance)\b[\s\S]*\bchanging|\bkeeps?\s+changing[\s\S]*\b(?:character|face|identity|person|actor|appearance))\b/gi, 'character identity consistent'],
  [/\b(?:continuous\s+shot|camera\s+never\s+cuts|precise\s+path|exact\s+crane)\b/gi, 'previs blocking one-take'],
  [/\b(?:break\s+(?:it|down)|shot\s+by\s+shot)\b/gi, 'storyboard script'],
  [/\b(?:drowning\s+out|clean\s+it\s+up|background\s+noise)\b/gi, 'cuts clean sound noise'],
  [/\b(?:ad\s+library|shopify|product\s+(?:demo|commercial)|winning\s+ads|click\s+through|ads\s+are\s+working)\b/gi, 'direct response ad product offer'],
  [/\b(?:selfie\s+style|talks?\s+to\s+the\s+camera|films?\s+themselves|recommending)\b/gi, 'ugc influencer creator ad'],
  [/\b(?:hook\s+lines?|tighten\s+.*dialogue|write\s+.*script)\b/gi, 'script craft dialogue hooks'],
  [/\b(?:film\s+noir|noir|chiaroscuro|golden\s+hour|blue\s+hour|neon[- ]lit|portrait)\b/gi, 'cinematic lighting lens grade'],
]

/** Append curated domain vocabulary for natural user briefs without losing original words. */
export function expandGuideQuery(text: string): string {
  const extras: string[] = []
  for (const [pattern, replacement] of GUIDE_PHRASE_MAP) {
    if (pattern.test(text)) extras.push(replacement)
    pattern.lastIndex = 0
  }
  return extras.length ? `${text} ${extras.join(' ')}` : text
}

/** Shared task vocabulary, without substring matches or grammatical filler. */
export function searchTerms(text: string, additionalStopWords: readonly string[] = []): string[] {
  const omitted = new Set([...STOP_WORDS, ...additionalStopWords])
  const normalize = (word: string): string => {
    if (/^movies?$/.test(word)) return 'film'
    if (/^colou?rs?$/.test(word)) return 'color'
    if (/^subtitles?$/.test(word)) return 'caption'
    if (/^animat(?:e|ed|ing|ion|ions)$/.test(word)) return 'animate'
    if (/^photograph(?:s)?$/.test(word)) return 'photo'
    if (/^(voiceover|narration)s?$/.test(word)) return 'voice'
    if (word.length > 4 && word.endsWith('ies')) return word.slice(0, -3) + 'y'
    if (word.length > 3 && word.endsWith('s') && !/(ss|us|ics)$/.test(word)) return word.slice(0, -1)
    return word
  }
  const words = text.toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]+/gu) ?? []
  // Filler is checked before and after normalizing, so "this" never survives as "thi".
  return [...new Set(words.filter(word => !omitted.has(word)).map(normalize))].filter(word => word.length > 1 && !omitted.has(word))
}
