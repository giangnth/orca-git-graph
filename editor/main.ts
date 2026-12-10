// The Graph tab. It finds its worktree once, asks the worker for the data (`src/protocol.ts`) and
// draws it with graph.ts, ref-list.ts, detail.ts and diff-view.ts. The decisions live in logic.ts
// and load.ts; this file only keeps the state, draws, and turns clicks into those calls.
import { discardEffect } from '../src/protocol.ts'
import type {
  CommitDetail,
  DiffMode,
  DiffSource,
  DiscardFailure,
  FileDiff,
  GraphWorktree,
  StatusFile,
  WorktreeStatus
} from '../src/protocol.ts'
import { renderDetail, type DetailView } from './detail.ts'
import {
  diffBlockCount,
  renderDiffPane as diffPaneHtml,
  type DiffPaneState,
  type DiffViewMode,
  type OpenFailure
} from './diff-view.ts'
import { matchOffsets } from './find.ts'
import { graphWidth, renderGraph, type GraphView } from './graph.ts'
import { initI18n, t } from './i18n.ts'
import { loadSnapshot, revealRef, type Ask, type Snapshot } from './load.ts'
import { buildRows, esc, laneEmphasis, ownerChain, refreshPlan, shortSha, tickPlan, wipId, wipSelected, worktreeName } from './logic.ts'
import {
  commitMenuEntries,
  discardBlockedReason,
  discardBlockedText,
  discardConfirm,
  pushFailureText,
  type CommitMenuActions,
  type DiscardConfirm,
  type MenuEntry
} from './menu.ts'
import { renderRefList, type SectionKey } from './ref-list.ts'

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
  actionNotice: null as string | null,
  copyNotice: null as { kind: 'done' | 'failed'; text: string } | null,
  pushing: null as { sha: string; target: string | null } | null,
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
let copyTimer = 0
let menuEl: HTMLElement | null = null
let menuEntries: MenuEntry[] = []
let menuSeq = 0
let confirmEl: HTMLElement | null = null
type DiffFind = { kind: 'find' | 'word'; term: string; index: number }
type FindGroup = { ranges: Range[] }
let diffFind: DiffFind | null = null
let findGroups: FindGroup[] = []
let findTimer = 0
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
  if (state.pushing) {
    const target = state.pushing.target ?? ''
    bits.push(`<span class="pill">${esc(t('menu.pushing', { sha: shortSha(state.pushing.sha), target }))}</span>`)
  }
  if (state.copyNotice) {
    const danger = state.copyNotice.kind === 'failed' ? ' danger' : ''
    bits.push(`<span class="pill${danger}" role="status">${esc(state.copyNotice.text)}</span>`)
  }
  if (state.actionNotice) bits.push(`<span class="pill warn" role="status">${esc(state.actionNotice)}</span>`)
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

type DiffPaneScroll = { top: number; left: number }

function readDiffScroll(body: HTMLElement): DiffPaneScroll {
  const pane = body.querySelector<HTMLElement>('.split-pane')
  return pane ? { top: pane.scrollTop, left: pane.scrollLeft } : { top: body.scrollTop, left: body.scrollLeft }
}

function applyDiffScroll(body: HTMLElement, at: DiffPaneScroll): void {
  const panes = body.querySelectorAll<HTMLElement>('.split-pane')
  if (panes.length === 0) {
    body.scrollTop = at.top
    body.scrollLeft = at.left
    return
  }
  for (const pane of panes) {
    pane.scrollTop = at.top
    pane.scrollLeft = at.left
  }
}

function findInput(): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>('#diff-pane [data-search-input]')
}

type FindNode = { node: Text; start: number }

function nodeAt(nodes: FindNode[], offset: number): FindNode | null {
  let found: FindNode | null = null
  for (const item of nodes) {
    if (item.start > offset) break
    found = item
  }
  if (!found || offset > found.start + found.node.data.length) return null
  return found
}

function rangesInRoot(root: HTMLElement, term: string, wholeWord: boolean): Range[] {
  const nodes: FindNode[] = []
  let text = ''
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    const textNode = current as Text
    nodes.push({ node: textNode, start: text.length })
    text += textNode.data
  }
  if (text === '') return []
  const ranges: Range[] = []
  for (const match of matchOffsets(text, term, wholeWord)) {
    const from = nodeAt(nodes, match.start)
    const to = nodeAt(nodes, match.end)
    if (!from || !to) continue
    const range = document.createRange()
    range.setStart(from.node, match.start - from.start)
    range.setEnd(to.node, match.end - to.start)
    ranges.push(range)
  }
  return ranges
}

