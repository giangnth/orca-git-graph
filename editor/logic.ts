// The Graph tab's decisions, with no DOM and no `orca` global, so `orca plugin test` can run them.
// The drawing code in graph.ts, ref-list.ts and detail.ts only turns these results into HTML.
import { workspaceStatusToShow } from '../src/protocol.ts'
import type { AgentState, CommitPage, ExtraTipState, GraphCommit, GraphWorktree, WorktreeStatus } from '../src/protocol.ts'
import { assignLanes, type LaneCommit, type LaneRow } from '../src/lanes.ts'

// ---------- text ----------

/** Makes `text` safe to put in HTML, in element text and in a double-quoted attribute. */
export function esc(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

export const shortSha = (sha: string): string => sha.slice(0, 8)

const MINUTE = 60
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * DAY],
  ['month', 30 * DAY],
  ['week', 7 * DAY],
  ['day', DAY],
  ['hour', HOUR],
  ['minute', MINUTE]
]
const formats = new Map<string, Intl.RelativeTimeFormat>()

/** "2 hours ago" in `locale`. The unit is rounded down, so 59 minutes never reads as 1 hour. */
export function relativeTime(unixSeconds: number, nowMs: number, locale: string): string {
  let format = formats.get(locale)
  if (!format) formats.set(locale, (format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })))
  const age = Math.max(0, Math.floor(nowMs / 1000 - unixSeconds)) // a time in the future reads as now
  for (const [unit, size] of UNITS) if (age >= size) return format.format(-Math.floor(age / size), unit)
  return format.format(-age, 'second')
}

/** The pane asks for the file letter of a status code: `??` is `?`, the index letter wins. */
export function statusLetter(code: string): string {
  return code[0] !== ' ' ? code[0] : code[1]
}

// ---------- worktrees ----------

/** What a Worktree label shows next to its name. A worktree Orca does not manage shows nothing. */
export function labelBadges(worktree: GraphWorktree, agentStatusAvailable: boolean): { agent: AgentState | null; workspaceStatus: string | null } {
  if (worktree.workspaceId === null) return { agent: null, workspaceStatus: null }
  return {
    agent: agentStatusAvailable ? worktree.agentStatus : null,
    workspaceStatus: workspaceStatusToShow(worktree.workspaceStatus)
  }
}

const folderName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path

/** The branch, or the folder name when no branch is checked out. */
export const worktreeName = (worktree: GraphWorktree): string => worktree.branch ?? folderName(worktree.path)

/** True when `query` (ignoring case and surrounding spaces) is inside any of `texts`. An empty query matches. */
export function matches(query: string, ...texts: string[]): boolean {
  const needle = query.trim().toLowerCase()
  return needle === '' || texts.some((text) => text.toLowerCase().includes(needle))
}

export type TreeNode = { worktree: GraphWorktree; depth: number }

/**
 * The Worktrees section of the Ref list: each worktree under the one Orca says it came from. Main
 * comes first, the other roots and the children by name. Without Orca data the list is flat. A
 * `query` keeps the matches and the parents above them. A parent loop cannot hide a worktree.
 */
export function worktreeTree(worktrees: GraphWorktree[], metaAvailable: boolean, query: string): TreeNode[] {
  const byPath = new Map(worktrees.map((w) => [w.path, w]))
  const parentOf = (w: GraphWorktree): GraphWorktree | undefined =>
    metaAvailable && w.parentPath !== null && w.parentPath !== w.path ? byPath.get(w.parentPath) : undefined
  const byName = (a: GraphWorktree, b: GraphWorktree): number => Number(b.isMain) - Number(a.isMain) || worktreeName(a).localeCompare(worktreeName(b))

  const children = new Map<string, GraphWorktree[]>()
  for (const w of worktrees) {
    const parent = parentOf(w)
    if (parent) children.set(parent.path, [...(children.get(parent.path) ?? []), w])
  }
  const roots = worktrees.filter((w) => !parentOf(w)).sort(byName)

  const visited = new Set<string>()
  const walk = (w: GraphWorktree, depth: number): TreeNode[] => {
    visited.add(w.path)
    const below = (children.get(w.path) ?? []).sort(byName).filter((c) => !visited.has(c.path)).flatMap((c) => walk(c, depth + 1))
    const self = matches(query, worktreeName(w), folderName(w.path))
    return self || below.length > 0 ? [{ worktree: w, depth }, ...below] : []
  }
  const nodes = roots.flatMap((w) => walk(w, 0))
  // Worktrees that only a parent loop leads to are not under any root: list them as roots.
  for (const w of worktrees.filter((x) => !visited.has(x.path)).sort(byName)) if (!visited.has(w.path)) nodes.push(...walk(w, 0))
  return nodes
}

