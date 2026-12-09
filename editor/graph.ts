// Draws the commit graph table: header, WIP rows, commit rows with their lanes (SVG), Worktree labels.
// It returns HTML strings; main.ts puts them in the page and handles the clicks (event delegation on
// the data attributes written here).
import type { AgentState, GraphWorktree } from '../src/protocol.ts'
import { t } from './i18n.ts'
import {
  esc,
  labelBadges,
  refCell,
  relativeTime,
  shortSha,
  worktreeName,
  type GraphRow,
  type RefChip,
  type RowEmphasis
} from './logic.ts'

const ROW_H = 26
const LANE_W = 10
const LANE_PAD = 7
const LANE_COLORS = 10
// Lanes past this width are clipped by the cell (about 21 lines at once).
const GRAPH_MAX_PX = 220
const GRAPH_MIN_PX = 56

export type GraphView = {
  rows: GraphRow[]
  maxLanes: number
  worktrees: GraphWorktree[]
  agentStatusAvailable: boolean
  /** The tab's own worktree: its first-parent line is bold. */
  ownerPath: string | null
  ownerRows: Set<string>
  emphasis: Map<string, RowEmphasis>
  /** Worktrees whose HEAD lies past the cap. */
  notLoaded: GraphWorktree[]
  locale: string
  nowMs: number
}

const AGENT_KEY: Record<AgentState, string> = {
  working: 'agent.working',
  permission: 'agent.permission',
  done: 'agent.done',
  active: 'agent.active',
  inactive: 'agent.inactive'
}

// At least wide enough for the "Graph" header.
export const graphWidth = (maxLanes: number): number => Math.min(Math.max(LANE_PAD * 2 + maxLanes * LANE_W, GRAPH_MIN_PX), GRAPH_MAX_PX)
const laneX = (column: number): number => LANE_PAD + column * LANE_W + LANE_W / 2
const colorClass = (color: number): string => `l${color % LANE_COLORS}`

export function agentDot(state: AgentState): string {
  return `<span class="agent agent-${state}" title="${esc(t('agent.label', { state: t(AGENT_KEY[state]) }))}"></span>`
}

export function workspaceStatusBadge(status: string): string {
  const known = status === 'todo' || status === 'completed'
  return `<span class="wstatus wstatus-${known ? status : 'other'}">${esc(known ? t(`status.${status}`) : status)}</span>`
}

function worktreeTitle(w: GraphWorktree): string {
  const lines = [w.path]
  if (w.detached) lines.push(t('wt.detached'))
  if (w.locked) lines.push(t('wt.locked', { reason: w.lockedReason ?? '' }))
  if (w.prunable) lines.push(t('wt.prunable'))
  if (w.workspaceId === null) lines.push(t('wt.notManaged'))
  return lines.join('\n')
}

/** A Worktree label. Only a worktree Orca manages carries `data-open` (double-click opens it) and badges. */
export function worktreeChip(w: GraphWorktree, view: Pick<GraphView, 'agentStatusAvailable' | 'ownerPath'>, color: number | null, extraClass = ''): string {
  const { agent, workspaceStatus } = labelBadges(w, view.agentStatusAvailable)
  const lane = color === null ? 'var(--orca-muted-foreground)' : `var(--lane-${color % LANE_COLORS})`
  return (
    `<span class="chip chip-wt${w.path === view.ownerPath ? ' is-owner' : ''}${extraClass}" style="--c:${lane}"` +
    `${w.workspaceId === null ? '' : ` data-open="${esc(w.path)}"`} title="${esc(worktreeTitle(w))}">` +
    `${agent ? agentDot(agent) : ''}<span class="chip-text">${esc(worktreeName(w))}</span>` +
    `${workspaceStatus ? workspaceStatusBadge(workspaceStatus) : ''}</span>`
  )
}

function plainChip(chip: Exclude<RefChip, { kind: 'worktree' }>, extra = ''): string {
  const more = chip.kind === 'tag' && chip.more > 0 ? `<span class="more">+${chip.more}</span>` : ''
  return `<span class="chip chip-${chip.kind}${extra}" title="${esc(chip.name)}"><span class="chip-text">${esc(chip.name)}</span>${more}</span>`
}

function refsCell(row: GraphRow, view: GraphView): string {
  const color = row.lane.color
  if (row.kind === 'wip') return `<div class="refs">${worktreeChip(row.worktree, view, color, ' chip-wip')}</div>`

  const byPath = new Map(view.worktrees.map((w) => [w.path, w]))
  const { shown, hidden } = refCell(row.commit, byPath)
  const draw = (chip: RefChip, extra = ''): string => (chip.kind === 'worktree' ? worktreeChip(chip.worktree, view, color, extra) : plainChip(chip, extra))
  const more =
    hidden.length === 0
      ? ''
      : `<span class="chip chip-overflow">+${hidden.length}</span>` + hidden.map((chip) => draw(chip, ' is-extra')).join('')
  return `<div class="refs">${shown.map((chip) => draw(chip)).join('')}${more}</div>`
}

// ---------- lanes ----------

