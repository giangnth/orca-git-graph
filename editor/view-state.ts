import type { DiffMode, DiffSource } from '../src/protocol.ts'
import type { DiffViewMode } from './diff-view.ts'

export type SavedSelection = { kind: 'commit'; sha: string } | { kind: 'wip'; path: string }
export type SavedFile = { source: DiffSource; path: string; oldPath: string }
export type SavedView = {
  v: 1
  graph: number
  refs: number
  detail: number
  diff: number
  mode: DiffViewMode
  scope: DiffMode
  selection: SavedSelection | null
  file: SavedFile | null
}
export type StorageLike = { getItem(key: string): string | null; setItem(key: string, value: string): void }

const PREFIX = 'worktree-graph.view.'

export const viewKey = (workspaceId: string): string => PREFIX + workspaceId

const isText = (value: unknown): value is string => typeof value === 'string' && value !== ''
const isOffset = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0
const isMode = (value: unknown): value is DiffViewMode => value === 'split' || value === 'inline'
const isScope = (value: unknown): value is DiffMode => value === 'file' || value === 'changes'

function asSource(value: unknown): DiffSource | null {
  if (!value || typeof value !== 'object') return null
  const source = value as Record<string, unknown>
  if (source.kind === 'commit') return isText(source.sha) ? { kind: 'commit', sha: source.sha } : null
  if (source.kind === 'worktree') return isText(source.path) ? { kind: 'worktree', path: source.path } : null
  return null
}

function asSelection(value: unknown): SavedSelection | null | undefined {
  if (value === null) return null
  if (!value || typeof value !== 'object') return undefined
  const selection = value as Record<string, unknown>
  if (selection.kind === 'commit') return isText(selection.sha) ? { kind: 'commit', sha: selection.sha } : undefined
  if (selection.kind === 'wip') return isText(selection.path) ? { kind: 'wip', path: selection.path } : undefined
  return undefined
}

function asFile(value: unknown): SavedFile | null | undefined {
  if (value === null) return null
  if (!value || typeof value !== 'object') return undefined
  const file = value as Record<string, unknown>
  const source = asSource(file.source)
  if (!source || !isText(file.path) || typeof file.oldPath !== 'string') return undefined
  return { source, path: file.path, oldPath: file.oldPath }
}

function sameSource(file: SavedFile, selection: SavedSelection | null): boolean {
  if (!selection) return false
  if (file.source.kind === 'commit' && selection.kind === 'commit') return file.source.sha === selection.sha
  if (file.source.kind === 'worktree' && selection.kind === 'wip') return file.source.path === selection.path
  return false
}

function asView(value: unknown): SavedView | null {
  if (!value || typeof value !== 'object') return null
  const view = value as Record<string, unknown>
  if (view.v !== 1) return null
  if (!isOffset(view.graph) || !isOffset(view.refs) || !isOffset(view.detail) || !isOffset(view.diff)) return null
  if (!isMode(view.mode) || !isScope(view.scope)) return null
  const selection = asSelection(view.selection)
  if (selection === undefined) return null
  const file = asFile(view.file)
  if (file === undefined) return null
  return {
    v: 1,
    graph: view.graph,
    refs: view.refs,
    detail: view.detail,
    diff: view.diff,
    mode: view.mode,
    scope: view.scope,
    selection,
    file: file && sameSource(file, selection) ? file : null
  }
}

export function readView(storage: StorageLike, workspaceId: string): SavedView | null {
  let raw: string | null
  try {
    raw = storage.getItem(viewKey(workspaceId))
  } catch {
    return null
  }
  if (raw === null) return null
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  return asView(value)
}

export function writeView(storage: StorageLike, workspaceId: string, view: SavedView): boolean {
  try {
    storage.setItem(viewKey(workspaceId), JSON.stringify(view))
    return true
  } catch {
    return false
  }
}
