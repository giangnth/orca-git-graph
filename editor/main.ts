// The Graph tab. It finds its worktree once, asks the worker for the data (`src/protocol.ts`) and
// draws it with graph.ts, ref-list.ts, detail.ts and diff-view.ts. The decisions live in logic.ts
// and load.ts; this file only keeps the state, draws, and turns clicks into those calls.
import type { CommitDetail, DiffMode, DiffSource, FileDiff, GraphWorktree, WorktreeStatus } from '../src/protocol.ts'
import { renderDetail, type DetailView } from './detail.ts'
import {
  diffBlockCount,
  renderDiffPane as diffPaneHtml,
  type DiffPaneState,
  type DiffViewMode,
  type OpenFailure
} from './diff-view.ts'
import { graphWidth, renderGraph, type GraphView } from './graph.ts'
import { initI18n, t } from './i18n.ts'
import { loadSnapshot, revealRef, type Ask, type Snapshot } from './load.ts'
import { buildRows, esc, laneEmphasis, ownerChain, refreshPlan, tickPlan, wipId, wipSelected, worktreeName } from './logic.ts'
import { renderRefList, type SectionKey } from './ref-list.ts'
import { readView, writeView, type SavedView, type StorageLike } from './view-state.ts'

type Selection = { kind: 'commit'; sha: string } | { kind: 'wip'; path: string }

type DiffPane = {
  source: DiffSource
  path: string
  oldPath: string | null
  state: DiffPaneState
  /** Index of the change block the arrows jump to; -1 when the patch has none. */
  block: number
  blockCount: number
  openFailure: OpenFailure | null
}

const ask = ((name: string, input: unknown) => orca.plugin.request(name as never, input as never)) as unknown as Ask
const message = (error: unknown): string => (error instanceof Error ? error.message : String((error as { message?: unknown })?.message ?? error))
const TICK_MS = 10_000

// ---------- state ----------

const state = {
  locale: 'en',
  /** The workspace this tab belongs to, read once at load. */
  ownerId: '',
  snapshot: null as Snapshot | null,
  loading: false,
  error: null as string | null,
  notice: null as string | null,
  selection: null as Selection | null,
  detail: null as CommitDetail | null,
  detailError: null as string | null,
  file: null as string | null,
  diffPane: null as DiffPane | null,
  diffMode: 'split' as DiffViewMode,
  diffScope: 'file' as DiffMode,
  filter: '',
  open: { worktrees: true, local: false, remote: false, tags: false, stashes: false } as Record<SectionKey, boolean>
}
let loadToken = 0
let selectToken = 0
let diffToken = 0
let tickInFlight = false
let diffScroll = { graph: 0, refs: 0 }
let paintedDiffKey = ''
let viewReady = false
let saveTimer = 0
const storage: StorageLike | null = (() => {
  try {
    return window.localStorage
  } catch {
    return null
  }
})()
const detailCache = new Map<string, CommitDetail>()
const diffCache = new Map<string, FileDiff>()

// ---------- page ----------

const $ = (id: string): HTMLElement => document.getElementById(id)!

function skeleton(): void {
  const root = document.getElementById('root') ?? document.body
  root.innerHTML =
    '<div class="app"><header class="toolbar" id="toolbar"></header>' +
    `<aside class="reflist"><input id="filter" class="filter" type="search" placeholder="${esc(t('refs.filter'))}" autocomplete="off">` +
    '<div class="reflist-body" id="refs"></div></aside>' +
    '<main class="graph"><div class="graph-scroll" id="graph"></div></main>' +
    '<section class="detail-pane" id="detail"></section>' +
    '<section class="diff-pane" id="diff-pane"></section></div>'
}

function loadStyles(): Promise<void> {
  return new Promise((resolve) => {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = new URL('./style.css', import.meta.url).href
    link.onload = () => resolve()
    link.onerror = () => {
      console.error('Worktree Graph: editor/style.css did not load')
      resolve()
    }
    document.head.append(link)
  })
}

// ---------- derived data ----------

type Derived = {
  view: GraphView
  loadedShas: Set<string>
  worktrees: GraphWorktree[]
  ownerPath: string | null
}

