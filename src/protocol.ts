// The requests the Graph tab sends to the worker, the data the worker answers with, and the pure
// rules both sides share. Types plus pure functions, so the Graph tab can import this file: it has
// no node: imports.

/** What a worktree is, as `git worktree list --porcelain` says. Paths are realpaths. */
export type GitWorktree = {
  path: string
  /** Null for a bare repository, an unborn branch and a worktree whose HEAD git does not print. */
  head: string | null
  /** Short branch name, null when detached or bare. */
  branch: string | null
  /** The first entry git lists: the main worktree, or the bare repository itself. */
  isMain: boolean
  isBare: boolean
  detached: boolean
  locked: boolean
  lockedReason: string | null
  /** The worktree's folder is gone or git cannot use it. The folder is never read. */
  prunable: boolean
  prunableReason: string | null
}

/** What the agents in an Orca workspace are doing (host API `workspace.list`, `status.state`). */
export type AgentState = 'working' | 'permission' | 'done' | 'active' | 'inactive'

/** A git worktree joined with what Orca knows about it. */
export type GraphWorktree = GitWorktree & {
  /** The id `workspace.list` gives it; null when Orca does not manage this worktree. */
  workspaceId: string | null
  /** Null when this Orca cannot say (see `agentStatusAvailable`) or the worktree has no workspace. */
  agentStatus: AgentState | null
  /** The raw value Orca holds (`todo`, `in-progress`, `completed`, ...); show it with `workspaceStatusToShow`. */
  workspaceStatus: string | null
  /** Path of the worktree Orca records as its parent; null when it has none or Orca cannot say. */
  parentPath: string | null
}

/**
 * The workspace status is a badge only when it says something: `in-progress` is the default
 * state of every workspace and is not shown.
 */
export function workspaceStatusToShow(status: string | null | undefined): string | null {
  return status && status !== 'in-progress' ? status : null
}

export type CommitRef = { kind: 'local' | 'remote' | 'tag'; name: string }

export type GraphCommit = {
  sha: string
  parents: string[]
  /** Author name. No email is ever read. */
  author: string
  /** Author time, Unix seconds. */
  time: number
  subject: string
  refs: CommitRef[]
  /** Paths of the worktrees whose HEAD is this commit. */
  worktrees: string[]
}

/**
 * Where a requested extra tip stands after this page: `loaded` (in the first `offset +
 * commits.length` commits), `pending` (a later page may hold it) or `beyond-cap` (past 3,000).
 */
export type ExtraTipState = { sha: string; state: 'loaded' | 'pending' | 'beyond-cap' }

export type CommitPage = {
  commits: GraphCommit[]
  /** Worktrees (paths) whose HEAD is not in the first `offset + commits.length` commits. Ask for the next page while this is not empty and `capReached` is false. */
  missingWorktrees: string[]
  /** The worker stops at 3,000 commits. When true, `missingWorktrees` are beyond that cap. */
  capReached: boolean
  /** Some refs were left off the commits to keep the answer small. */
  refsTruncated: boolean
  /** One entry per `extraTips` of the request, in the same order. Empty when none were sent. */
  extraTips: ExtraTipState[]
}

export type RefEntry = { name: string; sha: string }
export type StashEntry = { name: string; message: string; sha: string }

export type RefList = {
  local: RefEntry[]
  remote: RefEntry[]
  /** Peeled to the commit an annotated tag points at. */
  tags: RefEntry[]
  stashes: StashEntry[]
  /** Some refs were left off to keep the answer small. */
  truncated: boolean
}

export type ChangedFile = {
  path: string
  /** The old path of a rename, else null. */
  oldPath: string | null
  /** One letter from git: A added, M modified, D deleted, R renamed, T type changed. */
  status: string
  /** Null for a binary file. */
  added: number | null
  deleted: number | null
  binary: boolean
}

export type CommitDetail = {
  sha: string
  parents: string[]
  author: string
  time: number
  message: string
  messageTruncated: boolean
  /** The commit the files are compared with: the first parent, or null for a root commit. */
  comparedWith: string | null
  files: ChangedFile[]
  /** How many files the commit changes, before the cut at 1,000. */
  fileCount: number
  truncated: boolean
}

export type DiffSource = { kind: 'commit'; sha: string } | { kind: 'worktree'; path: string }

export type DiffMode = 'file' | 'changes'

export type FileDiff = { patch: string; truncated: boolean; binary: boolean; collapsed: boolean; openable: boolean }

export type OpenFileAnswer =
  | { opened: true }
  | { opened: false; reason: 'missing' | 'not-file' | 'not-managed' | 'outside' | 'unavailable' }

export type WorktreesAnswer = {
  worktrees: GraphWorktree[]
  /** False when the `orca` CLI could not be read: no workspace status and no parent worktree. */
  metaAvailable: boolean
  /** False when this Orca is too old to say what agents do: every `agentStatus` is null. */
  agentStatusAvailable: boolean
}

/** One entry of `git status --porcelain`: a changed, staged, deleted, renamed or untracked path. */
export type StatusFile = {
  /** The two-letter `XY` code of `git status --porcelain`: index state then worktree state, `??` untracked. */
  code: string
  /** Relative to the worktree. An untracked folder is listed once, with a trailing `/`. */
  path: string
  /** The old path of a rename or copy, else null. */
  oldPath: string | null
}

const CONFLICT_CODES = ['UU', 'AA', 'DD', 'AU', 'UA', 'DU', 'UD']

/** A file mid-merge: discarding it would throw away the conflict markers. */
export function isConflictCode(code: string): boolean {
  return CONFLICT_CODES.includes(code)
}

/** What discarding a file does to the disk: restore, delete an index entry, delete, or undo a rename. */
export type DiscardEffect = 'restore' | 'delete-new' | 'delete-untracked' | 'restore-rename'

