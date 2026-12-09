/**
 * Parses the unified diff of one file into hunks with old and new line numbers, and lays those
 * hunks out as split or inline rows with the changed characters of a paired line marked. The diff
 * pane only draws what this file returns: no DOM and no `orca` global, so `orca plugin test` runs it.
 */

export type CharRange = { start: number; end: number }
export type PatchLineKind = 'ctx' | 'add' | 'del'
export type PatchLine = { kind: PatchLineKind; text: string; oldLine: number | null; newLine: number | null }
export type Hunk = { header: string; oldStart: number; newStart: number; lines: PatchLine[] }
export type InlineRow =
  | { kind: 'hunk'; text: string }
  | { kind: 'line'; line: PatchLineKind; oldLine: number | null; newLine: number | null; text: string; intra: CharRange | null }
export type SplitSide = { line: number; text: string; intra: CharRange | null }
export type SplitRow =
  | { kind: 'hunk'; text: string }
  | { kind: 'row'; left: SplitSide | null; right: SplitSide | null; changed: boolean }

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/
const INTRA_MAX_CHARS = 1000

export function parsePatch(patch: string): Hunk[] {
  const lines = patch.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  const hunks: Hunk[] = []
  let index = 0
  while (index < lines.length) {
    const header = lines[index]
    index++
    const match = HUNK_HEADER.exec(header)
    if (!match) continue
    let oldLine = Number(match[1])
    let newLine = Number(match[3])
    const hunk: Hunk = { header, oldStart: oldLine, newStart: newLine, lines: [] }
    while (index < lines.length && !lines[index].startsWith('@@')) {
      const raw = lines[index]
      index++
      if (raw.startsWith('\\')) continue
      const text = raw.slice(1)
      if (raw.startsWith('+')) hunk.lines.push({ kind: 'add', text, oldLine: null, newLine: newLine++ })
      else if (raw.startsWith('-')) hunk.lines.push({ kind: 'del', text, oldLine: oldLine++, newLine: null })
      else hunk.lines.push({ kind: 'ctx', text, oldLine: oldLine++, newLine: newLine++ })
    }
    hunks.push(hunk)
  }
  return hunks
}

export function inlineRows(hunks: readonly Hunk[]): InlineRow[] {
  const rows: InlineRow[] = []
  for (const hunk of hunks) {
    rows.push({ kind: 'hunk', text: hunk.header })
    let index = 0
    while (index < hunk.lines.length) {
      const line = hunk.lines[index]
      if (line.kind === 'ctx') {
        index++
        rows.push({ kind: 'line', line: line.kind, oldLine: line.oldLine, newLine: line.newLine, text: line.text, intra: null })
        continue
      }
      const start = index
      while (index < hunk.lines.length && hunk.lines[index].kind !== 'ctx') index++
      const run = hunk.lines.slice(start, index)
      const marks = runIntra(run)
      for (const changed of run) {
        rows.push({
          kind: 'line',
          line: changed.kind,
          oldLine: changed.oldLine,
          newLine: changed.newLine,
          text: changed.text,
          intra: marks.get(changed) ?? null
        })
      }
    }
  }
  return rows
}

export function splitRows(hunks: readonly Hunk[]): SplitRow[] {
  const rows: SplitRow[] = []
  for (const hunk of hunks) {
    rows.push({ kind: 'hunk', text: hunk.header })
    let index = 0
    while (index < hunk.lines.length) {
      const line = hunk.lines[index]
      if (line.kind === 'ctx') {
        index++
        rows.push({
          kind: 'row',
          left: { line: line.oldLine ?? 0, text: line.text, intra: null },
          right: { line: line.newLine ?? 0, text: line.text, intra: null },
          changed: false
        })
        continue
      }
      const start = index
      while (index < hunk.lines.length && hunk.lines[index].kind !== 'ctx') index++
      const run = hunk.lines.slice(start, index)
      const marks = runIntra(run)
      const deletes = run.filter((changed) => changed.kind === 'del')
      const adds = run.filter((changed) => changed.kind === 'add')
      const pairs = Math.max(deletes.length, adds.length)
      for (let pair = 0; pair < pairs; pair++) {
        const deleted = pair < deletes.length ? deletes[pair] : null
        const added = pair < adds.length ? adds[pair] : null
        rows.push({
          kind: 'row',
          left: deleted ? { line: deleted.oldLine ?? 0, text: deleted.text, intra: marks.get(deleted) ?? null } : null,
          right: added ? { line: added.newLine ?? 0, text: added.text, intra: marks.get(added) ?? null } : null,
          changed: true
        })
      }
    }
  }
  return rows
}

export function intraRanges(before: string, after: string): { left: CharRange; right: CharRange } | null {
  if (before === after) return null
  if (before.length > INTRA_MAX_CHARS || after.length > INTRA_MAX_CHARS) return null
  const shorter = Math.min(before.length, after.length)
  let prefix = 0
  while (prefix < shorter && before[prefix] === after[prefix]) prefix++
  let suffix = 0
  while (suffix < shorter - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++
  return {
    left: { start: prefix, end: before.length - suffix },
    right: { start: prefix, end: after.length - suffix }
  }
}

export function changeBlockStarts(rows: readonly SplitRow[] | readonly InlineRow[]): number[] {
  const starts: number[] = []
  let inBlock = false
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]
    const changed = row.kind === 'row' ? row.changed : row.kind === 'line' && (row.line === 'del' || row.line === 'add')
    if (changed && !inBlock) starts.push(index)
    inBlock = changed
  }
  return starts
}

function runIntra(run: readonly PatchLine[]): Map<PatchLine, CharRange> {
  const deletes = run.filter((line) => line.kind === 'del')
  const adds = run.filter((line) => line.kind === 'add')
  const marks = new Map<PatchLine, CharRange>()
  for (let pair = 0; pair < Math.min(deletes.length, adds.length); pair++) {
    const ranges = intraRanges(deletes[pair].text, adds[pair].text)
    if (!ranges) continue
    marks.set(deletes[pair], ranges.left)
    marks.set(adds[pair], ranges.right)
  }
  return marks
}
