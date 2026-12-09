// Draws the Ref list: Worktrees (a tree), Local, Remote, Tags and Stashes, narrowed by one filter.
// Returns HTML; main.ts handles the clicks through the data attributes written here.
import type { GraphWorktree, RefEntry, RefList, StashEntry, WorktreeStatus } from '../src/protocol.ts'
import { t } from './i18n.ts'
import { agentDot, workspaceStatusBadge } from './graph.ts'
import { esc, labelBadges, matches, worktreeName, worktreeTree } from './logic.ts'

export type SectionKey = 'worktrees' | 'local' | 'remote' | 'tags' | 'stashes'

export type RefListView = {
  worktrees: GraphWorktree[]
  metaAvailable: boolean
  agentStatusAvailable: boolean
  refs: RefList
  statuses: WorktreeStatus[]
  /** Commits on the graph: a ref whose commit is not here is marked, and a click loads it. */
  loadedShas: ReadonlySet<string>
  /** Paths of worktrees whose HEAD is past the cap. */
  notLoadedPaths: ReadonlySet<string>
  ownerPath: string | null
  filter: string
  open: Record<SectionKey, boolean>
}

const tag = (text: string, extra = ''): string => `<span class="tagline${extra}">${esc(text)}</span>`

function worktreeItem(w: GraphWorktree, depth: number, view: RefListView, changed: number): string {
  const { agent, workspaceStatus } = labelBadges(w, view.agentStatusAvailable)
  const tags = [
    w.isMain ? tag(t('wt.main')) : '',
    w.path === view.ownerPath ? tag(t('wt.owner'), ' owner') : '',
    w.locked ? tag(t('wt.lockedTag')) : '',
    w.prunable ? tag(t('wt.prunableTag')) : '',
    w.workspaceId === null && !w.prunable ? tag(t('wt.notManagedTag')) : '',
    view.notLoadedPaths.has(w.path) ? tag(t('ref.notOnGraph')) : ''
  ].join('')
  const wip = changed > 0 ? `<span class="wipcount" title="${esc(t('wip.row', { n: changed }))}">${changed}</span>` : ''
  const tip = [worktreeName(w), w.path, w.lockedReason ?? '', w.prunableReason ?? ''].filter(Boolean).join('\n')
  // `data-sha` is empty for a worktree with no commit (bare, unborn): a click then does nothing.
  return (
    `<div class="item wt-item" style="padding-left:${10 + depth * 14}px" data-sha="${esc(w.head ?? '')}"` +
    `${w.workspaceId === null ? '' : ` data-open="${esc(w.path)}"`} title="${esc(tip)}">` +
    `${agent ? agentDot(agent) : '<span class="agent agent-none"></span>'}<span class="name">${esc(worktreeName(w))}</span>` +
    `${workspaceStatus ? workspaceStatusBadge(workspaceStatus) : ''}${tags}${wip}</div>`
  )
}

function refItem(kind: string, name: string, sha: string, view: RefListView, label = name): string {
  const off = view.loadedShas.has(sha)
  return (
    `<div class="item ref-item${off ? '' : ' not-loaded'}" data-kind="${kind}" data-sha="${esc(sha)}" title="${esc(label)}">` +
    `<span class="name">${esc(label)}</span>${off ? '' : tag(t('ref.notOnGraph'))}</div>`
  )
}

function section(key: SectionKey, title: string, count: number, body: string, view: RefListView): string {
  // A filter opens every section, so a match is never hidden in a folded one.
  const open = view.filter.trim() !== '' || view.open[key]
  return (
    `<section class="section${open ? ' is-open' : ''}"><button class="section-head" data-section="${key}" aria-expanded="${open}">` +
    `<span class="caret"></span><span>${esc(title)}</span><span class="count">${count}</span></button>` +
    `${open ? `<div class="section-body">${body || `<div class="empty">${esc(t('refs.noMatch'))}</div>`}</div>` : ''}</section>`
  )
}

const byFilter = (view: RefListView, entries: RefEntry[]): RefEntry[] => entries.filter((e) => matches(view.filter, e.name))
const stashLabel = (s: StashEntry): string => `${s.name} · ${s.message}`

/** The sections of the Ref list (the filter box is drawn once by main.ts so it keeps focus). */
export function renderRefList(view: RefListView): string {
  const changedBy = new Map(view.statuses.map((s) => [s.path, s.fileCount]))
  const tree = worktreeTree(view.worktrees, view.metaAvailable, view.filter)
  const banner = view.metaAvailable ? '' : `<div class="banner">${esc(t('refs.noOrcaData'))}</div>`
  const local = byFilter(view, view.refs.local)
  const remote = byFilter(view, view.refs.remote)
  const tags = byFilter(view, view.refs.tags)
  const stashes = view.refs.stashes.filter((s) => matches(view.filter, s.name, s.message))
  const truncated = view.refs.truncated ? `<div class="banner">${esc(t('refs.truncated'))}</div>` : ''

  return (
    section('worktrees', t('refs.worktrees'), view.worktrees.length, banner + tree.map((n) => worktreeItem(n.worktree, n.depth, view, changedBy.get(n.worktree.path) ?? 0)).join(''), view) +
    section('local', t('refs.local'), view.refs.local.length, local.map((r) => refItem('local', r.name, r.sha, view)).join(''), view) +
    section('remote', t('refs.remote'), view.refs.remote.length, remote.map((r) => refItem('remote', r.name, r.sha, view)).join(''), view) +
    section('tags', t('refs.tags'), view.refs.tags.length, tags.map((r) => refItem('tag', r.name, r.sha, view)).join(''), view) +
    section('stashes', t('refs.stashes'), view.refs.stashes.length, stashes.map((s) => refItem('stash', s.name, s.sha, view, stashLabel(s))).join(''), view) +
    truncated
  )
}