function curve(x1: number, y1: number, x2: number, y2: number): string {
  if (x1 === x2) return `M${x1} ${y1}L${x2} ${y2}`
  const mid = (y1 + y2) / 2
  return `M${x1} ${y1}C${x1} ${mid} ${x2} ${mid} ${x2} ${y2}`
}

function edge(d: string, color: number, bold: boolean, dashed: boolean): string {
  return `<path class="edge ${colorClass(color)}${bold ? ' bold' : ''}${dashed ? ' dashed' : ''}" d="${d}"/>`
}

function lanesSvg(row: GraphRow, view: GraphView): string {
  const { lane } = row
  const emphasis = view.emphasis.get(row.id)
  const mid = ROW_H / 2
  const nodeX = laneX(lane.lane)
  const parts: string[] = []

  lane.incoming.forEach((line) =>
    parts.push(edge(curve(laneX(line.lane), 0, nodeX, mid), line.color, emphasis?.incoming ?? false, line.child.startsWith('wip:')))
  )
  lane.through.forEach((line, i) =>
    parts.push(edge(curve(laneX(line.from), 0, laneX(line.to), ROW_H), line.color, emphasis?.through[i] ?? false, line.child.startsWith('wip:')))
  )
  lane.outgoing.forEach((line, i) => {
    const bold = emphasis?.outgoing[i] ?? false
    if (line.to === null) {
      const dx = i === 0 ? 0 : 5
      parts.push(`<path class="stub" d="M${nodeX} ${mid}L${nodeX + dx} ${ROW_H - 3}"><title>${esc(t('graph.parentNotLoaded', { sha: shortSha(line.parent) }))}</title></path>`)
    } else {
      parts.push(edge(curve(nodeX, mid, laneX(line.to), ROW_H), line.color, bold, row.kind === 'wip'))
    }
  })

  const owner = view.ownerRows.has(row.id)
  const merge = row.kind === 'commit' && row.commit.parents.length > 1
  const kind = row.kind === 'wip' ? ' wip' : merge ? ' merge' : ''
  parts.push(`<circle class="node ${colorClass(lane.color)}${kind}${owner ? ' owner' : ''}" cx="${nodeX}" cy="${mid}" r="${owner ? 5 : 4}"/>`)

  const width = graphWidth(view.maxLanes)
  return `<svg class="lanes" width="${width}" height="${ROW_H}" viewBox="0 0 ${width} ${ROW_H}" aria-hidden="true">${parts.join('')}</svg>`
}

// ---------- rows ----------

function rowHtml(row: GraphRow, view: GraphView): string {
  const owner = view.ownerRows.has(row.id) ? ' is-owner-lane' : ''
  if (row.kind === 'wip') {
    return (
      `<div class="row row-wip${owner}" data-id="${esc(row.id)}" data-kind="wip">` +
      `<div class="c-refs">${refsCell(row, view)}</div><div class="c-graph">${lanesSvg(row, view)}</div>` +
      `<div class="c-msg wip-msg">${esc(t('wip.row', { n: row.status.fileCount }))}</div>` +
      `<div class="c-author"></div><div class="c-date"></div><div class="c-sha"></div></div>`
    )
  }
  const { commit } = row
  const absolute = new Date(commit.time * 1000).toLocaleString(view.locale)
  return (
    `<div class="row${owner}" data-id="${esc(row.id)}" data-kind="commit">` +
    `<div class="c-refs">${refsCell(row, view)}</div><div class="c-graph">${lanesSvg(row, view)}</div>` +
    `<div class="c-msg" title="${esc(commit.subject)}">${esc(commit.subject)}</div>` +
    `<div class="c-author" title="${esc(commit.author)}">${esc(commit.author)}</div>` +
    `<div class="c-date" title="${esc(absolute)}">${esc(relativeTime(commit.time, view.nowMs, view.locale))}</div>` +
    `<div class="c-sha">${shortSha(commit.sha)}</div></div>`
  )
}

function headerHtml(): string {
  return (
    `<div class="row row-head"><div class="c-refs">${esc(t('col.refs'))}</div><div class="c-graph">${esc(t('col.graph'))}</div>` +
    `<div class="c-msg">${esc(t('col.message'))}</div><div class="c-author">${esc(t('col.author'))}</div>` +
    `<div class="c-date">${esc(t('col.date'))}</div><div class="c-sha">${esc(t('col.sha'))}</div></div>`
  )
}

/** The "not loaded" row above the graph: worktrees whose HEAD lies past the 3,000-commit cap. */
function notLoadedHtml(view: GraphView): string {
  if (view.notLoaded.length === 0) return ''
  const chips = view.notLoaded.map((w) => worktreeChip(w, view, null)).join('')
  return `<div class="not-loaded"><span>${esc(t('graph.notLoaded'))}</span><span class="not-loaded-chips">${chips}</span></div>`
}

/** The whole table. `--graph-w` is the width of the lane column. */
export function renderGraph(view: GraphView): string {
  const rows = view.rows.map((row) => rowHtml(row, view)).join('')
  return `${notLoadedHtml(view)}<div class="table" style="--graph-w:${graphWidth(view.maxLanes)}px">${headerHtml()}${rows}</div>`
}