function derive(snapshot: Snapshot): Derived {
  const worktrees = snapshot.worktrees.worktrees
  const ownerPath = worktrees.find((w) => w.workspaceId === state.ownerId)?.path ?? null
  const { rows, maxLanes } = buildRows(snapshot.commits, worktrees, snapshot.statuses)
  const chain = ownerPath === null ? { rows: new Set<string>(), edges: new Set<string>() } : ownerChain(rows, ownerPath)
  const missing = new Set(snapshot.missingWorktrees)
  const view: GraphView = {
    rows,
    maxLanes,
    worktrees,
    agentStatusAvailable: snapshot.worktrees.agentStatusAvailable,
    ownerPath,
    ownerRows: chain.rows,
    emphasis: laneEmphasis(rows, chain),
    notLoaded: worktrees.filter((w) => missing.has(w.path)),
    locale: state.locale,
    nowMs: Date.now()
  }
  return { view, loadedShas: new Set(snapshot.commits.map((c) => c.sha)), worktrees, ownerPath }
}

let derived: Derived | null = null

// ---------- drawing ----------

function renderToolbar(): void {
  const owner = derived?.ownerPath ? worktreeName(derived.worktrees.find((w) => w.path === derived!.ownerPath)!) : null
  const snapshot = state.snapshot
  const bits: string[] = []
  if (owner) bits.push(`<span class="muted">${esc(t('toolbar.owner', { name: owner }))}</span>`)
  if (snapshot) bits.push(`<span class="muted">${esc(t('toolbar.loaded', { n: snapshot.commits.length }))}</span>`)
  if (snapshot?.capReached) bits.push(`<span class="pill">${esc(t('toolbar.capReached'))}</span>`)
  if (snapshot?.refsTruncated) bits.push(`<span class="pill">${esc(t('toolbar.refsTruncated'))}</span>`)
  const failed = snapshot?.statuses.filter((s) => s.failed).length ?? 0
  if (failed > 0) bits.push(`<span class="pill warn">${esc(t('toolbar.statusFailed', { n: failed }))}</span>`)
  if (state.notice) bits.push(`<span class="pill warn" role="status">${esc(state.notice)}</span>`)
  $('toolbar').innerHTML =
    `<strong>${esc(t('app.title'))}</strong>${bits.join('')}<span class="spacer"></span>` +
    `<button class="btn" id="refresh"${state.loading ? ' disabled' : ''}>${esc(state.loading ? t('toolbar.loading') : t('toolbar.refresh'))}</button>`
}

function renderRefs(): void {
  const snapshot = state.snapshot
  if (!snapshot || !derived) {
    $('refs').innerHTML = ''
    return
  }
  const scroll = $('refs').scrollTop
  $('refs').innerHTML = renderRefList({
    worktrees: snapshot.worktrees.worktrees,
    metaAvailable: snapshot.worktrees.metaAvailable,
    agentStatusAvailable: snapshot.worktrees.agentStatusAvailable,
    refs: snapshot.refs,
    statuses: snapshot.statuses,
    loadedShas: derived.loadedShas,
    notLoadedPaths: new Set(snapshot.missingWorktrees),
    ownerPath: derived.ownerPath,
    filter: state.filter,
    open: state.open
  })
  $('refs').scrollTop = scroll
}

function renderGraphPane(): void {
  const pane = $('graph')
  if (state.error) {
    pane.innerHTML = `<div class="detail-empty error">${esc(t('error.load', { message: state.error }))}</div>`
    return
  }
  if (!derived) {
    pane.innerHTML = `<div class="detail-empty">${esc(t('graph.loading'))}</div>`
    return
  }
  const scroll = pane.scrollTop
  pane.innerHTML = renderGraph(derived.view)
  pane.scrollTop = scroll
  highlightSelection()
}

function highlightSelection(): void {
  document.querySelectorAll('#graph .row.is-selected').forEach((el) => el.classList.remove('is-selected'))
  if (!state.selection) return
  const id = state.selection.kind === 'commit' ? state.selection.sha : wipId(state.selection.path)
  for (const el of document.querySelectorAll<HTMLElement>('#graph .row[data-id]')) if (el.dataset.id === id) el.classList.add('is-selected')
}

function scrollToSelection(): void {
  document.querySelector('#graph .row.is-selected')?.scrollIntoView({ block: 'center' })
}

