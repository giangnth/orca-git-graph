// A whole repository for the Graph tab to read, built by real git commands under os.tmpdir() and
// answered by the real worker handlers (`registerHandlers` in src/worker.ts). Nothing here touches a
// real repository. Only the Orca side is hand-built: the workspace rows and the `orca worktree
// list --json` text, which follow the shapes in the Orca 1.4.294 host API reference and in
// test/fixtures/orca-worktree-list.json (every id, status and agent state is made up).
//
// The repository:
//   main        c1 (tags v1.0 and v1.1) - c2 (origin/main) - merge of feature-a - HEAD of main and of `twin`
//   feature-a   f1 - f2, uncommitted: a modified file and an untracked file; child of main in Orca
//   feature-a-child   one commit k1 on top of f2; child of feature-a in Orca
//   locked      a locked worktree at c1;  twin  a detached worktree at the merge commit
//   gone        a prunable worktree (its folder is deleted)
// Orca manages main, feature-a, feature-a-child and gone. It does not manage locked and twin.
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createTempRepo, git, gitInput, type TempRepo } from './temp-repo.ts'
import { registerHandlers } from '../../src/worker.ts'
import type { PluginRequests } from 'orca'

const FIXTURE = readFileSync(new URL('../fixtures/orca-worktree-list.json', import.meta.url), 'utf8')

export const WS = (n: number): string => `identity:wt2:local:0000000${n}-0000-4000-8000-00000000000${n}`

export type WorkspaceRow = {
  id: string
  kind: 'worktree' | 'folder'
  name: string
  path: string
  branch: string | null
  hostId: string | null
  status?: { state: 'working' | 'permission' | 'done' | 'active' | 'inactive'; unread: boolean; terminalCount: number; lastActivityAt: number | null }
}

export type World = {
  repo: TempRepo
  /** Realpaths of every worktree. */
  paths: { main: string; feature: string; child: string; locked: string; twin: string; gone: string }
  /** The `workspaceId` of each worktree Orca manages. */
  ids: { main: string; feature: string; child: string; gone: string }
  rows: WorkspaceRow[]
  /** Answers a Graph tab request with the real handler, as `orca.plugin.request` would. */
  ask<K extends keyof PluginRequests>(name: K, input: PluginRequests[K]['input']): Promise<PluginRequests[K]['output']>
  /** Calls the host methods the handlers made, for example `workspace.open`. */
  hostCalls: { method: string; params: unknown }[]
  cleanup(): void
}

const HOUR = 3600
const DAY = 24 * HOUR

function commitAt(cwd: string, message: string, unixTime: number, extra: string[] = []): void {
  execFileSync('git', ['commit', '-q', '-m', message, ...extra], {
    cwd,
    env: { ...process.env, GIT_AUTHOR_DATE: `${unixTime} +0000`, GIT_COMMITTER_DATE: `${unixTime} +0000` }
  })
}

/**
 * The real worker handlers over the Orca workspace `rows`, with `cli` as the text `orca worktree
 * list --json` prints. `ask` answers like `orca.plugin.request`: the answer goes through JSON.
 */
export function makeAsk(rows: WorkspaceRow[], cli: string): Pick<World, 'ask' | 'hostCalls'> {
  const handlers = new Map<string, (input: never) => unknown>()
  const hostCalls: World['hostCalls'] = []
  const orca = {
    api: { major: 1, minor: 10 },
    panels: { handle: (name: string, fn: (input: never) => unknown) => void handlers.set(name, fn) },
    host: {
      has: () => true,
      call: async (method: string, params?: unknown) => {
        hostCalls.push({ method, params })
        if (method === 'workspace.list') return { workspaces: rows, truncated: false }
        if (method === 'workspace.open') return { opened: true }
        if (method === 'editor.open') return { opened: true }
        throw new Error(`world: no answer for host method ${method}`)
      }
    }
  }
  registerHandlers(orca as never, { runCommand: async () => cli })

  return {
    hostCalls,
    ask: async (name, input) => {
      const handler = handlers.get(name)
      if (!handler) throw new Error(`world: no handler named ${name}`)
      return JSON.parse(JSON.stringify(await handler(input as never)))
    }
  }
}

