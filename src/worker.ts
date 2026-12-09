import { realpath, stat } from 'node:fs/promises'
import { join, sep } from 'node:path'
import type { HostResult } from 'orca/host'
import type { OrcaWorkerApi } from 'orca/worker'
import { isRelativePath, listWorktrees, readCommitDetail, readCommitPage, readFileDiff, readFingerprint, readRefs, readStatuses, realpathOr } from './git.ts'
import { discardFile, pushUpTo, readPushTargets } from './git-write.ts'
import { readOrcaMeta, type RunCommand } from './orca-meta.ts'
import { ensureSentinel } from './sentinel.ts'
import type { DiffMode, DiffSource, DiscardAnswer, FileDiff, GraphWorktree, OpenFileAnswer, OpenWorktreeAnswer, WorktreesAnswer } from './protocol.ts'

const OPEN_COMMAND = 'worktree-graph.open'
const SENTINEL = '.orca-graph'
// `workspace.list({ includeStatus })` is host API 1.7.
const AGENT_STATUS_MINOR = 7

type WorkspaceRow = HostResult<'workspace.list'>['workspaces'][number]

export type WorkerDeps = {
  /** Runs the `orca` CLI. Tests inject a fake. */
  runCommand?: RunCommand
}

function invalidParams(message: string): Error {
  return Object.assign(new Error(message), { code: 'invalid_params' })
}

/** Turns a bad input that git code rejects with a RangeError into the `invalid_params` code the tab sees. */
async function guarded<T>(task: Promise<T>): Promise<T> {
  try {
    return await task
  } catch (error) {
    if (error instanceof RangeError) throw invalidParams(error.message)
    throw error
  }
}

function isLocalWorktree(row: WorkspaceRow): boolean {
  return row.kind === 'worktree' && row.hostId === 'local'
}

/** The row of the local worktree workspace `workspaceId`, whose path is where git runs. */
function findWorkspace(rows: WorkspaceRow[], workspaceId: string): WorkspaceRow {
  const row = rows.find((r) => r.id === workspaceId)
  if (!row || !isLocalWorktree(row)) throw invalidParams(`not a worktree workspace on this machine: ${workspaceId}`)
  return row
}

async function workspacePath(orca: OrcaWorkerApi, workspaceId: string): Promise<string> {
  const { workspaces } = await orca.host.call('workspace.list')
  return findWorkspace(workspaces, workspaceId).path
}

async function listWorkspaces(orca: OrcaWorkerApi, withStatus: boolean): Promise<WorkspaceRow[]> {
  const { workspaces } = await orca.host.call('workspace.list', withStatus ? { includeStatus: true } : undefined)
  return workspaces
}

async function worktreesAnswer(orca: OrcaWorkerApi, workspaceId: string, deps: WorkerDeps): Promise<WorktreesAnswer> {
  const agentStatusAvailable = orca.host.has('workspace.list') && orca.api.minor >= AGENT_STATUS_MINOR
  const rows = await listWorkspaces(orca, agentStatusAvailable)
  const here = findWorkspace(rows, workspaceId)

  const workspaceByPath = new Map<string, WorkspaceRow>()
  for (const row of rows) if (isLocalWorktree(row)) workspaceByPath.set(await realpathOr(row.path), row)

  const gitWorktrees = await listWorktrees(here.path)
  const main = gitWorktrees.find((w) => w.isMain) ?? gitWorktrees[0]
  const meta = await readOrcaMeta(main.path, deps.runCommand)

  const worktrees: GraphWorktree[] = gitWorktrees.map((w) => {
    const workspace = workspaceByPath.get(w.path)
    const orcaMeta = meta.available ? meta.byPath.get(w.path) : undefined
    return {
      ...w,
      workspaceId: workspace?.id ?? null,
      agentStatus: workspace?.status?.state ?? null,
      workspaceStatus: orcaMeta?.workspaceStatus ?? null,
      parentPath: orcaMeta?.parentPath ?? null
    }
  })
  return { worktrees, metaAvailable: meta.available, agentStatusAvailable }
}

type DiffInput = { workspaceId: string; source: DiffSource; path: string; oldPath?: string | null; mode: DiffMode }

async function containsRegularFile(root: string, path: string): Promise<boolean> {
  try {
    const base = await realpath(root)
    const target = await realpath(join(base, path))
    if (target !== base && !target.startsWith(`${base}${sep}`)) return false
    return (await stat(target)).isFile()
  } catch {
    return false
  }
}

async function isOpenable(ownerPath: string, cwd: string, source: DiffSource, path: string): Promise<boolean> {
  if (source.kind === 'worktree' && (await realpathOr(cwd)) !== (await realpathOr(ownerPath))) return false
  return containsRegularFile(ownerPath, path)
}

async function diffAnswer(orca: OrcaWorkerApi, input: DiffInput): Promise<FileDiff> {
  if (!isRelativePath(input.path)) throw new RangeError(`not a relative path: ${input.path}`)
  const ownerPath = await workspacePath(orca, input.workspaceId)
  let cwd = ownerPath
  if (input.source.kind === 'worktree') {
    const target = await realpathOr(input.source.path)
    const worktree = (await listWorktrees(ownerPath)).find((w) => w.path === target)
    if (!worktree || worktree.isBare || worktree.prunable) throw new RangeError(`not a readable worktree: ${input.source.path}`)
    cwd = worktree.path
  }
  const diff = await readFileDiff(cwd, input.source, input.path, input.oldPath, input.mode)
  return { ...diff, openable: await isOpenable(ownerPath, cwd, input.source, input.path) }
}