function detailView(): DetailView {
  const selection = state.selection
  const snapshot = state.snapshot
  if (!selection || !snapshot || !derived) return { kind: 'empty' }
  if (selection.kind === 'wip') {
    const worktree = derived.worktrees.find((w) => w.path === selection.path)
    const status = snapshot.statuses.find((s) => s.path === selection.path)
    return worktree && status ? { kind: 'wip', worktree, status, file: state.file, chipView: derived.view } : { kind: 'empty' }
  }
  if (state.detailError) return { kind: 'error', message: state.detailError }
  if (!state.detail || state.detail.sha !== selection.sha) return { kind: 'loading' }
  return { kind: 'commit', detail: state.detail, loadedShas: derived.loadedShas, file: state.file, locale: state.locale, nowMs: Date.now() }
}

function renderDetailPane(): void {
  const pane = $('detail')
  const scroll = pane.scrollTop
  pane.innerHTML = renderDetail(detailView())
  pane.scrollTop = scroll
}

function diffPaneKey(pane: DiffPane): string {
  const from = pane.source.kind === 'commit' ? `commit\0${pane.source.sha}` : `worktree\0${pane.source.path}`
  return `${from}\0${pane.path}\0${pane.oldPath ?? ''}`
}

function paintDiff(): void {
  const host = $('diff-pane')
  const pane = state.diffPane
  const body = document.getElementById('diff-body')
  const key = pane ? diffPaneKey(pane) : ''
  const scroll = body && key !== '' && paintedDiffKey === key ? body.scrollTop : 0
  if (!pane) {
    host.innerHTML = ''
    document.querySelector('.app')?.classList.remove('diff-open')
    paintedDiffKey = ''
    return
  }
  document.querySelector('.app')?.classList.add('diff-open')
  host.innerHTML = diffPaneHtml({
    path: pane.path,
    oldPath: pane.oldPath,
    mode: state.diffMode,
    scope: state.diffScope,
    state: pane.state,
    block: pane.block,
    blockCount: pane.blockCount,
    openFailure: pane.openFailure
  })
  const next = document.getElementById('diff-body')
  if (next) next.scrollTop = scroll
  paintedDiffKey = key
  scheduleSave()
}

function currentView(): SavedView {
  return {
    v: 1,
    graph: $('graph').scrollTop,
    refs: $('refs').scrollTop,
    detail: $('detail').scrollTop,
    diff: document.getElementById('diff-body')?.scrollTop ?? 0,
    mode: state.diffMode,
    scope: state.diffScope,
    selection: state.selection,
    file: state.diffPane ? { source: state.diffPane.source, path: state.diffPane.path, oldPath: state.diffPane.oldPath ?? '' } : null
  }
}

function saveView(): void {
  if (!viewReady || !state.ownerId || storage === null) return
  writeView(storage, state.ownerId, currentView())
}

function scheduleSave(): void {
  if (!viewReady) return
  clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => {
    saveTimer = 0
    saveView()
  }, 200)
}

function closeDiff(): void {
  if (!state.diffPane) return
  const scroll = diffScroll
  state.diffPane = null
  state.file = null
  paintDiff()
  renderDetailPane()
  $('graph').scrollTop = scroll.graph
  $('refs').scrollTop = scroll.refs
  scheduleSave()
}

async function restoreView(): Promise<void> {
  const saved = storage === null ? null : readView(storage, state.ownerId)
  if (saved) {
    state.diffMode = saved.mode
    state.diffScope = saved.scope
    if (saved.selection?.kind === 'commit' && derived?.loadedShas.has(saved.selection.sha)) {
      await selectCommit(saved.selection.sha)
    } else if (saved.selection?.kind === 'wip' && state.snapshot && wipSelected(state.snapshot.statuses, saved.selection.path)) {
      selectWip(saved.selection.path)
    }
    const selection = state.selection
    const file = saved.file
    if (selection && file) {
      const same =
        selection.kind === 'commit'
          ? file.source.kind === 'commit' && file.source.sha === selection.sha
          : file.source.kind === 'worktree' && file.source.path === selection.path
      if (same) {
        state.file = file.path
        await showDiff(file.source, file.path, file.oldPath)
      }
    }
    $('graph').scrollTop = saved.graph
    $('refs').scrollTop = saved.refs
    $('detail').scrollTop = saved.detail
    const body = document.getElementById('diff-body')
    if (body) body.scrollTop = saved.diff
    diffScroll = { graph: saved.graph, refs: saved.refs }
  }
  viewReady = true
}

