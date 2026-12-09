// Draws the Commit detail pane: one commit with its changed files, or the uncommitted files of a
// worktree (a WIP row). The diff itself is the separate pane in diff-view.ts. Returns HTML; main.ts
// handles the clicks.
import type { ChangedFile, CommitDetail, GraphWorktree, WorktreeStatus } from '../src/protocol.ts'
import { t } from './i18n.ts'
import { worktreeChip, type GraphView } from './graph.ts'
import { esc, relativeTime, shortSha, statusLetter } from './logic.ts'

/** What the pane shows. Loading and failed states carry what the person needs to see. */
export type DetailView =
  | { kind: 'empty' }
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | {
      kind: 'commit'
      detail: CommitDetail
      /** Shas on the graph: a parent in this set is a link. */
      loadedShas: ReadonlySet<string>
      file: string | null
      locale: string
      nowMs: number
    }
  | { kind: 'wip'; worktree: GraphWorktree; status: WorktreeStatus; file: string | null; chipView: Pick<GraphView, 'agentStatusAvailable' | 'ownerPath'> }

const empty = (text: string): string => `<div class="detail-empty">${esc(text)}</div>`

function fileStat(file: ChangedFile): string {
  return file.binary
    ? `<span class="stat">${esc(t('detail.binary'))}</span>`
    : `<span class="stat"><span class="add">+${file.added}</span> <span class="del">−${file.deleted}</span></span>`
}

function fileRow(file: ChangedFile, selected: boolean): string {
  const path = file.oldPath ? `${esc(file.oldPath)} → ${esc(file.path)}` : esc(file.path)
  return (
    `<div class="file clickable${selected ? ' is-selected' : ''}" data-file="${esc(file.path)}" data-old-path="${esc(file.oldPath ?? '')}" title="${esc(file.path)}">` +
    `<span class="code code-${esc(file.status)}">${esc(file.status)}</span><span class="path">${path}</span>${fileStat(file)}</div>`
  )
}

function commitHtml(view: Extract<DetailView, { kind: 'commit' }>): string {
  const { detail } = view
  const [subject, ...rest] = detail.message.split('\n')
  const body = rest.join('\n').trim()
  const parents =
    detail.parents.length === 0
      ? esc(t('detail.rootCommit'))
      : detail.parents
          .map((p) => (view.loadedShas.has(p) ? `<button class="link" data-goto="${esc(p)}">${shortSha(p)}</button>` : `<span class="mono">${shortSha(p)}</span>`))
          .join(' ')
  const absolute = new Date(detail.time * 1000).toLocaleString(view.locale)
  const files = detail.files.map((f) => fileRow(f, f.path === view.file)).join('')
  const compared = detail.comparedWith && detail.parents.length > 1 ? `<div class="muted small">${esc(t('detail.comparedWith', { sha: shortSha(detail.comparedWith) }))}</div>` : ''
  return (
    `<div class="detail"><h3>${esc(subject)}</h3>` +
    `${body ? `<pre class="body">${esc(body)}</pre>` : ''}` +
    `${detail.messageTruncated ? `<div class="notice-line">${esc(t('detail.messageTruncated'))}</div>` : ''}` +
    `<dl class="kv"><dt>${esc(t('detail.author'))}</dt><dd>${esc(detail.author)}</dd>` +
    `<dt>${esc(t('detail.date'))}</dt><dd>${esc(absolute)} · ${esc(relativeTime(detail.time, view.nowMs, view.locale))}</dd>` +
    `<dt>${esc(t('detail.sha'))}</dt><dd class="mono">${esc(detail.sha)}</dd>` +
    `<dt>${esc(t('detail.parents'))}</dt><dd>${parents}</dd></dl>` +
    `<div class="files-head">${esc(t('detail.files', { n: detail.fileCount }))}</div>${compared}` +
    `<div class="files">${files || `<div class="empty">${esc(t('detail.noFiles'))}</div>`}</div>` +
    `${detail.truncated ? `<div class="notice-line">${esc(t('detail.filesTruncated', { shown: detail.files.length, total: detail.fileCount }))}</div>` : ''}` +
    `</div>`
  )
}

function wipHtml(view: Extract<DetailView, { kind: 'wip' }>): string {
  const { worktree, status } = view
  const files = status.files
    .map((f) => {
      const label = f.oldPath ? `${esc(f.oldPath)} → ${esc(f.path)}` : esc(f.path)
      const title = f.oldPath ? `${f.oldPath} → ${f.path}` : f.path
      const code = statusLetter(f.code)
      const body = `<span class="code code-${esc(code)}">${esc(code)}</span><span class="path">${label}</span>`
      if (f.path.endsWith('/')) return `<div class="file" title="${esc(title)}" data-file="${esc(f.path)}">${body}</div>`
      const selected = f.path === view.file ? ' is-selected' : ''
      return (
        `<div class="file clickable${selected}" data-file="${esc(f.path)}" data-old-path="${esc(f.oldPath ?? '')}" title="${esc(title)}">` +
        `${body}</div>`
      )
    })
    .join('')
  return (
    `<div class="detail"><h3>${esc(t('wip.title'))}</h3><div class="detail-meta">${worktreeChip(worktree, view.chipView, null)}</div>` +
    `<div class="files-head">${esc(t('wip.files', { n: status.fileCount }))}</div><div class="files">${files}</div>` +
    `${status.truncated ? `<div class="notice-line">${esc(t('wip.truncated', { shown: status.files.length, total: status.fileCount }))}</div>` : ''}</div>`
  )
}

export function renderDetail(view: DetailView): string {
  switch (view.kind) {
    case 'empty':
      return empty(t('detail.pickSomething'))
    case 'loading':
      return empty(t('detail.loading'))
    case 'error':
      return `<div class="detail-empty error">${esc(t('detail.error', { message: view.message }))}</div>`
    case 'commit':
      return commitHtml(view)
    case 'wip':
      return wipHtml(view)
  }
}
