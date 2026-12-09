// Read-only git for the Graph tab. Every call goes through `runGit`: `execFile` with a timeout,
// never a shell, and `--no-optional-locks` so that no call refreshes the index or takes a lock.
// Nothing here writes to a repository.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, open, readFile, readlink, realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import type {
  ChangedFile,
  CommitDetail,
  CommitPage,
  CommitRef,
  DiffMode,
  DiffSource,
  ExtraTipState,
  FileDiff,
  GitWorktree,
  GraphCommit,
  RefEntry,
  RefList,
  StashEntry,
  StatusFile,
  WorktreeStatus
} from './protocol.ts'

const run = promisify(execFile)
const GIT_TIMEOUT_MS = 15_000
const MAX_BUFFER = 64 * 1024 * 1024

/** Runs `git` in `cwd` and returns stdout. Rejects on a non-zero exit, a timeout or a missing folder. */
export async function runGit(cwd: string, args: string[], maxBuffer = MAX_BUFFER): Promise<string> {
  const { stdout } = await run('git', ['--no-optional-locks', ...args], {
    cwd,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  })
  return stdout
}

// A worktree's HEAD before its first commit.
const UNBORN = /^0+$/

/** Parses `git worktree list --porcelain`. Paths are as git prints them. */
export function parseWorktreePorcelain(text: string): GitWorktree[] {
  return text
    .split(/\n\n+/)
    .filter((block) => block.trim() !== '')
    .map((block, index) => {
      const worktree: GitWorktree = {
        path: '',
        head: null,
        branch: null,
        isMain: index === 0,
        isBare: false,
        detached: false,
        locked: false,
        lockedReason: null,
        prunable: false,
        prunableReason: null
      }
      for (const line of block.split('\n')) {
        const space = line.indexOf(' ')
        const key = space === -1 ? line : line.slice(0, space)
        const value = space === -1 ? '' : line.slice(space + 1)
        if (key === 'worktree') worktree.path = value
        else if (key === 'HEAD') worktree.head = UNBORN.test(value) ? null : value
        else if (key === 'branch') worktree.branch = value.replace(/^refs\/heads\//, '')
        else if (key === 'bare') worktree.isBare = true
        else if (key === 'detached') worktree.detached = true
        else if (key === 'locked') {
          worktree.locked = true
          worktree.lockedReason = value === '' ? null : value
        } else if (key === 'prunable') {
          worktree.prunable = true
          worktree.prunableReason = value === '' ? null : value
        }
      }
      return worktree
    })
}

/** The real path of `path`, or `path` itself when it cannot be resolved (a prunable worktree's folder is gone). */
export async function realpathOr(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch {
    return path
  }
}

/** The worktrees of the repository that holds `cwd`, with realpath'd paths (/var is /private/var). */
export async function listWorktrees(cwd: string): Promise<GitWorktree[]> {
  const parsed = parseWorktreePorcelain(await runGit(cwd, ['worktree', 'list', '--porcelain']))
  return Promise.all(parsed.map(async (w) => ({ ...w, path: await realpathOr(w.path) })))
}

/** Commits per page, and the most commits the worker walks for one graph. */
export const PAGE_SIZE = 300
export const MAX_COMMITS = 3000

// Every answer must fit in 1 MiB (what `orca.panels.handle` allows). These caps keep a page of
// commits far below it however long a subject, an author name or the list of refs is.
const SUBJECT_MAX_CHARS = 300
const AUTHOR_MAX_CHARS = 100
const PAGE_REFS_MAX_BYTES = 200 * 1024
const REF_LIST_MAX_BYTES_PER_KIND = 150 * 1024

function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}\u2026`
}

/** A worktree whose folder and HEAD can be read: not bare, not prunable, with a commit checked out. */
function isReadable(worktree: GitWorktree): worktree is GitWorktree & { head: string } {
  return !worktree.isBare && !worktree.prunable && worktree.head !== null
}

type RefTable = { local: RefEntry[]; remote: RefEntry[]; tags: RefEntry[] }

/** Local branches, remote branches and tags, with each tag peeled to the commit it points at. */
async function readRefTable(cwd: string): Promise<RefTable> {
  const format = '%(refname)%1f%(objectname)%1f%(*objectname)'
  const out = await runGit(cwd, ['for-each-ref', `--format=${format}`, 'refs/heads', 'refs/remotes', 'refs/tags'])
  const table: RefTable = { local: [], remote: [], tags: [] }
  for (const line of out.split('\n')) {
    if (line === '') continue
    const [refname, object, peeled] = line.split('\x1f')
    const sha = peeled || object
    if (refname.startsWith('refs/heads/')) table.local.push({ name: refname.slice('refs/heads/'.length), sha })
    else if (refname.startsWith('refs/remotes/')) {
      if (!refname.endsWith('/HEAD')) table.remote.push({ name: refname.slice('refs/remotes/'.length), sha })
    } else table.tags.push({ name: refname.slice('refs/tags/'.length), sha })
  }
  return table
}

/**
 * One page of the commit graph: commits reachable from the HEADs of the readable worktrees, in
 * `git log --date-order`, `PAGE_SIZE` from `offset`. Stops at `MAX_COMMITS`.
 */
export async function readCommitPage(
  cwd: string,
  worktrees: GitWorktree[],
  offset: number,
  extraTips: string[] = []
): Promise<CommitPage> {
  if (!Number.isInteger(offset) || offset < 0) throw new RangeError(`offset must be a non-negative integer, got ${offset}`)
  extraTips.forEach(assertSha)

  const readable = worktrees.filter(isReadable)
  const heads = [...new Set([...readable.map((w) => w.head), ...extraTips])]
  // Without a revision `git log` would walk the HEAD of `cwd`, which may be bare or not a head we want.
  if (heads.length === 0) return { commits: [], missingWorktrees: [], capReached: false, refsTruncated: false, extraTips: [] }

  const limit = Math.max(0, Math.min(PAGE_SIZE, MAX_COMMITS - offset))
  const commits = limit === 0 ? [] : await readLog(cwd, heads, offset, limit)

  // `git log --skip` cannot say where each head sits, so list the shas of everything loaded so far.
  const loaded = offset + commits.length
  const seen = new Set(loaded === 0 ? [] : (await runGit(cwd, ['rev-list', '--date-order', `--max-count=${loaded}`, ...heads, '--'])).split('\n'))
  const missing = readable.filter((w) => !seen.has(w.head))
  const tipStates = extraTips.map((sha): ExtraTipState => ({ sha, state: seen.has(sha) ? 'loaded' : loaded >= MAX_COMMITS ? 'beyond-cap' : 'pending' }))

  const refsTruncated = attachRefs(commits, await readRefTable(cwd))
  for (const worktree of readable) commits.find((c) => c.sha === worktree.head)?.worktrees.push(worktree.path)

  return {
    commits,
    missingWorktrees: missing.map((w) => w.path),
    capReached: loaded >= MAX_COMMITS && missing.length > 0,
    refsTruncated,
    extraTips: tipStates
  }
}

async function readLog(cwd: string, heads: string[], offset: number, limit: number): Promise<GraphCommit[]> {
  // Fields and commits are separated by NUL: git does not allow a NUL inside any of them.
  const out = await runGit(cwd, [
    'log',
    '--date-order',
    '--no-show-signature',
    '-z',
    '--format=tformat:%H%x00%P%x00%an%x00%at%x00%s',
    `--skip=${offset}`,
    `--max-count=${limit}`,
    ...heads,
    '--'
  ])
  const fields = out.split('\0')
  fields.pop() // the terminator after the last record
  const commits: GraphCommit[] = []
  for (let i = 0; i < fields.length; i += 5) {
    commits.push({
      sha: fields[i],
      parents: fields[i + 1] === '' ? [] : fields[i + 1].split(' '),
      author: cut(fields[i + 2], AUTHOR_MAX_CHARS),
      time: Number(fields[i + 3]),
      subject: cut(fields[i + 4], SUBJECT_MAX_CHARS),
      refs: [],
      worktrees: []
    })
  }
  return commits
}

/** Puts the refs on the commits they point at, until the byte budget is spent. Returns true when it cut. */
function attachRefs(commits: GraphCommit[], table: RefTable): boolean {
  const bySha = new Map<string, CommitRef[]>()
  const add = (kind: CommitRef['kind'], entries: RefEntry[]): void => {
    for (const { name, sha } of entries) bySha.set(sha, [...(bySha.get(sha) ?? []), { kind, name }])
  }
  add('local', table.local)
  add('remote', table.remote)
  add('tag', table.tags)

  let used = 0
  for (const commit of commits) {
    for (const ref of bySha.get(commit.sha) ?? []) {
      used += JSON.stringify(ref).length + 1
      if (used > PAGE_REFS_MAX_BYTES) return true
      commit.refs.push(ref)
    }
  }
  return false
}

/** Keeps the leading items whose JSON fits in `maxBytes`. */
function withinBytes<T>(items: T[], maxBytes: number): { kept: T[]; cut: boolean } {
  let used = 0
  for (let i = 0; i < items.length; i++) {
    used += JSON.stringify(items[i]).length + 1
    if (used > maxBytes) return { kept: items.slice(0, i), cut: true }
  }
  return { kept: items, cut: false }
}

/** Local branches, remote branches, tags (peeled to the commit) and stashes, each with its commit sha. */
export async function readRefs(cwd: string): Promise<RefList> {
  const [table, stashOut] = await Promise.all([
    readRefTable(cwd),
    runGit(cwd, ['stash', 'list', '--format=%H%x1f%gd%x1f%s'])
  ])
  const stashes: StashEntry[] = stashOut
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const [sha, name, ...message] = line.split('\x1f')
      return { name, message: message.join('\x1f'), sha }
    })

  const local = withinBytes(table.local, REF_LIST_MAX_BYTES_PER_KIND)
  const remote = withinBytes(table.remote, REF_LIST_MAX_BYTES_PER_KIND)
  const tags = withinBytes(table.tags, REF_LIST_MAX_BYTES_PER_KIND)
  const stashList = withinBytes(stashes, REF_LIST_MAX_BYTES_PER_KIND)
  return {
    local: local.kept,
    remote: remote.kept,
    tags: tags.kept,
    stashes: stashList.kept,
    truncated: local.cut || remote.cut || tags.cut || stashList.cut
  }
}

// Commit detail and file diff.
const FILES_MAX = 1000
const FILES_MAX_BYTES = 400 * 1024
const MESSAGE_MAX_CHARS = 32 * 1024
const FILE_MAX_LINES = 5000
const FILE_MAX_BYTES = 900 * 1024
const CHANGES_MAX_LINES = 2000
const CHANGES_MAX_BYTES = 256 * 1024
const SIDE_MAX_BYTES = 256 * 1024
const SIDE_MAX_LINES = 5000
const FULL_CONTEXT = 1_000_000
const CHANGES_CONTEXT = 3
const NEW_FILE_MAX_BYTES = 2 * 1024 * 1024
// What `git` may print for one diff before the worker stops reading it. Far above the cut.
const DIFF_READ_MAX_BYTES = 2 * 1024 * 1024
// An answer may not pass 1 MiB. JSON can make a diff of control characters six times longer.
const ANSWER_MAX_BYTES = 900 * 1024

type DiffBody = Omit<FileDiff, 'openable'>

/** A path inside a worktree: not empty, not absolute, no `..` segment. */
export function isRelativePath(path: string): boolean {
  return path !== '' && !isAbsolute(path) && !path.split(/[\\/]/).includes('..')
}

// A full object name. Anything else (`HEAD`, `--output=x`) is not a commit id for this plugin.
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

export function assertSha(sha: string): void {
  if (!FULL_SHA.test(sha)) throw new RangeError(`not a full commit id: ${sha}`)
}

/**
 * The files of a commit are compared with its FIRST parent. For a merge commit that shows what
 * the merge brought into the branch it was made on. This is a default the owner's coordinator
 * chose, not a git rule: `git show` would print a combined diff instead.
 */
function firstParentTrees(sha: string, parents: string[]): string[] {
  return parents.length === 0 ? ['--root', sha] : [parents[0], sha]
}

async function readParents(cwd: string, sha: string): Promise<string[]> {
  const out = await runGit(cwd, ['log', '--max-count=1', '--no-show-signature', '--format=%P', sha, '--'])
  const parents = out.trim()
  return parents === '' ? [] : parents.split(' ')
}

type Cell = { status: string; oldPath: string | null; path: string }

/** Parses `git diff-tree -z --raw --numstat`: all the raw records first, then all the numstat records. */
function parseChangedFiles(out: string): ChangedFile[] {
  const tokens = out.split('\0')
  let i = 0
  const raw: Cell[] = []
  while (tokens[i]?.startsWith(':')) {
    const status = tokens[i++].split(' ')[4][0]
    if (status === 'R' || status === 'C') raw.push({ status, oldPath: tokens[i++], path: tokens[i++] })
    else raw.push({ status, oldPath: null, path: tokens[i++] })
  }
  return raw.map((cell, k) => {
    const [, added, deleted, rest] = /^([^\t]*)\t([^\t]*)\t([\s\S]*)$/.exec(tokens[i++])!
    if (rest === '') i += 2 // a rename lists both paths again as two more tokens
    const binary = added === '-'
    return { ...cell, added: binary ? null : Number(added), deleted: binary ? null : Number(deleted), binary }
  })
}

/** One commit: message, author, parents and changed files with line counts. */
export async function readCommitDetail(cwd: string, sha: string): Promise<CommitDetail> {
  assertSha(sha)
  const meta = await runGit(cwd, [
    'log',
    '--max-count=1',
    '--no-show-signature',
    '-z',
    '--format=tformat:%H%x00%P%x00%an%x00%at%x00%B',
    sha,
    '--'
  ])
  const [fullSha, parentField, author, time, body] = meta.split('\0')
  const parents = parentField === '' ? [] : parentField.split(' ')
  const message = body.replace(/\s+$/, '')

  const changes = await runGit(cwd, [
    'diff-tree',
    '--no-commit-id',
    '-r',
    '-M',
    '--raw',
    '--numstat',
    '-z',
    ...firstParentTrees(sha, parents)
  ])
  const all = parseChangedFiles(changes)
  const files = withinBytes(all.slice(0, FILES_MAX), FILES_MAX_BYTES)

  return {
    sha: fullSha,
    parents,
    author: cut(author, AUTHOR_MAX_CHARS),
    time: Number(time),
    message: cut(message, MESSAGE_MAX_CHARS),
    messageTruncated: message.length > MESSAGE_MAX_CHARS,
    comparedWith: parents[0] ?? null,
    files: files.kept,
    fileCount: all.length,
    truncated: files.cut || all.length > FILES_MAX
  }
}

function lineCount(text: string): number {
  if (text === '') return 0
  let count = 0
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) count++
  return text.endsWith('\n') ? count : count + 1
}

/** Cuts text at 5,000 lines / 900 KiB in file mode or 2,000 lines / 256 KiB in changes mode. */
function cutPatch(text: string, mode: DiffMode): { patch: string; truncated: boolean } {
  const maxLines = mode === 'file' ? FILE_MAX_LINES : CHANGES_MAX_LINES
  const maxBytes = mode === 'file' ? FILE_MAX_BYTES : CHANGES_MAX_BYTES
  let end = 0
  for (let lines = 0; lines < maxLines && end < text.length; lines++) {
    const newline = text.indexOf('\n', end)
    end = newline === -1 ? text.length : newline + 1
  }
  let patch = text.slice(0, end)
  let truncated = end < text.length

  if (Buffer.byteLength(patch) > maxBytes) {
    patch = Buffer.from(patch).subarray(0, maxBytes).toString('utf8').replace(/\ufffd$/, '')
    truncated = true
  }
  while (Buffer.byteLength(JSON.stringify(patch)) > ANSWER_MAX_BYTES) {
    patch = patch.slice(0, patch.length >> 1)
    truncated = true
  }
  return { patch, truncated }
}

async function runDiffText(cwd: string, args: string[]): Promise<{ text: string; readCut: boolean }> {
  try {
    return { text: await runGit(cwd, args, DIFF_READ_MAX_BYTES), readCut: false }
  } catch (error) {
    // Past the read limit node stops git and keeps what it had: that is more than the cut keeps.
    const { code, stdout } = error as { code?: string; stdout?: string }
    if (code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw error
    return { text: stdout ?? '', readCut: true }
  }
}

function isBinaryPatch(text: string): boolean {
  return /(?:^|\n)Binary files .* differ/.test(text)
}

type Side = { exists: boolean; bytes: number; lines: number }

async function measureBlob(cwd: string, rev: string | null, path: string): Promise<Side> {
  if (rev === null) return { exists: false, bytes: 0, lines: 0 }
  const spec = `${rev}:${path}`
  try {
    if ((await runGit(cwd, ['cat-file', '-t', spec])).trim() !== 'blob') return { exists: false, bytes: 0, lines: 0 }
  } catch {
    return { exists: false, bytes: 0, lines: 0 }
  }
  const bytes = Number((await runGit(cwd, ['cat-file', '-s', spec])).trim())
  if (bytes > SIDE_MAX_BYTES) return { exists: true, bytes, lines: 0 }
  const content = await runGit(cwd, ['cat-file', 'blob', spec], SIDE_MAX_BYTES + 1024)
  return { exists: true, bytes, lines: lineCount(content) }
}

async function measureWorking(cwd: string, path: string): Promise<Side> {
  const full = join(cwd, path)
  try {
    const info = await lstat(full)
    if (info.isSymbolicLink()) {
      const target = await readlink(full)
      return { exists: true, bytes: Buffer.byteLength(target), lines: lineCount(target) }
    }
    if (!info.isFile()) return { exists: true, bytes: 0, lines: 0 }
    if (info.size > SIDE_MAX_BYTES) return { exists: true, bytes: info.size, lines: 0 }
    const content = await readFile(full)
    return { exists: true, bytes: info.size, lines: lineCount(content.toString('utf8')) }
  } catch {
    return { exists: false, bytes: 0, lines: 0 }
  }
}

async function hasHead(cwd: string): Promise<boolean> {
  try {
    await runGit(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'])
    return true
  } catch {
    return false
  }
}

type IndexFile = { content: Buffer; mode: string; truncated: boolean }

async function readIndexFile(cwd: string, path: string): Promise<IndexFile | null> {
  let listed: string
  try {
    listed = (await runGit(cwd, ['ls-files', '-s', '-z', '--', path])).split('\0').find((line) => line !== '') ?? ''
  } catch {
    return null
  }
  const tab = listed.indexOf('\t')
  if (tab === -1 || listed.slice(tab + 1) !== path) return null
  const [mode, blob] = listed.slice(0, tab).split(' ')
  if (!mode || !blob) return null
  if (mode === '160000') return { content: Buffer.alloc(0), mode, truncated: false }
  const size = Number((await runGit(cwd, ['cat-file', '-s', blob])).trim())
  if (size <= NEW_FILE_MAX_BYTES) {
    return { content: Buffer.from(await runGit(cwd, ['cat-file', 'blob', blob], NEW_FILE_MAX_BYTES + 1024)), mode, truncated: false }
  }
  try {
    return { content: Buffer.from(await runGit(cwd, ['cat-file', 'blob', blob], NEW_FILE_MAX_BYTES)), mode, truncated: true }
  } catch (error) {
    const { code, stdout } = error as { code?: string; stdout?: string }
    if (code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw error
    return { content: Buffer.from(stdout ?? ''), mode, truncated: true }
  }
}

type DiskFile = { kind: 'data'; content: Buffer; mode: string; truncated: boolean } | { kind: 'special' } | { kind: 'absent' }

async function readDiskFile(cwd: string, path: string): Promise<DiskFile> {
  const full = join(cwd, path)
  let info
  try {
    info = await lstat(full)
  } catch {
    return { kind: 'absent' }
  }
  if (info.isSymbolicLink()) return { kind: 'data', content: Buffer.from(await readlink(full)), mode: '120000', truncated: false }
  if (!info.isFile()) return { kind: 'special' }
  const limit = Math.min(info.size, NEW_FILE_MAX_BYTES)
  const handle = await open(full, 'r')
  try {
    const content = Buffer.alloc(limit)
    let read = 0
    while (read < limit) {
      const { bytesRead } = await handle.read(content, read, limit - read, read)
      if (bytesRead === 0) break
      read += bytesRead
    }
    const mode = info.mode & 0o111 ? '100755' : '100644'
    return { kind: 'data', content: content.subarray(0, read), mode, truncated: info.size > NEW_FILE_MAX_BYTES }
  } finally {
    await handle.close()
  }
}

function newFilePatch(path: string, mode: string, content: Buffer, partial: boolean): { patch: string; binary: boolean } {
  if (content.includes(0)) return { patch: '', binary: true }
  const text = content.toString('utf8')
  const endsWithNewline = text.endsWith('\n')
  const body = text === '' ? [] : text.split('\n')
  if (endsWithNewline) body.pop()
  const hunk = body.map((line, index) => {
    const marker = !endsWithNewline && !partial && index === body.length - 1 ? '\n\\ No newline at end of file' : ''
    return `+${line}${marker}`
  })
  const header = [
    `diff --git a/${path} b/${path}`,
    `new file mode ${mode}`,
    '--- /dev/null',
    `+++ b/${path}`,
    ...(body.length > 0 ? [`@@ -0,0 +1,${body.length} @@`] : [])
  ]
  return { patch: `${[...header, ...hunk, ''].join('\n')}`, binary: false }
}

function finishNewFile(path: string, file: { content: Buffer; mode: string; truncated: boolean }, mode: DiffMode): DiffBody {
  if (file.mode === '160000') return { patch: '', truncated: false, binary: true, collapsed: false }
  const built = newFilePatch(path, file.mode, file.content, file.truncated)
  if (built.binary) return { patch: '', truncated: false, binary: true, collapsed: false }
  const cut = cutPatch(built.patch, mode)
  return { ...cut, truncated: cut.truncated || file.truncated, binary: false, collapsed: false }
}

async function synthesizeNewFile(cwd: string, path: string, mode: DiffMode): Promise<DiffBody | null> {
  const disk = await readDiskFile(cwd, path)
  if (disk.kind === 'special') return { patch: '', truncated: false, binary: true, collapsed: false }
  if (disk.kind === 'data') return finishNewFile(path, disk, mode)
  const index = await readIndexFile(cwd, path)
  return index ? finishNewFile(path, index, mode) : null
}

function emptyDiff(): DiffBody {
  return { patch: '', truncated: false, binary: false, collapsed: false }
}

/** The diff of one file against a commit's first parent or a worktree's HEAD, with its new-file and collapse rules. */
export async function readFileDiff(
  cwd: string,
  source: DiffSource,
  path: string,
  oldPath: string | null | undefined,
  mode: DiffMode
): Promise<DiffBody> {
  const oldSidePath = oldPath ?? path
  const context = mode === 'file' ? FULL_CONTEXT : CHANGES_CONTEXT
  let args: string[]
  let oldSide: Side
  let newSide: Side

  if (source.kind === 'commit') {
    assertSha(source.sha)
    const parents = await readParents(cwd, source.sha)
    oldSide = await measureBlob(cwd, parents[0] ?? null, oldSidePath)
    newSide = await measureBlob(cwd, source.sha, path)
    args = [
      'diff-tree',
      '--no-commit-id',
      '-p',
      '-M',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      `--unified=${context}`,
      ...firstParentTrees(source.sha, parents),
      '--',
      ...(oldPath ? [oldPath, path] : [path])
    ]
  } else {
    const info = await lstat(join(cwd, path)).catch(() => null)
    if (info && !info.isFile() && !info.isDirectory() && !info.isSymbolicLink()) {
      return { patch: '', truncated: false, binary: true, collapsed: false }
    }
    if (!(await hasHead(cwd))) return (await synthesizeNewFile(cwd, path, mode)) ?? emptyDiff()
    oldSide = await measureBlob(cwd, 'HEAD', oldSidePath)
    newSide = await measureWorking(cwd, path)
    args = [
      'diff',
      'HEAD',
      '-M',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      `--unified=${context}`,
      '--',
      ...(oldPath ? [oldPath, path] : [path])
    ]
  }

  const collapsible = mode === 'file' && oldSide.exists && newSide.exists
  const tooBig =
    oldSide.bytes > SIDE_MAX_BYTES ||
    newSide.bytes > SIDE_MAX_BYTES ||
    oldSide.lines > SIDE_MAX_LINES ||
    newSide.lines > SIDE_MAX_LINES
  let collapsed = collapsible && tooBig
  if (collapsed) args = args.map((arg) => (arg.startsWith('--unified=') ? `--unified=${CHANGES_CONTEXT}` : arg))
  let run = await runDiffText(cwd, args)

  if (!collapsed && collapsible && (lineCount(run.text) > FILE_MAX_LINES || Buffer.byteLength(run.text) > FILE_MAX_BYTES)) {
    collapsed = true
    args = args.map((arg) => (arg.startsWith('--unified=') ? `--unified=${CHANGES_CONTEXT}` : arg))
    run = await runDiffText(cwd, args)
  }

  if (source.kind === 'worktree' && run.text === '') {
    if (!(await measureBlob(cwd, 'HEAD', path)).exists) {
      const synthesized = await synthesizeNewFile(cwd, path, mode)
      if (synthesized) return synthesized
    }
  }

  if (isBinaryPatch(run.text)) return { patch: '', truncated: false, binary: true, collapsed: false }
  const cut = cutPatch(run.text, mode)
  return { ...cut, truncated: cut.truncated || run.readCut, binary: false, collapsed }
}

// Uncommitted files (`git status`). Each worktree is its own `git` run, so a slow worktree does not
// hold up the others, and `runGit`'s timeout bounds each one.
export const STATUS_FILES_MAX = 200
const STATUS_PARALLEL = 4
const STATUS_READ_MAX_BYTES = 8 * 1024 * 1024
const STATUS_PATH_MAX_CHARS = 300
// The whole `graph.status` answer must fit in 1 MiB however many worktrees there are.
const STATUS_ANSWER_MAX_BYTES = 800 * 1024

/** Runs `task` over `items`, at most `limit` at a time. Results are in the order of `items`. */
export async function mapWithLimit<T, R>(items: readonly T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++
      results[index] = await task(items[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

/** Parses `git status --porcelain -z`: `XY path` entries, a rename or copy followed by its old path. */
export function parseStatusPorcelain(out: string): StatusFile[] {
  const tokens = out.split('\0')
  const files: StatusFile[] = []
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i]
    if (entry === '') continue
    const code = entry.slice(0, 2)
    const hasOldPath = /[RC]/.test(code)
    files.push({ code, path: entry.slice(3), oldPath: hasOldPath ? (tokens[++i] ?? null) : null })
  }
  return files
}

/**
 * The uncommitted files of every worktree that is neither prunable nor bare (a prunable worktree's
 * folder may be gone, and a bare repository has no files). At most 4 `git status` runs at once. A
 * worktree whose run fails is reported with `failed: true`.
 */
export async function readStatuses(worktrees: GitWorktree[]): Promise<WorktreeStatus[]> {
  const readable = worktrees.filter((w) => !w.isBare && !w.prunable)
  const runs = await mapWithLimit(readable, STATUS_PARALLEL, async (w) => {
    try {
      return { path: w.path, all: parseStatusPorcelain(await runGit(w.path, ['status', '--porcelain', '-z'], STATUS_READ_MAX_BYTES)), failed: false }
    } catch {
      return { path: w.path, all: [], failed: true }
    }
  })

  let budget = STATUS_ANSWER_MAX_BYTES
  return runs.map(({ path, all, failed }) => {
    const files = withinBytes(
      all.slice(0, STATUS_FILES_MAX).map((f) => ({ ...f, path: cut(f.path, STATUS_PATH_MAX_CHARS), oldPath: f.oldPath && cut(f.oldPath, STATUS_PATH_MAX_CHARS) })),
      budget
    )
    budget -= JSON.stringify(files.kept).length
    return { path, files: files.kept, fileCount: all.length, truncated: files.cut || all.length > STATUS_FILES_MAX, failed }
  })
}

/**
 * A digest of everything that changes the commit graph or the Ref list: the refs (branches, remotes,
 * tags, the stash tip), every stash reflog entry, and every parsed worktree field (HEAD, branch,
 * lock, prunable). Uncommitted file changes are read by `readStatuses`, not here, so a WIP edit keeps
 * this digest the same and a 10 s poll can update the WIP rows without walking the commits again.
 */
export async function readFingerprint(cwd: string, worktrees: GitWorktree[]): Promise<string> {
  const bare = worktrees.length > 0 && worktrees.every((w) => w.isBare)
  const [refs, stash] = await Promise.all([
    runGit(cwd, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/remotes', 'refs/tags', 'refs/stash']),
    bare ? Promise.resolve('') : runGit(cwd, ['stash', 'list', '--format=%H%x1f%gd'])
  ])
  return createHash('sha256')
    .update(refs)
    .update('\0')
    .update(stash)
    .update('\0')
    .update(JSON.stringify(worktrees))
    .digest('hex')
}