/** A reload evicted the worktree diffs: fetch the open one again so the pane never shows stale disk state. */
function refreshOpenWorktreeDiff(): void {
  const pane = state.diffPane
  if (!pane) return
  const source = pane.source
  if (source.kind !== 'worktree') return
  const path = source.path
  if (state.snapshot?.statuses.some((s) => s.path === path && s.failed)) return
  void showDiff(source, pane.path, pane.oldPath ?? '')
}

function renderAll(): void {
  document.documentElement.style.setProperty('--graph-w', `${graphWidth(derived?.view.maxLanes ?? 1)}px`)
  renderToolbar()
  renderRefs()
  renderGraphPane()
  renderDetailPane()
  paintDiff()
}

// ---------- actions ----------

function apply(snapshot: Snapshot): void {
  state.snapshot = snapshot
  derived = derive(snapshot)
  const selection = state.selection
  if (selection?.kind === 'commit' && !derived.loadedShas.has(selection.sha)) clearSelection()
  if (selection?.kind === 'wip' && !wipSelected(snapshot.statuses, selection.path)) clearSelection()
}

function clearSelection(): void {
  state.selection = null
  state.detail = null
  state.file = null
  closeDiff()
}

/**
 * Applies a tick that found only uncommitted-file changes: new WIP rows and counts, no commit walk.
 * A worktree whose `git status` failed keeps its selection and diff; one that became clean drops them.
 */
function applyStatuses(statuses: WorktreeStatus[], fingerprint: string): void {
  const snapshot = state.snapshot
  if (!snapshot) return
  snapshot.statuses = statuses
  snapshot.fingerprint = fingerprint
  state.error = null
  derived = derive(snapshot)
  const selection = state.selection
  if (selection?.kind === 'wip' && !wipSelected(statuses, selection.path)) clearSelection()
  evictWorktreeDiffs()
  renderAll()
  refreshOpenWorktreeDiff()
}

/** Checks git every 10 s; a failed check leaves the tab alone and the Refresh button reports the error. */
async function tick(): Promise<void> {
  if (tickPlan({ visible: document.visibilityState === 'visible', loading: state.loading, inFlight: tickInFlight }) === 'skip') return
  const token = loadToken
  if (!state.snapshot || state.error) {
    await reload()
    return
  }
  tickInFlight = true
  try {
    const answer = await ask('graph.status', { workspaceId: state.ownerId })
    if (token !== loadToken || !state.snapshot) return
    const plan = refreshPlan(state.snapshot, answer)
    if (plan === 'reload') await reload()
    else if (plan === 'status') applyStatuses(answer.statuses, answer.fingerprint)
  } catch {
    return
  } finally {
    tickInFlight = false
  }
}

/** Loads everything again. The extra tips the person added are kept. */
async function reload(): Promise<void> {
  const token = ++loadToken
  evictWorktreeDiffs()
  state.loading = true
  state.notice = null
  renderToolbar()
  try {
    const snapshot = await loadSnapshot(ask, state.ownerId, state.snapshot?.extraTips ?? [])
    if (token !== loadToken) return
    state.error = null
    apply(snapshot)
    refreshOpenWorktreeDiff()
  } catch (error) {
    if (token !== loadToken) return
    state.error = message(error)
  } finally {
    if (token === loadToken) state.loading = false
  }
  renderAll()
}

async function selectCommit(sha: string): Promise<void> {
  const token = ++selectToken
  closeDiff()
  state.selection = { kind: 'commit', sha }
  state.detailError = null
  state.file = null
  state.detail = detailCache.get(sha) ?? null
  highlightSelection()
  renderDetailPane()
  scheduleSave()
  if (state.detail) return
  try {
    const detail = await ask('graph.commit', { workspaceId: state.ownerId, sha })
    detailCache.set(sha, detail)
    if (token !== selectToken) return
    state.detail = detail
  } catch (error) {
    if (token !== selectToken) return
    state.detailError = message(error)
  }
  renderDetailPane()
}

function selectWip(path: string): void {
  ++selectToken
  closeDiff()
  state.selection = { kind: 'wip', path }
  state.detail = null
  state.detailError = null
  state.file = null
  highlightSelection()
  renderDetailPane()
  scheduleSave()
}

function selectFile(source: DiffSource, path: string, oldPath: string): void {
  state.file = path
  void showDiff(source, path, oldPath)
}

