// Loads what the Graph tab shows by asking the worker (`src/protocol.ts`). No DOM: the tab passes
// `orca.plugin.request` as `ask`, and the tests pass the real handlers.
import type { PluginRequests } from 'orca'
import type { ExtraTipState, GraphCommit, RefList, WorktreesAnswer, WorktreeStatus } from '../src/protocol.ts'
import { refClickPlan, shouldLoadMore } from './logic.ts'

export type Ask = <K extends keyof PluginRequests>(name: K, input: PluginRequests[K]['input']) => Promise<PluginRequests[K]['output']>

// The worker walks at most 3,000 commits, 300 a page, so a loop that has not stopped after 11
// requests is a bug and not a long history.
const MAX_PAGES = 11

export type LoadedCommits = {
  commits: GraphCommit[]
  /** Worktree paths whose HEAD is not in `commits` (past the cap). */
  missingWorktrees: string[]
  capReached: boolean
  refsTruncated: boolean
  /** Where each extra tip stands after the last page. */
  tips: ExtraTipState[]
}

export type Snapshot = LoadedCommits & {
  worktrees: WorktreesAnswer
  refs: RefList
  statuses: WorktreeStatus[]
  /** The git-state digest from the same `graph.status` answer; a 10 s tick compares it to decide on a reload. */
  fingerprint: string
  /** Full shas of the refs the person clicked that no loaded worktree reaches; sent with every page. */
  extraTips: string[]
}

/** Pages of commits from offset 0 until every worktree HEAD and every extra tip is loaded, or the cap. */
export async function loadCommits(ask: Ask, workspaceId: string, extraTips: string[]): Promise<LoadedCommits> {
  const commits: GraphCommit[] = []
  let refsTruncated = false
  for (let pages = 0; pages < MAX_PAGES; pages++) {
    const page = await ask('graph.commits', {
      workspaceId,
      offset: commits.length,
      ...(extraTips.length > 0 ? { extraTips } : {})
    })
    commits.push(...page.commits)
    refsTruncated ||= page.refsTruncated
    if (!shouldLoadMore(page)) {
      return { commits, missingWorktrees: page.missingWorktrees, capReached: page.capReached, refsTruncated, tips: page.extraTips }
    }
  }
  throw new Error(`graph.commits did not finish in ${MAX_PAGES} pages`)
}

/** Everything the tab draws: worktrees, refs, uncommitted files and the commit pages. */
export async function loadSnapshot(ask: Ask, workspaceId: string, extraTips: string[] = []): Promise<Snapshot> {
  const [worktrees, refs, status, commits] = await Promise.all([
    ask('graph.worktrees', { workspaceId }),
    ask('graph.refs', { workspaceId }),
    ask('graph.status', { workspaceId }),
    loadCommits(ask, workspaceId, extraTips)
  ])
  return { ...commits, worktrees, refs, statuses: status.statuses, fingerprint: status.fingerprint, extraTips }
}

/**
 * Makes the commit `sha` of a clicked ref available. A loaded commit needs nothing. Otherwise the
 * sha becomes an extra tip and the commits are loaded again; the answer says whether it was found
 * or lies past the cap.
 */
export async function revealRef(
  ask: Ask,
  workspaceId: string,
  snapshot: Snapshot,
  sha: string
): Promise<{ snapshot: Snapshot; outcome: 'found' | 'beyond-cap' }> {
  const loaded = new Set(snapshot.commits.map((c) => c.sha))
  const plan = refClickPlan(sha, loaded, snapshot.tips)
  if (plan === 'scroll') return { snapshot, outcome: 'found' }
  if (plan === 'beyond-cap') return { snapshot, outcome: 'beyond-cap' }

  const extraTips = [...snapshot.extraTips, sha]
  const next: Snapshot = { ...snapshot, ...(await loadCommits(ask, workspaceId, extraTips)), extraTips }
  const found = next.commits.some((c) => c.sha === sha)
  return { snapshot: next, outcome: found ? 'found' : 'beyond-cap' }
}