// ---------- the ref cell of a commit row ----------

export type RefChip =
  | { kind: 'worktree'; worktree: GraphWorktree }
  | { kind: 'local' | 'remote'; name: string }
  | { kind: 'tag'; name: string; more: number }

/** Chips in a ref cell before the rest go behind "+N" (the cell shows them all on hover). */
const CELL_SLOTS = 2

/**
 * The chips of one commit: its Worktree labels, then local branches, remote branches and one tag
 * chip (the first tag, with how many more tags there are). A local branch that a label on the same
 * commit already names is left out.
 */
export function refCell(commit: GraphCommit, worktrees: Map<string, GraphWorktree>, slots = CELL_SLOTS): { shown: RefChip[]; hidden: RefChip[] } {
  const labels = commit.worktrees.flatMap((path) => (worktrees.has(path) ? [worktrees.get(path)!] : []))
  const named = new Set(labels.map((w) => w.branch))
  const tags = commit.refs.filter((r) => r.kind === 'tag')
  const chips: RefChip[] = [
    ...labels.map((worktree): RefChip => ({ kind: 'worktree', worktree })),
    ...commit.refs.filter((r) => r.kind === 'local' && !named.has(r.name)).map((r): RefChip => ({ kind: 'local', name: r.name })),
    ...commit.refs.filter((r) => r.kind === 'remote').map((r): RefChip => ({ kind: 'remote', name: r.name })),
    ...(tags.length > 0 ? [{ kind: 'tag', name: tags[0].name, more: tags.length - 1 } as RefChip] : [])
  ]
  return { shown: chips.slice(0, slots), hidden: chips.slice(slots) }
}

// ---------- rows ----------

export type GraphRow =
  | { kind: 'commit'; id: string; commit: GraphCommit; lane: LaneRow }
  | { kind: 'wip'; id: string; worktree: GraphWorktree; status: WorktreeStatus; lane: LaneRow }

export const wipId = (path: string): string => `wip:${path}`

/**
 * One row per loaded commit, plus a WIP row right above the HEAD commit of each worktree that has
 * uncommitted files. A WIP row is laid out like a commit whose only parent is that HEAD, so it
 * lands in the HEAD's lane. A worktree whose HEAD is not loaded has no lane and no WIP row.
 */
export function buildRows(
  commits: GraphCommit[],
  worktrees: GraphWorktree[],
  statuses: WorktreeStatus[]
): { rows: GraphRow[]; maxLanes: number } {
  const byPath = new Map(worktrees.map((w) => [w.path, w]))
  const changed = new Map(statuses.filter((s) => s.fileCount > 0 && !s.failed).map((s) => [s.path, s]))

  const order: { lane: LaneCommit; make: (lane: LaneRow) => GraphRow }[] = []
  for (const commit of commits) {
    for (const path of commit.worktrees) {
      const worktree = byPath.get(path)
      const status = changed.get(path)
      if (!worktree || !status) continue
      order.push({
        lane: { sha: wipId(path), parents: [commit.sha] },
        make: (lane) => ({ kind: 'wip', id: wipId(path), worktree, status, lane })
      })
    }
    order.push({ lane: { sha: commit.sha, parents: commit.parents }, make: (lane) => ({ kind: 'commit', id: commit.sha, commit, lane }) })
  }

  const { rows: lanes } = assignLanes(order.map((o) => o.lane), undefined, { complete: true })
  const rows = order.map((o, i) => o.make(lanes[i]))
  return { rows, maxLanes: Math.max(1, ...lanes.map((l) => l.width)) }
}

