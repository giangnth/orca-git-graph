// Renders the file-detail diff pane: the toolbar above and the split or inline rows of one file's
// patch. Returns HTML; main.ts keeps the state and handles the clicks. No DOM and no `orca` global,
// so `orca plugin test` runs it.
import type { DiffMode, FileDiff, OpenFileAnswer } from '../src/protocol.ts'
import { t } from './i18n.ts'
import { esc } from './logic.ts'
import {
  changeBlockStarts,
  inlineRows,
  parsePatch,
  splitRows,
  type CharRange,
  type Hunk,
  type InlineRow,
  type SplitRow,
  type SplitSide
} from './patch.ts'

export type DiffViewMode = 'split' | 'inline'
export type OpenFailure = Extract<OpenFileAnswer, { opened: false }>['reason']

export type DiffPaneState =
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'ready'; diff: FileDiff }

/** Everything the pane draws: the file, the two remembered choices, the request state and the cursor. */
export type DiffPaneView = {
  path: string
  oldPath: string | null
  mode: DiffViewMode
  scope: DiffMode
  state: DiffPaneState
  /** Index of the change block the previous/next buttons jump to; -1 when there is none. */
  block: number
  blockCount: number
  openFailure: OpenFailure | null
}

export function openFailureText(reason: OpenFailure): string {
  switch (reason) {
    case 'missing':
      return t('diff.open.missing')
    case 'not-file':
      return t('diff.open.notFile')
    case 'not-managed':
      return t('diff.open.notManaged')
    case 'outside':
      return t('diff.open.outside')
    case 'unavailable':
      return t('diff.open.unavailable')
  }
}

/** How many runs of changed rows the patch has in the chosen layout. */
export function diffBlockCount(diff: FileDiff, mode: DiffViewMode): number {
  const hunks = parsePatch(diff.patch)
  return changeBlockStarts(mode === 'split' ? splitRows(hunks) : inlineRows(hunks)).length
}

export function renderDiffPane(view: DiffPaneView): string {
  const label = view.oldPath ? `${esc(view.oldPath)} → ${esc(view.path)}` : esc(view.path)
  const title = view.oldPath ? `${view.oldPath} → ${view.path}` : view.path
  const canOpen = view.state.state === 'ready' && view.state.diff.openable

  return (
    `<div class="diff-bar"><span class="diff-title" title="${esc(title)}">${label}</span>` +
    `<input class="diff-search" data-search-input type="search" placeholder="${esc(t('diff.searchPlaceholder'))}" aria-label="${esc(t('diff.search'))}" autocomplete="off" spellcheck="false">` +
    `<span class="diff-search-count" data-search-count aria-live="polite"></span>` +
    `<span class="spacer"></span>` +
    `<button class="btn diff-btn" data-diff="prev" title="${esc(t('diff.previous'))}" aria-label="${esc(t('diff.previous'))}"` +
    `${view.block <= 0 || view.blockCount === 0 ? ' disabled' : ''}>↑</button>` +
    `<button class="btn diff-btn" data-diff="next" title="${esc(t('diff.next'))}" aria-label="${esc(t('diff.next'))}"` +
    `${view.block < 0 || view.block >= view.blockCount - 1 ? ' disabled' : ''}>↓</button>` +
    `<div class="seg" role="group" aria-label="${esc(t('diff.modeGroup'))}">` +
    `<button class="seg-btn" data-mode="split" aria-pressed="${view.mode === 'split'}" title="${esc(t('diff.split'))}" aria-label="${esc(t('diff.split'))}">${esc(t('diff.split'))}</button>` +
    `<button class="seg-btn" data-mode="inline" aria-pressed="${view.mode === 'inline'}" title="${esc(t('diff.inline'))}" aria-label="${esc(t('diff.inline'))}">${esc(t('diff.inline'))}</button>` +
    `</div>` +
    `<div class="seg" role="group" aria-label="${esc(t('diff.scopeGroup'))}">` +
    `<button class="seg-btn" data-scope="file" aria-pressed="${view.scope === 'file'}" title="${esc(t('diff.wholeFile'))}" aria-label="${esc(t('diff.wholeFile'))}">${esc(t('diff.wholeFile'))}</button>` +
    `<button class="seg-btn" data-scope="changes" aria-pressed="${view.scope === 'changes'}" title="${esc(t('diff.changesOnly'))}" aria-label="${esc(t('diff.changesOnly'))}">${esc(t('diff.changesOnly'))}</button>` +
    `</div>` +
    `<button class="btn" data-open-file title="${esc(t('diff.open'))}" aria-label="${esc(t('diff.open'))}"${canOpen ? '' : ' disabled'}>${esc(t('diff.open'))}</button>` +
    `<button class="btn diff-btn" data-diff="close" title="${esc(t('diff.close'))}" aria-label="${esc(t('diff.close'))}">✕</button>` +
    `</div>${noticesHtml(view)}` +
    `<div class="diff-body" id="diff-body">${bodyHtml(view)}</div>`
  )
}

