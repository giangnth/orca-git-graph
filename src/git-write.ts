/**
 * The only module that writes to a git repository: "Discard changes" and "Push up to here". Both run
 * only when the person picks them on one file or one commit, and both re-read the state before they
 * write. `execFile` with a timeout, never a shell, never `--force`, never `--no-verify`.
 * Decision: docs/adr/0005-arch-ghi-git-qua-hanh-dong-tuong-minh.md. `src/git.ts` stays read-only.
 */
import { execFile } from 'node:child_process'
import { realpath, rm } from 'node:fs/promises'
import { dirname, join, sep } from 'node:path'
import { promisify } from 'node:util'
import { assertSha, isRelativePath, parseStatusPorcelain, runGit } from './git.ts'
import { discardEffect, isConflictCode } from './protocol.ts'
import type { DiscardAnswer, PushAnswer, PushTargetsAnswer, StatusFile } from './protocol.ts'

const run = promisify(execFile)
const DISCARD_TIMEOUT_MS = 15_000
const PUSH_TIMEOUT_MS = 120_000
const MAX_BUFFER = 8 * 1024 * 1024
const MESSAGE_MAX_CHARS = 1000
const HEADS = 'refs/heads/'

/**
 * Runs `git` in `cwd` and returns stdout. Unlike `runGit` it takes the optional locks, because it
 * changes the index. `GIT_TERMINAL_PROMPT=0`: git never asks for a password.
 */