async function showDiff(source: DiffSource, path: string, oldPath: string): Promise<void> {
  const token = ++diffToken
  const key = diffKey(source, path, oldPath, state.diffScope)
  const cached = diffCache.get(key)
  const blockCount = cached ? diffBlockCount(cached, state.diffMode) : 0
  const hadPane = state.diffPane !== null
  state.diffPane = {
    source,
    path,
    oldPath: oldPath || null,
    state: cached ? { state: 'ready', diff: cached } : { state: 'loading' },
    block: blockCount > 0 ? 0 : -1,
    blockCount,
    openFailure: null
  }
  if (!hadPane) diffScroll = { graph: $('graph').scrollTop, refs: $('refs').scrollTop }
  paintDiff()
  renderDetailPane()
  if (cached) return
  try {
    const diff = await ask('graph.diff', { workspaceId: state.ownerId, source, path, oldPath: oldPath || null, mode: state.diffScope })
    if (token !== diffToken || !state.diffPane) return
    const pane = state.diffPane
    if (pane.path !== path || (pane.oldPath ?? '') !== oldPath) return
    diffCache.set(key, diff)
    const blocks = diffBlockCount(diff, state.diffMode)
    pane.state = { state: 'ready', diff }
    pane.blockCount = blocks
    pane.block = blocks > 0 ? 0 : -1
  } catch (error) {
    if (token !== diffToken || !state.diffPane) return
    state.diffPane.state = { state: 'error', message: message(error) }
  }
  paintDiff()
}

function diffKey(source: DiffSource, path: string, oldPath: string, scope: DiffMode): string {
  const from = source.kind === 'commit' ? `commit\0${source.sha}` : `worktree\0${source.path}`
  return `${from}\0${path}\0${oldPath}\0${scope}`
}

function evictWorktreeDiffs(): void {
  for (const key of diffCache.keys()) if (key.startsWith('worktree\0')) diffCache.delete(key)
}

function setDiffMode(mode: DiffViewMode): void {
  if (state.diffMode === mode) return
  state.diffMode = mode
  const pane = state.diffPane
  if (pane?.state.state === 'ready') {
    pane.blockCount = diffBlockCount(pane.state.diff, mode)
    pane.block = pane.blockCount > 0 ? Math.min(Math.max(pane.block, 0), pane.blockCount - 1) : -1
  }
  paintDiff()
}

function setDiffScope(scope: DiffMode): void {
  if (state.diffScope === scope) return
  state.diffScope = scope
  const pane = state.diffPane
  if (pane) void showDiff(pane.source, pane.path, pane.oldPath ?? '')
}

function moveBlock(delta: number): void {
  const pane = state.diffPane
  if (!pane) return
  const block = pane.block + delta
  if (block < 0 || block >= pane.blockCount) return
  pane.block = block
  paintDiff()
  document.querySelector(`#diff-body [data-block="${block}"]`)?.scrollIntoView({ block: 'center' })
}

async function openViewedFile(): Promise<void> {
  const pane = state.diffPane
  if (!pane || pane.state.state !== 'ready' || !pane.state.diff.openable) return
  try {
    const answer = await ask('graph.openFile', { workspaceId: state.ownerId, path: pane.path })
    if (state.diffPane !== pane) return
    pane.openFailure = answer.opened ? null : answer.reason
  } catch {
    if (state.diffPane !== pane) return
    pane.openFailure = 'unavailable'
  }
  paintDiff()
}

/** A click on a ref or a worktree in the Ref list: scroll to its commit, loading it first if needed. */
async function goToCommit(sha: string): Promise<void> {
  const snapshot = state.snapshot
  if (!snapshot || sha === '') return
  state.notice = null
  const token = ++loadToken
  state.loading = true
  renderToolbar()
  try {
    const result = await revealRef(ask, state.ownerId, snapshot, sha)
    if (token !== loadToken) return
    if (result.snapshot !== snapshot) apply(result.snapshot)
    if (result.outcome === 'beyond-cap') state.notice = t('notice.beyondCap')
    state.loading = false
    renderAll()
    if (result.outcome === 'found') {
      await selectCommit(sha)
      scrollToSelection()
    }
  } catch (error) {
    if (token !== loadToken) return
    state.loading = false
    state.notice = t('notice.refFailed', { message: message(error) })
    renderToolbar()
  }
}