function noticesHtml(view: DiffPaneView): string {
  const notices: string[] = []
  if (view.state.state === 'ready') {
    if (view.state.diff.collapsed) notices.push(notice('collapsed', t('diff.collapsed')))
    if (view.state.diff.truncated) notices.push(notice('truncated', t('detail.diffTruncated')))
  }
  if (view.openFailure) {
    notices.push(
      `<div class="notice-line" id="diff-open-notice" data-open-error="${view.openFailure}">${esc(openFailureText(view.openFailure))}</div>`
    )
  }
  return notices.length === 0 ? '' : `<div class="diff-notices">${notices.join('')}</div>`
}

function notice(kind: string, text: string): string {
  return `<div class="notice-line" data-notice="${kind}">${esc(text)}</div>`
}

function bodyHtml(view: DiffPaneView): string {
  if (view.state.state === 'loading') return empty('data-state="loading"', t('detail.diffLoading'))
  if (view.state.state === 'error') return empty('data-state="error"', t('detail.diffError', { message: view.state.message }))
  const diff = view.state.diff
  if (diff.binary) return empty('data-empty="binary"', t('diff.binary'))
  const hunks = parsePatch(diff.patch)
  if (hunks.length === 0) return empty('data-empty="no-change"', t('diff.noChange'))
  return view.mode === 'split' ? splitHtml(hunks) : inlineHtml(hunks)
}

function empty(attribute: string, text: string): string {
  return `<div class="diff-empty" ${attribute}>${esc(text)}</div>`
}

type BlockMarkers = Map<number, number>

function markers(rows: readonly SplitRow[] | readonly InlineRow[]): BlockMarkers {
  return new Map(changeBlockStarts(rows).map((row, block) => [row, block]))
}

function blockAttribute(blocks: BlockMarkers, index: number): string {
  const block = blocks.get(index)
  return block === undefined ? '' : ` data-block="${block}"`
}

function hunkHtml(text: string): string {
  return `<div class="dl dl-hunk">${esc(text)}</div>`
}

function splitHtml(hunks: Hunk[]): string {
  const rows = splitRows(hunks)
  const blocks = markers(rows)
  const paneHtml = (side: 'old' | 'new'): string => {
    let digits = 1
    for (const row of rows) {
      if (row.kind !== 'row') continue
      const line = side === 'old' ? row.left?.line : row.right?.line
      digits = Math.max(digits, String(line ?? 0).length)
    }
    const body = rows
      .map((row, index) => {
        if (row.kind === 'hunk') return hunkHtml(row.text)
        if (side === 'old') {
          const oldClass = row.left ? (row.changed ? ' del' : '') : ' blank'
          return (
            `<div class="dl dl-split${row.changed ? ' changed' : ''}">` +
            `<span class="gutter gutter-old"${blockAttribute(blocks, index)}>${row.left ? row.left.line : ''}</span>` +
            `<span class="side side-old${oldClass}"${row.left ? titleAttr(row.left.text) : ''}>${row.left ? sideHtml(row.left) : ''}</span>` +
            `</div>`
          )
        }
        const newClass = row.right ? (row.changed ? ' add' : '') : ' blank'
        return (
          `<div class="dl dl-split${row.changed ? ' changed' : ''}">` +
          `<span class="gutter gutter-new">${row.right ? row.right.line : ''}</span>` +
          `<span class="side side-new${newClass}"${row.right ? titleAttr(row.right.text) : ''}>${row.right ? sideHtml(row.right) : ''}</span>` +
          `</div>`
        )
      })
      .join('')
    return `<div class="split-pane split-pane-${side}" style="--gutter-ch: ${digits}">${body}</div>`
  }
  return `<div class="diff-grid diff-grid-split">${paneHtml('old')}${paneHtml('new')}</div>`
}

function inlineHtml(hunks: Hunk[]): string {
  const rows = inlineRows(hunks)
  const blocks = markers(rows)
  return rows
    .map((row, index) => {
      if (row.kind === 'hunk') return hunkHtml(row.text)
      const kind = row.line === 'ctx' ? '' : ` ${row.line}`
      const sign = row.line === 'add' ? '+' : row.line === 'del' ? '-' : ' '
      return (
        `<div class="dl dl-inline${kind}"${blockAttribute(blocks, index)}>` +
        `<span class="gutter gutter-old">${row.oldLine ?? ''}</span>` +
        `<span class="gutter gutter-new">${row.newLine ?? ''}</span>` +
        `<span class="sign">${sign}</span>` +
        `<span class="text"${titleAttr(row.text)}>${textHtml(row.text, row.intra)}</span>` +
        `</div>`
      )
    })
    .join('')
}

function sideHtml(side: SplitSide): string {
  return textHtml(side.text, side.intra)
}

function titleAttr(text: string): string {
  return text.length > 60 ? ` title="${esc(text)}"` : ''
}

function textHtml(text: string, intra: CharRange | null): string {
  if (!intra || intra.start >= intra.end) return esc(text)
  return (
    `${esc(text.slice(0, intra.start))}<span class="intra">${esc(text.slice(intra.start, intra.end))}</span>${esc(text.slice(intra.end))}`
  )
}