async function runGitWrite(cwd: string, args: string[], timeout: number): Promise<string> {
  const { stdout } = await run('git', args, { cwd, timeout, maxBuffer: MAX_BUFFER, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
  return stdout
}

type Failure = { timedOut: boolean; message: string }

function failureOf(error: unknown): Failure {
  const failed = error as { killed?: boolean; stderr?: string; message?: string }
  const text = (failed.stderr ?? '').trim() || failed.message || String(error)
  return { timedOut: failed.killed === true, message: text.length <= MESSAGE_MAX_CHARS ? text : `${text.slice(0, MESSAGE_MAX_CHARS - 1)}…` }
}

async function isInside(root: string, relative: string): Promise<boolean> {
  let folder = dirname(join(root, relative))
  for (;;) {
    try {
      const real = await realpath(folder)
      return real === root || real.startsWith(`${root}${sep}`)
    } catch {
      const parent = dirname(folder)
      if (parent === folder) return false
      folder = parent
    }
  }
}

function restoreFromHead(cwd: string, path: string): Promise<string> {
  return runGitWrite(cwd, ['--literal-pathspecs', 'restore', '--source=HEAD', '--staged', '--worktree', '--', path], DISCARD_TIMEOUT_MS)
}

async function deleteNewFile(cwd: string, path: string, inIndex: boolean): Promise<void> {
  if (inIndex) await runGitWrite(cwd, ['--literal-pathspecs', 'rm', '--cached', '-q', '-f', '--', path], DISCARD_TIMEOUT_MS)
  await rm(join(cwd, path), { force: true })
}

/**
 * Returns one file of a worktree to HEAD, losing its staged and unstaged changes. A file that is
 * not in HEAD (staged new, or untracked) is removed from the index and deleted from the disk; a
 * rename gets its old path back from HEAD and loses its new path.
 *
 * Refuses, writing nothing, unless a fresh `git status` lists exactly `path` once, with exactly
 * `expectedCode`. It reads the whole status and not `-- <path>`: with a pathspec git cannot see
 * both halves of a rename, and prints `A` for it. A folder row, a conflict code, and a path whose
 * folder leads out of the worktree through a symlink are refused. Throws a RangeError for a path
 * that is empty, absolute or has `..`.
 */
export async function discardFile(worktreePath: string, path: string, expectedCode: string): Promise<DiscardAnswer> {
  if (!isRelativePath(path)) throw new RangeError(`not a relative path: ${path}`)
  if (path.endsWith('/')) return { discarded: false, reason: 'directory' }
  if (isConflictCode(expectedCode)) return { discarded: false, reason: 'conflict' }
  try {
    const listed = parseStatusPorcelain(await runGitWrite(worktreePath, ['status', '--porcelain', '-z'], DISCARD_TIMEOUT_MS)).filter((f) => f.path === path)
    if (listed.length !== 1 || listed[0].code !== expectedCode) return { discarded: false, reason: 'changed' }
    const file = listed[0]
    const root = await realpath(worktreePath)
    if (!(await isInside(root, file.path)) || (file.oldPath !== null && !(await isInside(root, file.oldPath)))) {
      return { discarded: false, reason: 'outside' }
    }
    await applyDiscard(worktreePath, file)
    return { discarded: true }
  } catch (error) {
    return { discarded: false, reason: 'failed', message: failureOf(error).message }
  }
}

async function applyDiscard(cwd: string, file: StatusFile): Promise<void> {
  const effect = discardEffect(file.code, file.oldPath)
  if (effect === 'restore-rename' && file.oldPath !== null) {
    await restoreFromHead(cwd, file.oldPath)
    await deleteNewFile(cwd, file.path, true)
  } else if (effect === 'delete-new') {
    await deleteNewFile(cwd, file.path, true)
  } else if (effect === 'delete-untracked') {
    await deleteNewFile(cwd, file.path, false)
  } else {
    await restoreFromHead(cwd, file.path)
  }
}

async function isAncestor(cwd: string, ancestor: string, descendant: string): Promise<boolean> {
  try {
    await runGit(cwd, ['merge-base', '--is-ancestor', ancestor, descendant])
    return true
  } catch (error) {
    const code = (error as { code?: unknown }).code
    if (code === 1 || code === 128) return false
    throw error
  }
}

async function resolves(cwd: string, ref: string): Promise<boolean> {
  try {
    await runGit(cwd, ['rev-parse', '--verify', '-q', `${ref}^{commit}`])
    return true
  } catch {
    return false
  }
}

/**
 * Where "Push up to here" on `sha` would push, or why it cannot. The branch is the one checked out
 * in `ownerWorktreePath`, the worktree the Graph tab belongs to. Reads only, and never fetches, so
 * the upstream it compares with is the remote-tracking ref on this machine. Throws a RangeError
 * for a `sha` that is not a full commit id.
 */
export async function readPushTargets(ownerWorktreePath: string, sha: string): Promise<PushTargetsAnswer> {
  assertSha(sha)
  const branch = (await runGit(ownerWorktreePath, ['branch', '--show-current'])).trim()
  if (branch === '') return { ok: false, reason: 'detached' }
  if (!(await isAncestor(ownerWorktreePath, sha, `${HEADS}${branch}`))) return { ok: false, reason: 'not-on-branch' }

  const format = '%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)'
  const [tracking, remote, remoteRef] = (await runGit(ownerWorktreePath, ['for-each-ref', `--format=${format}`, `${HEADS}${branch}`])).split('\0').map((field) => field.trim())
  if (!tracking || !remote || !remoteRef) return { ok: false, reason: 'no-upstream' }
  if (remote === '.') return { ok: false, reason: 'local-upstream' }
  if (!(await resolves(ownerWorktreePath, tracking))) return { ok: false, reason: 'no-upstream' }
  if (await isAncestor(ownerWorktreePath, sha, tracking)) return { ok: false, reason: 'already-pushed' }
  if (!(await isAncestor(ownerWorktreePath, tracking, sha))) return { ok: false, reason: 'needs-force' }
  const name = remoteRef.startsWith(HEADS) ? remoteRef.slice(HEADS.length) : remoteRef
  return { ok: true, branch, remote, remoteRef, label: `${remote}/${name}` }
}

/**
 * Pushes `sha` and its ancestors to the upstream of `branch`: `git push <remote> <sha>:<ref>`. It
 * recomputes `readPushTargets` first and refuses unless the target is still open and `branch` is
 * still the branch the owner worktree has. No force, no `--no-verify`, no fetch. A push that
 * outlives `timeoutMs` is answered as `timeout`: the remote may or may not have taken the commits.
 */
export async function pushUpTo(ownerWorktreePath: string, sha: string, branch: string, timeoutMs = PUSH_TIMEOUT_MS): Promise<PushAnswer> {
  const target = await readPushTargets(ownerWorktreePath, sha)
  if (!target.ok) return { pushed: false, reason: target.reason, message: null }
  if (target.branch !== branch) return { pushed: false, reason: 'branch-changed', message: null }
  try {
    await runGitWrite(ownerWorktreePath, ['push', '--', target.remote, `${sha}:${target.remoteRef}`], timeoutMs)
    return { pushed: true, label: target.label }
  } catch (error) {
    const failure = failureOf(error)
    if (failure.timedOut) return { pushed: false, reason: 'timeout', message: 'git push did not finish in time. What the remote holds now is unknown: refresh and check.' }
    return { pushed: false, reason: 'failed', message: failure.message }
  }
}