/** The first-parent line of one worktree, as row ids and as `child>parent` edge keys. */
export function ownerChain(rows: GraphRow[], ownerPath: string): { rows: Set<string>; edges: Set<string> } {
  const byId = new Map(rows.map((r) => [r.id, r]))
  const chain = { rows: new Set<string>(), edges: new Set<string>() }
  let row: GraphRow | undefined = byId.get(wipId(ownerPath)) ?? rows.find((r) => r.kind === 'commit' && r.commit.worktrees.includes(ownerPath))
  while (row && !chain.rows.has(row.id)) {
    chain.rows.add(row.id)
    const parent: string | undefined = row.lane.outgoing[0]?.parent
    if (parent !== undefined && byId.has(parent)) chain.edges.add(`${row.id}>${parent}`)
    row = parent === undefined ? undefined : byId.get(parent)
  }
  return chain
}

// ---------- loading ----------

/**
 * Ask for the next page while a worktree HEAD or an extra tip is still missing, unless the cap is
 * reached or the page came back empty (nothing more to read).
 */
export function shouldLoadMore(page: CommitPage): boolean {
  if (page.capReached || page.commits.length === 0) return false
  return page.missingWorktrees.length > 0 || page.extraTips.some((tip) => tip.state === 'pending')
}

/**
 * What a click on a ref (a branch, tag, stash or worktree) does: `scroll` when its commit is
 * loaded; `add-tip` when it is not and was never asked for; `beyond-cap` when it was asked for and
 * still did not load, which means it lies past the cap.
 */
export function refClickPlan(sha: string, loaded: ReadonlySet<string>, tips: readonly ExtraTipState[]): 'scroll' | 'add-tip' | 'beyond-cap' {
  if (loaded.has(sha)) return 'scroll'
  return tips.some((tip) => tip.sha === sha) ? 'beyond-cap' : 'add-tip'
}

export type WatchState = { fingerprint: string; statuses: WorktreeStatus[] }

/**
 * What a 10 s tick does with a fresh `graph.status` answer: `reload` when there is no snapshot yet
 * or the refs and worktrees moved, `status` when only the uncommitted files moved, `none` otherwise.
 */
export function refreshPlan(current: WatchState | null, next: WatchState): 'reload' | 'status' | 'none' {
  if (current === null || current.fingerprint !== next.fingerprint) return 'reload'
  return JSON.stringify(current.statuses) === JSON.stringify(next.statuses) ? 'none' : 'status'
}

/** Whether a tick may start: the tab must be visible, no load may run, and the last tick must have returned. */
export function tickPlan({ visible, loading, inFlight }: { visible: boolean; loading: boolean; inFlight: boolean }): 'run' | 'skip' {
  return visible && !loading && !inFlight ? 'run' : 'skip'
}

/**
 * Whether a WIP selection survives a new status map. The worktree is kept while it still has
 * uncommitted files, and also while its `git status` failed: a transient failure must not close the
 * diff the person is reading. A worktree that became clean drops the selection and its row.
 */
export function wipSelected(statuses: WorktreeStatus[], path: string): boolean {
  return statuses.some((s) => s.path === path && (s.fileCount > 0 || s.failed))
}

export type RowEmphasis = {
  /** The line that ends at this row's node is part of the owner line. */
  incoming: boolean
  /** One flag per `lane.through` entry. */
  through: boolean[]
  /** One flag per `lane.outgoing` entry. */
  outgoing: boolean[]
}

/**
 * Which line segments of each row belong to the owner line. A line is bold from the row where an
 * owner-chain edge starts it until the parent it leads to, however many rows it passes.
 */
export function laneEmphasis(rows: GraphRow[], chain: { edges: Set<string> }): Map<string, RowEmphasis> {
  const boldTo = new Set<string>() // parents that a bold line is on its way to
  const out = new Map<string, RowEmphasis>()
  for (const row of rows) {
    const outgoing = row.lane.outgoing.map((o) => chain.edges.has(`${row.id}>${o.parent}`))
    out.set(row.id, { incoming: boldTo.has(row.id), through: row.lane.through.map((t) => boldTo.has(t.parent)), outgoing })
    boldTo.delete(row.id)
    row.lane.outgoing.forEach((o, i) => outgoing[i] && boldTo.add(o.parent))
  }
  return out
}