function collectGroups(term: string, wholeWord: boolean): FindGroup[] {
  const groups: FindGroup[] = []
  const oldPane = document.querySelector<HTMLElement>('#diff-body .split-pane-old')
  const newPane = document.querySelector<HTMLElement>('#diff-body .split-pane-new')
  if (oldPane && newPane) {
    const oldRows = Array.from(oldPane.children)
    const newRows = Array.from(newPane.children)
    const rows = Math.max(oldRows.length, newRows.length)
    for (let index = 0; index < rows; index++) {
      const oldSide = oldRows[index]?.querySelector<HTMLElement>('.side') ?? null
      const newSide = newRows[index]?.querySelector<HTMLElement>('.side') ?? null
      const oldRanges = oldSide ? rangesInRoot(oldSide, term, wholeWord) : []
      const newRanges = newSide ? rangesInRoot(newSide, term, wholeWord) : []
      const context =
        oldSide !== null &&
        newSide !== null &&
        oldSide.textContent !== '' &&
        newSide.textContent !== '' &&
        !oldSide.classList.contains('del') &&
        !newSide.classList.contains('add')
      if (context) {
        const pairs = Math.max(oldRanges.length, newRanges.length)
        for (let pair = 0; pair < pairs; pair++) {
          const ranges = [oldRanges[pair], newRanges[pair]].filter((range): range is Range => range !== undefined)
          if (ranges.length > 0) groups.push({ ranges })
        }
        continue
      }
      for (const range of oldRanges) groups.push({ ranges: [range] })
      for (const range of newRanges) groups.push({ ranges: [range] })
    }
    return groups
  }
  for (const root of document.querySelectorAll<HTMLElement>('#diff-body .text')) {
    for (const range of rangesInRoot(root, term, wholeWord)) groups.push({ ranges: [range] })
  }
  return groups
}

function paintFind(): void {
  if (typeof CSS === 'undefined' || !CSS.highlights) {
    updateFindCount()
    return
  }
  CSS.highlights.delete('diff-hit')
  CSS.highlights.delete('diff-hit-active')
  if (diffFind && findGroups.length > 0) {
    const all = new Highlight()
    for (const group of findGroups) for (const range of group.ranges) all.add(range)
    CSS.highlights.set('diff-hit', all)
    const active = findGroups[diffFind.index]
    if (active) {
      const current = new Highlight()
      for (const range of active.ranges) current.add(range)
      current.priority = 1
      CSS.highlights.set('diff-hit-active', current)
    }
  }
  updateFindCount()
}

function updateFindCount(): void {
  const count = document.querySelector<HTMLElement>('#diff-pane [data-search-count]')
  if (!count) return
  count.textContent = diffFind === null ? '' : findGroups.length === 0 ? '0/0' : `${diffFind.index + 1}/${findGroups.length}`
}

function rebuildFind(): void {
  findGroups = diffFind ? collectGroups(diffFind.term, diffFind.kind === 'word') : []
  if (diffFind && findGroups.length > 0) diffFind.index = Math.min(diffFind.index, findGroups.length - 1)
  paintFind()
}

function scrollToFind(): void {
  if (!diffFind || findGroups.length === 0) return
  findGroups[diffFind.index]?.ranges[0]?.startContainer.parentElement?.scrollIntoView({ block: 'center', inline: 'nearest' })
}

function setFind(term: string): void {
  diffFind = term === '' ? null : { kind: 'find', term, index: 0 }
  rebuildFind()
  scrollToFind()
}

function stepFind(delta: number): void {
  if (!diffFind || findGroups.length === 0) return
  diffFind.index = (diffFind.index + delta + findGroups.length) % findGroups.length
  paintFind()
  scrollToFind()
}

function clearFind(): void {
  diffFind = null
  findGroups = []
  const input = findInput()
  if (input) input.value = ''
  paintFind()
}

