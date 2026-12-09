// What Orca knows about a repository's worktrees that git does not: each worktree's workspace
// status and the worktree it was created from. Only the `orca` CLI has it. The plugin API's
// `workspace.list` has neither. Orca missing, too old or failing is a normal state, not an error:
// the answer is then `{ available: false }` and the Graph tab shows a plain list.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { realpathOr } from './git.ts'

const exec = promisify(execFile)
const CLI_TIMEOUT_MS = 10_000
const CLI_MAX_BUFFER = 16 * 1024 * 1024
const WORKTREE_LIMIT = 1000

/** Where the macOS app keeps its CLI, for a worker whose PATH does not include it. */
export const ORCA_FALLBACK = '/Applications/Orca.app/Contents/Resources/bin/orca'

/** Runs a program and returns stdout. Rejects on a non-zero exit, a timeout or a missing program. */
export type RunCommand = (file: string, args: string[]) => Promise<string>

const execFileRun: RunCommand = async (file, args) => {
  const { stdout } = await exec(file, args, { timeout: CLI_TIMEOUT_MS, maxBuffer: CLI_MAX_BUFFER })
  return stdout
}

export type OrcaMeta = { workspaceStatus: string | null; parentPath: string | null }
export type OrcaMetaResult = { available: true; byPath: Map<string, OrcaMeta> } | { available: false }

type CliRow = { id?: unknown; path?: unknown; workspaceStatus?: unknown; parentWorktreeId?: unknown }

/** Runs the CLI with the first program that exists. Throws the last error when none does. */
async function runFirstThatExists(run: RunCommand, programs: string[], args: string[]): Promise<string> {
  let last: unknown
  for (const program of programs) {
    try {
      return await run(program, args)
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'ENOENT') throw error
      last = error
    }
  }
  throw last
}

/**
 * Workspace status and parent worktree of every worktree Orca lists for the repository whose main
 * worktree is `mainWorktreePath`, keyed by realpath. Never throws.
 */
export async function readOrcaMeta(
  mainWorktreePath: string,
  run: RunCommand = execFileRun,
  programs: string[] = ['orca', ORCA_FALLBACK]
): Promise<OrcaMetaResult> {
  try {
    const stdout = await runFirstThatExists(run, programs, [
      'worktree',
      'list',
      '--repo',
      `path:${mainWorktreePath}`,
      '--limit',
      String(WORKTREE_LIMIT),
      '--json'
    ])
    const answer = JSON.parse(stdout) as { ok?: unknown; result?: { worktrees?: unknown } }
    if (answer.ok !== true || !Array.isArray(answer.result?.worktrees)) return { available: false }

    const rows = answer.result.worktrees as CliRow[]
    const pathById = new Map<unknown, string>()
    for (const row of rows) if (typeof row.path === 'string') pathById.set(row.id, await realpathOr(row.path))

    const byPath = new Map<string, OrcaMeta>()
    for (const row of rows) {
      if (typeof row.path !== 'string') continue
      byPath.set(await realpathOr(row.path), {
        workspaceStatus: typeof row.workspaceStatus === 'string' ? row.workspaceStatus : null,
        parentPath: pathById.get(row.parentWorktreeId) ?? null
      })
    }
    return { available: true, byPath }
  } catch {
    return { available: false }
  }
}