/** `now` is Unix seconds: commit times are placed before it, so relative dates read the same in every run. */
export function createWorld(now: number = Math.floor(Date.now() / 1000)): World {
  const repo = createTempRepo()
  commitAt(repo.main, 'add README.md', now - 30 * DAY, ['--amend', '--reset-author']) // the temp repo's first commit is dated now: make it old
  repo.commitFile(repo.main, 'a.txt', 'a\n', now - 20 * DAY) // c1
  git(repo.main, 'tag', '-a', 'v1.0', '-m', 'one')
  git(repo.main, 'tag', 'v1.1')
  const locked = repo.addWorktree('locked')
  git(repo.main, 'worktree', 'lock', '--reason', 'on a usb stick', locked)
  repo.commitFile(repo.main, 'b.txt', 'b\n', now - 10 * DAY) // c2
  gitInput(repo.main, `create refs/remotes/origin/main ${git(repo.main, 'rev-parse', 'HEAD').trim()}\n`, 'update-ref', '--stdin')

  const feature = repo.addWorktree('feature-a')
  repo.commitFile(feature, 'f1.txt', 'f1\n', now - 9 * DAY)
  repo.commitFile(feature, 'f2.txt', 'f2\n', now - 3 * DAY)
  const child = repo.addWorktree('feature-a-child')
  git(child, 'reset', '-q', '--hard', 'feature-a')
  repo.commitFile(child, 'k1.txt', 'k1\n', now - 2 * HOUR)

  repo.commitFile(repo.main, 'c.txt', 'c\n', now - 5 * DAY) // c3, so the merge is a real merge
  git(repo.main, 'merge', '-q', '--no-ff', '--no-commit', 'feature-a')
  commitAt(repo.main, 'Merge branch feature-a', now - 2 * DAY)
  const twin = join(repo.root, 'twin')
  git(repo.main, 'worktree', 'add', '-q', '--detach', twin, 'HEAD')
  const gone = repo.addWorktree('gone')
  rmSync(gone, { recursive: true })

  writeFileSync(join(feature, 'f1.txt'), 'f1 changed\n')
  writeFileSync(join(feature, 'new.txt'), 'new\n')
  writeFileSync(join(repo.main, 'stashed.txt'), 's\n')
  git(repo.main, 'add', 'stashed.txt')
  git(repo.main, 'stash', 'push', '-q', '-m', 'half done')

  const paths = { main: repo.main, feature, child, locked, twin: git(twin, 'rev-parse', '--show-toplevel').trim(), gone }
  const ids = { main: WS(1), feature: WS(2), child: WS(3), gone: WS(4) }
  const row = (id: string, name: string, path: string, state: NonNullable<WorkspaceRow['status']>['state']): WorkspaceRow => ({
    id,
    kind: 'worktree',
    name,
    path,
    branch: name,
    hostId: 'local',
    status: { state, unread: false, terminalCount: 1, lastActivityAt: null }
  })
  const rows: WorkspaceRow[] = [
    row(ids.main, 'main', paths.main, 'inactive'),
    row(ids.feature, 'feature-a', paths.feature, 'working'),
    row(ids.child, 'feature-a-child', paths.child, 'permission'),
    row(ids.gone, 'gone', paths.gone, 'done')
  ]

  // The CLI fixture knows main, feature-a (todo, child of main) and feature-a-child (completed,
  // child of feature-a) by the placeholders below.
  const cli = FIXTURE.replaceAll('{{main}}', paths.main).replaceAll('{{feature}}', paths.feature).replaceAll('{{child}}', paths.child)

  const { ask, hostCalls } = makeAsk(rows, cli)

  return {
    repo,
    paths,
    ids,
    rows,
    hostCalls,
    ask,
    cleanup: () => repo.cleanup()
  }
}