function markWordFromSelection(): void {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0) return
  const term = selection.toString().trim()
  if (term === '') return
  const groups = collectGroups(term, true)
  if (groups.length === 0) return
  const selected = selection.getRangeAt(0)
  let index = 0
  for (let current = 0; current < groups.length; current++) {
    if (groups[current].ranges.some((range) => range.intersectsNode(selected.startContainer))) {
      index = current
      break
    }
  }
  diffFind = { kind: 'word', term, index }
  findGroups = groups
  window.setTimeout(() => window.getSelection()?.removeAllRanges(), 0)
  const input = findInput()
  if (input) input.value = ''
  paintFind()
  scrollToFind()
}

function paintDiff(): void {
  const host = $('diff-pane')
  const pane = state.diffPane
  const body = document.getElementById('diff-body')
  const key = pane ? diffPaneKey(pane) : ''
  const same = key !== '' && paintedDiffKey === key
  const at = body && same ? readDiffScroll(body) : { top: 0, left: 0 }
  const input = findInput()
  const searchFocused = input !== null && document.activeElement === input
  const caret = input ? { start: input.selectionStart ?? 0, end: input.selectionEnd ?? 0 } : null
  if (!pane) {
    host.innerHTML = ''
    document.querySelector('.app')?.classList.remove('diff-open')
    paintedDiffKey = ''
    diffFind = null
    findGroups = []
    paintFind()
    return
  }
  if (!same) {
    diffFind = null
    findGroups = []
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
  if (next) applyDiffScroll(next, at)
  const nextInput = findInput()
  if (nextInput) {
    nextInput.value = diffFind?.kind === 'find' ? diffFind.term : ''
    if (searchFocused && caret) {
      nextInput.focus({ preventScroll: true })
      nextInput.setSelectionRange(caret.start, caret.end)
    }
  }
  if (diffFind) rebuildFind()
  else paintFind()
  paintedDiffKey = key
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
  closeMenu()
  document.documentElement.style.setProperty('--graph-w', `${graphWidth(derived?.view.maxLanes ?? 1)}px`)
  renderToolbar()
  renderRefs()
  renderGraphPane()
  renderDetailPane()
  paintDiff()
}

function closeMenu(): void {
  if (menuEl === null) return
  menuEl.remove()
  menuEl = null
  menuEntries = []
  menuSeq++
}

function paintMenu(entries: MenuEntry[]): void {
  if (menuEl === null) return
  menuEntries = entries
  menuEl.replaceChildren(
    ...entries.map((entry, index) => {
      if (entry.kind === 'separator') {
        const line = document.createElement('div')
        line.className = 'menu-separator'
        line.setAttribute('role', 'separator')
        return line
      }
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'menu-item'
      button.setAttribute('role', 'menuitem')
      button.dataset.menuIndex = String(index)
      button.disabled = entry.disabled
      const label = document.createElement('span')
      label.className = 'menu-label'
      label.textContent = entry.label
      button.append(label)
      if (entry.hint) {
        const hint = document.createElement('span')
        hint.className = 'menu-hint'
        hint.textContent = entry.hint
        button.append(hint)
      }
      return button
    })
  )
}

function showMenu(x: number, y: number, entries: MenuEntry[]): number {
  closeMenu()
  const el = document.createElement('div')
  el.className = 'menu'
  el.setAttribute('role', 'menu')
  el.addEventListener('click', (event) => {
    const item = (event.target as HTMLElement).closest<HTMLElement>('[data-menu-index]')
    if (!item || item.hasAttribute('disabled')) return
    const entry = menuEntries[Number(item.dataset.menuIndex)]
    closeMenu()
    if (entry?.kind === 'item') entry.run?.()
  })
  document.body.append(el)
  menuEl = el
  paintMenu(entries)
  const rect = el.getBoundingClientRect()
  el.style.left = `${Math.max(4, Math.min(x, window.innerWidth - rect.width - 8))}px`
  el.style.top = `${Math.max(4, Math.min(y, window.innerHeight - rect.height - 8))}px`
  return menuSeq
}

function closeConfirm(): void {
  confirmEl?.remove()
  confirmEl = null
}

function openConfirm(text: DiscardConfirm, onConfirm: () => void): void {
  closeConfirm()
  const overlay = document.createElement('div')
  overlay.className = 'dialog-backdrop'
  const dialog = document.createElement('div')
  dialog.className = 'dialog'
  dialog.setAttribute('role', 'dialog')
  dialog.setAttribute('aria-modal', 'true')
  const title = document.createElement('h3')
  title.textContent = text.title
  const body = document.createElement('p')
  body.textContent = text.body
  const actions = document.createElement('div')
  actions.className = 'dialog-actions'
  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.className = 'btn'
  cancel.textContent = text.cancel
  const confirm = document.createElement('button')
  confirm.type = 'button'
  confirm.className = 'btn danger'
  confirm.textContent = text.confirm
  cancel.addEventListener('click', () => closeConfirm())
  confirm.addEventListener('click', () => {
    closeConfirm()
    onConfirm()
  })
  actions.append(cancel, confirm)
  dialog.append(title, body, actions)
  overlay.append(dialog)
  overlay.addEventListener('pointerdown', (event) => {
    if (event.target === overlay) closeConfirm()
  })
  document.body.append(overlay)
  confirmEl = overlay
  cancel.focus()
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

function notify(body: string): void {
  void orca.host.call('notifications.show', { title: t('app.title'), body }).catch(() => {})
}

function reportAction(text: string): void {
  state.actionNotice = text
  renderToolbar()
  notify(text)
}

function clearCopyNotice(): void {
  window.clearTimeout(copyTimer)
  state.copyNotice = null
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.append(area)
    area.select()
    let copied = false
    try {
      copied = document.execCommand('copy')
    } catch {
      copied = false
    }
    area.remove()
    return copied
  }
}

async function copyCommitSha(sha: string): Promise<void> {
  clearCopyNotice()
  const copied = await copyText(sha)
  if (!copied) {
    state.copyNotice = { kind: 'failed', text: t('copy.failed') }
    renderToolbar()
    return
  }
  state.copyNotice = { kind: 'done', text: t('copy.done', { sha: shortSha(sha) }) }
  copyTimer = window.setTimeout(() => {
    state.copyNotice = null
    renderToolbar()
  }, 2000)
  renderToolbar()
}

function discardFailureText(reason: DiscardFailure, messageText: string | null): string {
  switch (reason) {
    case 'changed':
      return t('discard.changed')
    case 'directory':
      return t('discard.blocked.directory')
    case 'conflict':
      return t('discard.blocked.conflict')
    case 'outside':
      return t('discard.outside')
    case 'failed':
      return t('discard.failed', { message: messageText ?? '' })
  }
}

async function openCommitMenu(sha: string, x: number, y: number): Promise<void> {
  void selectCommit(sha)
  const actions: CommitMenuActions = {
    push: (value, branch, target) => void runPush(value, branch, target),
    copy: (value) => void copyCommitSha(value)
  }
  const seq = showMenu(x, y, commitMenuEntries(sha, state.pushing, null, null, actions))
  try {
    const targets = await ask('graph.pushTargets', { workspaceId: state.ownerId, sha })
    if (menuEl === null || menuSeq !== seq) return
    paintMenu(commitMenuEntries(sha, state.pushing, targets, null, actions))
  } catch {
    if (menuEl === null || menuSeq !== seq) return
    paintMenu(commitMenuEntries(sha, state.pushing, null, t('menu.push.checkFailed'), actions))
  }
}

function askDiscard(worktree: string, file: StatusFile): void {
  const text = discardConfirm(discardEffect(file.code, file.oldPath), file.path, file.oldPath)
  openConfirm(text, () => void runDiscard(worktree, file.path, file.code))
}

function openDiscardMenu(worktree: string, path: string, x: number, y: number): void {
  const status = state.snapshot?.statuses.find((s) => s.path === worktree)
  const file = status?.files.find((f) => f.path === path)
  if (!file) return
  const label = t('menu.discard')
  const blocked = discardBlockedReason(file.code, file.path)
  if (blocked) {
    showMenu(x, y, [{ kind: 'item', label, hint: discardBlockedText(blocked), disabled: true, run: null }])
    return
  }
  selectFile({ kind: 'worktree', path: worktree }, file.path, file.oldPath ?? '')
  showMenu(x, y, [{ kind: 'item', label, hint: null, disabled: false, run: () => askDiscard(worktree, file) }])
}

async function runDiscard(worktree: string, path: string, code: string): Promise<void> {
  clearCopyNotice()
  try {
    const answer = await ask('graph.discard', { workspaceId: state.ownerId, worktree, path, code })
    if (!answer.discarded) {
      reportAction(discardFailureText(answer.reason, answer.message ?? null))
      return
    }
    state.actionNotice = null
    notify(t('discard.done', { path }))
    const pane = state.diffPane
    if (pane?.source.kind === 'worktree' && pane.source.path === worktree && pane.path === path) closeDiff()
    try {
      const status = await ask('graph.status', { workspaceId: state.ownerId })
      applyStatuses(status.statuses, status.fingerprint)
    } catch (error) {
      reportAction(message(error))
    }
  } catch (error) {
    reportAction(message(error))
  }
}

async function runPush(sha: string, branch: string, target: string): Promise<void> {
  if (state.pushing) return
  state.pushing = { sha, target }
  state.actionNotice = null
  clearCopyNotice()
  renderToolbar()
  try {
    const answer = await ask('graph.push', { workspaceId: state.ownerId, sha, branch })
    if (answer.pushed) {
      notify(t('push.done', { target: answer.label }))
      await reload()
      return
    }
    reportAction(pushFailureText(answer.reason, answer.message))
  } catch (error) {
    reportAction(message(error))
  } finally {
    state.pushing = null
    renderToolbar()
  }
}

// ---------- events ----------

function wire(): void {
  let syncingPane = false
  $('diff-pane').addEventListener(
    'scroll',
    (event) => {
      const target = event.target as HTMLElement
      if (syncingPane || !target.classList.contains('split-pane')) return
      const sibling = target.classList.contains('split-pane-old')
        ? target.parentElement?.querySelector<HTMLElement>('.split-pane-new')
        : target.parentElement?.querySelector<HTMLElement>('.split-pane-old')
      if (!sibling || (sibling.scrollTop === target.scrollTop && sibling.scrollLeft === target.scrollLeft)) return
      syncingPane = true
      sibling.scrollTop = target.scrollTop
      sibling.scrollLeft = target.scrollLeft
      window.requestAnimationFrame(() => {
        syncingPane = false
      })
    },
    { capture: true, passive: true }
  )
  $('toolbar').addEventListener('click', (event) => {
    if ((event.target as HTMLElement).closest('#refresh')) void reload()
  })
  $('filter').addEventListener('input', (event) => {
    state.filter = (event.target as HTMLInputElement).value
    renderRefs()
  })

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
  $('graph').addEventListener('contextmenu', (event) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('.row[data-kind="commit"]')
    if (!row?.dataset.id) return
    event.preventDefault()
    void openCommitMenu(row.dataset.id, event.clientX, event.clientY)
  })
  $('detail').addEventListener('contextmenu', (event) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('[data-file]')
    const selection = state.selection
    if (!row?.dataset.file || selection?.kind !== 'wip') return
    event.preventDefault()
    openDiscardMenu(selection.path, row.dataset.file, event.clientX, event.clientY)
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
    if (file?.dataset.file && !file.dataset.file.endsWith('/')) {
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

  $('diff-pane').addEventListener('input', (event) => {
    const input = event.target as HTMLInputElement
    if (!input.hasAttribute('data-search-input')) return
    window.clearTimeout(findTimer)
    findTimer = window.setTimeout(() => setFind(input.value), 120)
  })
  $('diff-pane').addEventListener('keydown', (event) => {
    const input = event.target as HTMLInputElement
    if (!input.hasAttribute('data-search-input')) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      window.clearTimeout(findTimer)
      clearFind()
      return
    }
    if (event.key !== 'Enter') return
    event.preventDefault()
    event.stopPropagation()
    window.clearTimeout(findTimer)
    if (!diffFind || diffFind.kind !== 'find' || diffFind.term !== input.value) setFind(input.value)
    else stepFind(event.shiftKey ? -1 : 1)
  })
  $('diff-pane').addEventListener('dblclick', (event) => {
    if (!(event.target as HTMLElement).closest('#diff-body')) return
    markWordFromSelection()
  })

  document.addEventListener('pointerdown', (event) => {
    if (menuEl === null) return
    if (!(event.target as HTMLElement).closest('.menu')) closeMenu()
  }, true)
  document.addEventListener('scroll', () => closeMenu(), true)
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return
    if (confirmEl) {
      event.preventDefault()
      closeConfirm()
      return
    }
    if (menuEl) {
      event.preventDefault()
      closeMenu()
      return
    }
    if (!state.diffPane) return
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
    window.setInterval(() => void tick(), TICK_MS)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void tick()
    })
  } catch (error) {
    // Before the page exists (or before the texts load) there is nothing to translate with.
    const box = document.createElement('pre')
    box.textContent = `Worktree Graph: ${message(error)}`
    root.replaceChildren(box)
    throw error
  }
}

void main()