/**
 * The effect `discardFile` applies to a status code: a tracked file returns to HEAD, a file new
 * since HEAD loses its index entry and the disk, an untracked file loses the disk, and a rename
 * restores the old path and deletes the new one.
 */
export function discardEffect(code: string, oldPath: string | null): DiscardEffect {
  const [index, tree] = code
  if (index === 'R' && oldPath !== null) return 'restore-rename'
  if (index === 'A' || index === 'C' || code === ' A') return 'delete-new'
  if (index === '?' && tree === '?') return 'delete-untracked'
  return 'restore'
}

export type WorktreeStatus = {
  /** A `GraphWorktree.path`. */
  path: string
  /** At most 200 files, the answer's size budget permitting. */
  files: StatusFile[]
  /** How many files git reported, before the cut. */
  fileCount: number
  truncated: boolean
  /** git could not read this worktree (timeout, missing folder). `files` is empty then. */
  failed: boolean
}

/**
 * One entry for every worktree that is neither prunable nor bare, clean ones included, plus a
 * digest of the refs, the stash entries and the worktree fields. The digest stays the same when
 * only uncommitted files change, so a polling tab can tell a WIP edit from a graph change.
 */
export type StatusAnswer = { statuses: WorktreeStatus[]; fingerprint: string }

export type OpenWorktreeAnswer = { opened: true } | { opened: false; reason: 'not-managed' }

/**
 * Why a discard did not run. `changed`: the file is no longer listed with the status code the row
 * showed. `directory`: a folder row. `conflict`: the file is mid-merge. `outside`: the path leads out
 * of the worktree. `failed`: a git step failed; `message` holds git's text.
 */
export type DiscardFailure = 'changed' | 'directory' | 'conflict' | 'outside' | 'failed'

export type DiscardAnswer = { discarded: true } | { discarded: false; reason: DiscardFailure; message?: string }

/** Why "Push up to here" is greyed out. The order is the order the worker checks them in. */
export type PushBlock = 'detached' | 'not-on-branch' | 'no-upstream' | 'local-upstream' | 'already-pushed' | 'needs-force'

/** Where "Push up to here" would push: the branch checked out in the tab's worktree, and its upstream. */
export type PushTarget = {
  branch: string
  remote: string
  /** The full ref on the remote, such as `refs/heads/main`. */
  remoteRef: string
  /** What the menu shows, such as `origin/main`. */
  label: string
}

export type PushTargetsAnswer = ({ ok: true } & PushTarget) | { ok: false; reason: PushBlock }

/**
 * `branch-changed`: the tab's worktree is on another branch than the one the menu showed.
 * `timeout`: git did not finish in time, so what the remote holds is unknown.
 * `failed`: git refused or could not push; `message` holds git's text.
 */
export type PushFailure = PushBlock | 'branch-changed' | 'timeout' | 'failed'

export type PushAnswer = { pushed: true; label: string } | { pushed: false; reason: PushFailure; message: string | null }

declare module 'orca' {
  // Every request except `worktree.open` names the Graph tab's own workspace. The worker finds its
  // repository from it. The Graph tab never gets a file path.
  interface PluginRequests {
    /** The worktrees of the repository, joined with what Orca knows about them. */
    'graph.worktrees': { input: { workspaceId: string }; output: WorktreesAnswer }
    /**
     * 300 commits from `offset`, date order, from the HEADs of all worktrees plus `extraTips` (full
     * shas of commits the tab added by clicking a ref that no worktree reaches). Refuses to go past 3,000.
     */
    'graph.commits': { input: { workspaceId: string; offset: number; extraTips?: string[] }; output: CommitPage }
    'graph.refs': { input: { workspaceId: string }; output: RefList }
    /** Files compared with the first parent. `sha` is a full object name. */
    'graph.commit': { input: { workspaceId: string; sha: string }; output: CommitDetail }
    /** For a rename, `oldPath` is the file's path on the old side. */
    'graph.diff': {
      input: { workspaceId: string; source: DiffSource; path: string; oldPath?: string | null; mode: DiffMode }
      output: FileDiff
    }
    /** Opens a file of a managed worktree in an editor tab; the answer says why when it does not. */
    'graph.openFile': { input: { workspaceId: string; path: string }; output: OpenFileAnswer }
    /** The uncommitted files of every readable worktree. Runs `git status` with no optional locks, at most 4 at once. */
    'graph.status': { input: { workspaceId: string }; output: StatusAnswer }
    /** Shows a worktree's workspace in Orca. `path` is a `GraphWorktree.path`. */
    'worktree.open': { input: { path: string }; output: OpenWorktreeAnswer }
    /**
     * Returns one file of a WIP row to HEAD, losing its staged and unstaged changes. `worktree` is the
     * row's `GraphWorktree.path` and `code` the `StatusFile.code` the row showed: the worker refuses
     * when git now says otherwise. Writes git (docs/adr/0005-arch-ghi-git-qua-hanh-dong-tuong-minh.md).
     */
    'graph.discard': { input: { workspaceId: string; worktree: string; path: string; code: string }; output: DiscardAnswer }
    /** Whether "Push up to here" is enabled for `sha` on the branch of the tab's worktree. Reads only. */
    'graph.pushTargets': { input: { workspaceId: string; sha: string }; output: PushTargetsAnswer }
    /**
     * Pushes `sha` and its ancestors to the upstream of the tab's branch (`git push <remote>
     * <sha>:<ref>`, never forced). `branch` is the one `graph.pushTargets` answered. Writes git
     * (docs/adr/0005-arch-ghi-git-qua-hanh-dong-tuong-minh.md).
     */
    'graph.push': { input: { workspaceId: string; sha: string; branch: string }; output: PushAnswer }
  }
}