type DiscardInput = { workspaceId: string; worktree: string; path: string; code: string }

async function discardAnswer(orca: OrcaWorkerApi, input: DiscardInput): Promise<DiscardAnswer> {
  const ownerPath = await workspacePath(orca, input.workspaceId)
  const target = await realpathOr(input.worktree)
  const worktree = (await listWorktrees(ownerPath)).find((w) => w.path === target)
  if (!worktree || worktree.isBare || worktree.prunable) throw new RangeError(`not a readable worktree: ${input.worktree}`)
  return discardFile(worktree.path, input.path, input.code)
}

async function openFileAnswer(orca: OrcaWorkerApi, workspaceId: string, path: string): Promise<OpenFileAnswer> {
  const row = (await listWorkspaces(orca, false)).find((r) => r.id === workspaceId && isLocalWorktree(r))
  if (!row) return { opened: false, reason: 'not-managed' }
  if (!isRelativePath(path)) return { opened: false, reason: 'outside' }
  let root: string
  try {
    root = await realpath(row.path)
  } catch {
    return { opened: false, reason: 'not-managed' }
  }
  let target: string
  try {
    target = await realpath(join(root, path))
  } catch {
    return { opened: false, reason: 'missing' }
  }
  if (target !== root && !target.startsWith(`${root}${sep}`)) return { opened: false, reason: 'outside' }
  try {
    if (!(await stat(target)).isFile()) return { opened: false, reason: 'not-file' }
  } catch {
    return { opened: false, reason: 'missing' }
  }
  try {
    await orca.host.call('editor.open', { workspaceId: row.id, path })
  } catch {
    return { opened: false, reason: 'unavailable' }
  }
  return { opened: true }
}

/** Answers the Graph tab's requests (`src/protocol.ts`). */
export function registerHandlers(orca: OrcaWorkerApi, deps: WorkerDeps = {}): void {
  orca.panels.handle('graph.worktrees', ({ workspaceId }) => worktreesAnswer(orca, workspaceId, deps))

  orca.panels.handle('graph.commits', async ({ workspaceId, offset, extraTips }) => {
    const cwd = await workspacePath(orca, workspaceId)
    return guarded(readCommitPage(cwd, await listWorktrees(cwd), offset, extraTips))
  })

  orca.panels.handle('graph.refs', async ({ workspaceId }) => readRefs(await workspacePath(orca, workspaceId)))

  orca.panels.handle('graph.status', async ({ workspaceId }) => {
    const cwd = await workspacePath(orca, workspaceId)
    const worktrees = await listWorktrees(cwd)
    const [statuses, fingerprint] = await Promise.all([readStatuses(worktrees), readFingerprint(cwd, worktrees)])
    return { statuses, fingerprint }
  })

  orca.panels.handle('graph.commit', async ({ workspaceId, sha }) =>
    guarded(readCommitDetail(await workspacePath(orca, workspaceId), sha))
  )

  orca.panels.handle('graph.diff', (input) => guarded(diffAnswer(orca, input)))

  orca.panels.handle('graph.openFile', ({ workspaceId, path }) => openFileAnswer(orca, workspaceId, path))

  orca.panels.handle('graph.discard', (input) => guarded(discardAnswer(orca, input)))

  orca.panels.handle('graph.pushTargets', async ({ workspaceId, sha }) => {
    const ownerPath = await workspacePath(orca, workspaceId)
    return guarded(readPushTargets(ownerPath, sha))
  })

  orca.panels.handle('graph.push', async ({ workspaceId, sha, branch }) => {
    const ownerPath = await workspacePath(orca, workspaceId)
    return guarded(pushUpTo(ownerPath, sha, branch))
  })

  orca.panels.handle('worktree.open', async ({ path }): Promise<OpenWorktreeAnswer> => {
    const target = await realpathOr(path)
    for (const row of await listWorkspaces(orca, false)) {
      if (!isLocalWorktree(row) || (await realpathOr(row.path)) !== target) continue
      await orca.host.call('workspace.open', { workspaceId: row.id })
      return { opened: true }
    }
    return { opened: false, reason: 'not-managed' }
  })
}

export default function activate(orca: OrcaWorkerApi): void {
  registerHandlers(orca)

  orca.commands.register(OPEN_COMMAND, async () => {
    const context = await orca.host.call('workspace.readContext')
    const { workspaces } = await orca.host.call('workspace.list')
    const row = context?.workspaceId ? workspaces.find((w) => w.id === context.workspaceId) : undefined

    if (!row || row.kind !== 'worktree' || row.hostId !== 'local') {
      await orca.host.call('notifications.show', {
        title: 'Worktree Graph',
        body: 'Focus a git worktree on this machine first. Folders and remote workspaces have no graph.'
      })
      return
    }

    await ensureSentinel(row.path)
    await orca.host.call('editor.open', { workspaceId: row.id, path: SENTINEL })
  })
}