async function openWorktree(path: string): Promise<void> {
  try {
    const answer = await ask('worktree.open', { path })
    state.notice = answer.opened ? null : t('notice.notManaged')
  } catch (error) {
    state.notice = t('notice.openFailed', { message: message(error) })
  }
  renderToolbar()
}

// ---------- events ----------

function wire(): void {
  $('toolbar').addEventListener('click', (event) => {
    if ((event.target as HTMLElement).closest('#refresh')) void reload()
  })
  $('filter').addEventListener('input', (event) => {
    state.filter = (event.target as HTMLInputElement).value
    renderRefs()
  })
  for (const id of ['graph', 'refs', 'detail']) $(id).addEventListener('scroll', scheduleSave, { passive: true })
  $('diff-pane').addEventListener('scroll', scheduleSave, { capture: true, passive: true })

  $('graph').addEventListener('click', (event) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('.row[data-id]')
    if (!row?.dataset.id) return
    state.notice = null
    if (row.dataset.kind === 'wip') selectWip(row.dataset.id.slice('wip:'.length))
    else void selectCommit(row.dataset.id)
    renderToolbar()
  })
  $('graph').addEventListener('dblclick', (event) => {
    const chip = (event.target as HTMLElement).closest<HTMLElement>('[data-open]')
    if (chip?.dataset.open) void openWorktree(chip.dataset.open)
  })

  $('refs').addEventListener('click', (event) => {
    const target = event.target as HTMLElement
    const head = target.closest<HTMLElement>('.section-head')
    if (head) {
      const key = head.dataset.section as SectionKey
      state.open[key] = !state.open[key]
      renderRefs()
      return
    }
    const item = target.closest<HTMLElement>('.item[data-sha]')
    if (item) void goToCommit(item.dataset.sha ?? '')
  })
  $('refs').addEventListener('dblclick', (event) => {
    const item = (event.target as HTMLElement).closest<HTMLElement>('[data-open]')
    if (item?.dataset.open) void openWorktree(item.dataset.open)
  })

  $('detail').addEventListener('click', (event) => {
    const target = event.target as HTMLElement
    const file = target.closest<HTMLElement>('[data-file]')
    if (file?.dataset.file) {
      const selection = state.selection
      if (selection?.kind === 'commit') selectFile({ kind: 'commit', sha: selection.sha }, file.dataset.file, file.dataset.oldPath ?? '')
      else if (selection?.kind === 'wip') selectFile({ kind: 'worktree', path: selection.path }, file.dataset.file, file.dataset.oldPath ?? '')
      return
    }
    const parent = target.closest<HTMLElement>('[data-goto]')
    if (parent?.dataset.goto) void goToCommit(parent.dataset.goto)
  })

  $('diff-pane').addEventListener('click', (event) => {
    const control = (event.target as HTMLElement).closest<HTMLElement>('[data-diff],[data-mode],[data-scope],[data-open-file]')
    if (!control) return
    if (control.dataset.diff === 'close') closeDiff()
    else if (control.dataset.diff === 'prev') moveBlock(-1)
    else if (control.dataset.diff === 'next') moveBlock(1)
    else if (control.dataset.mode) setDiffMode(control.dataset.mode as DiffViewMode)
    else if (control.dataset.scope) setDiffScope(control.dataset.scope as DiffMode)
    else if (control.hasAttribute('data-open-file')) void openViewedFile()
  })

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !state.diffPane) return
    event.preventDefault()
    closeDiff()
  })
}

// ---------- start ----------

async function main(): Promise<void> {
  const root = document.getElementById('root') ?? document.body
  try {
    state.locale = await initI18n(orca.locale)
    document.documentElement.lang = state.locale
    await loadStyles()
    skeleton()
    wire()
    renderAll()
    const context = await orca.host.call('workspace.readContext')
    if (!context?.workspaceId) {
      $('graph').innerHTML = `<div class="detail-empty">${esc(t('error.noWorkspace'))}</div>`
      return
    }
    state.ownerId = context.workspaceId
    await reload()
    await restoreView()
    window.setInterval(() => void tick(), TICK_MS)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void tick()
      else saveView()
    })
    window.addEventListener('pagehide', saveView)
  } catch (error) {
    // Before the page exists (or before the texts load) there is nothing to translate with.
    const box = document.createElement('pre')
    box.textContent = `Worktree Graph: ${message(error)}`
    root.replaceChildren(box)
    throw error
  }
}

void main()
