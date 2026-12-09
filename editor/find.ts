export type FindMatch = { start: number; end: number }

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function matchOffsets(text: string, term: string, wholeWord: boolean): FindMatch[] {
  if (term === '') return []
  const pattern = wholeWord
    ? new RegExp(`(?<![\\p{L}\\p{N}_$])${escapeRegExp(term)}(?![\\p{L}\\p{N}_$])`, 'giu')
    : new RegExp(escapeRegExp(term), 'gi')
  const matches: FindMatch[] = []
  for (const match of text.matchAll(pattern)) {
    if (match.index === undefined) continue
    const start = match.index
    const end = start + match[0].length
    if (end <= start) continue
    matches.push({ start, end })
  }
  return matches
}
