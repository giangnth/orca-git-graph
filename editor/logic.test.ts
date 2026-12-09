// The fixtures are real answers of the worker's handlers (`graph.worktrees`, `graph.commits`,
// `graph.refs`, `graph.status`) over the repository test/helpers/world.ts builds with git. Its Orca
// side (workspace rows, `orca worktree list --json`) is hand-built there and says so.
import { afterEach, assert, beforeEach, describe, test } from 'orca/testing'
import { git } from '../test/helpers/temp-repo.ts'
import { createWorld, type World } from '../test/helpers/world.ts'
import type { CommitPage, GraphWorktree, RefList, WorktreesAnswer, WorktreeStatus } from '../src/protocol.ts'
import {
  buildRows,
  esc,
  labelBadges,
  laneEmphasis,
  matches,
  ownerChain,
  refClickPlan,
  refreshPlan,
  refCell,
  relativeTime,
  shortSha,
  shouldLoadMore,
  tickPlan,
  wipSelected,
  statusLetter,
  worktreeName,
  worktreeTree
} from './logic.ts'

const NOW_MS = Date.UTC(2026, 11, 8, 12, 0, 0)
const NOW = NOW_MS / 1000
const HOUR = 3600
const DAY = 24 * HOUR

describe('relativeTime', () => {
  test('reads in the chosen language and never rounds up to the next unit', () => {
    assert.equal(relativeTime(NOW - 30, NOW_MS, 'en'), '30 seconds ago')
    assert.equal(relativeTime(NOW - 59 * 60 - 59, NOW_MS, 'en'), '59 minutes ago')
    assert.equal(relativeTime(NOW - 2 * HOUR - 1800, NOW_MS, 'en'), '2 hours ago')
    assert.equal(relativeTime(NOW - DAY - 3 * HOUR, NOW_MS, 'en'), 'yesterday')
    assert.equal(relativeTime(NOW - 3 * DAY, NOW_MS, 'en'), '3 days ago')
    assert.equal(relativeTime(NOW - 15 * DAY, NOW_MS, 'en'), '2 weeks ago')
    assert.equal(relativeTime(NOW - 65 * DAY, NOW_MS, 'en'), '2 months ago')
    assert.equal(relativeTime(NOW - 800 * DAY, NOW_MS, 'en'), '2 years ago')
    assert.equal(relativeTime(NOW - 2 * HOUR, NOW_MS, 'vi'), '2 giờ trước')
    assert.equal(relativeTime(NOW - 3 * DAY, NOW_MS, 'vi'), '3 ngày trước')
  })

  test('a time in the future (clock skew) reads as now, not as "in 5 minutes"', () => {
    assert.equal(relativeTime(NOW + 300, NOW_MS, 'en'), 'now')
  })
})

describe('esc', () => {
  test('escapes the characters that would turn a commit subject into markup', () => {
    assert.equal(esc(`<img src=x onerror="a('b')">&`), '&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;')
  })
})

describe('shortSha and statusLetter', () => {
  test('a short sha has 8 characters', () => {
    assert.equal(shortSha('0123456789abcdef0123456789abcdef01234567'), '01234567')
  })

  test('a status code shows its one meaningful letter: ?? is ?, the index letter wins over the worktree letter', () => {
    assert.deepEqual([' M', 'M ', 'MM', 'A ', ' D', 'R ', '??', 'UU'].map(statusLetter), ['M', 'M', 'M', 'A', 'D', 'R', '?', 'U'])
  })
})

describe('the Graph tab over a real repository', () => {
  let world: World
  let wts: WorktreesAnswer
  let page: CommitPage
  let refs: RefList
  let statuses: WorktreeStatus[]
  const byName = (name: string): GraphWorktree => wts.worktrees.find((w) => w.path.endsWith(`/${name}`))!

  beforeEach(async () => {
    world = createWorld(NOW)
    const workspaceId = world.ids.feature
    wts = await world.ask('graph.worktrees', { workspaceId })
    page = await world.ask('graph.commits', { workspaceId, offset: 0 })
    refs = await world.ask('graph.refs', { workspaceId })
    statuses = (await world.ask('graph.status', { workspaceId })).statuses
  })
  afterEach(() => world.cleanup())

  describe('labelBadges', () => {
    test('a managed worktree shows its agent status and a workspace status other than in-progress', () => {
      assert.deepEqual(labelBadges(byName('feature-a'), wts.agentStatusAvailable), { agent: 'working', workspaceStatus: 'todo' })
      assert.deepEqual(labelBadges(byName('feature-a-child'), wts.agentStatusAvailable), { agent: 'permission', workspaceStatus: 'completed' })
    })

    test('in-progress is not shown', () => {
      assert.deepEqual(labelBadges(byName('main'), wts.agentStatusAvailable), { agent: 'inactive', workspaceStatus: null })
    })

    test('a worktree Orca does not manage has no badge at all', () => {
      assert.deepEqual(labelBadges(byName('twin'), wts.agentStatusAvailable), { agent: null, workspaceStatus: null })
      assert.deepEqual(labelBadges(byName('locked'), wts.agentStatusAvailable), { agent: null, workspaceStatus: null })
    })

    test('an unmanaged worktree shows nothing even if the orca CLI listed a workspace status for it', () => {
      // Hand-built: the real answer has nulls here, but the CLI and `workspace.list` are two sources.
      const cliKnowsIt = { ...byName('twin'), workspaceStatus: 'todo', agentStatus: 'working' as const }
      assert.deepEqual(labelBadges(cliKnowsIt, true), { agent: null, workspaceStatus: null })
    })

    test('with no agent status in this Orca there is no agent dot, and the workspace status stays', () => {
      assert.deepEqual(labelBadges(byName('feature-a'), false), { agent: null, workspaceStatus: 'todo' })
    })
  })

  describe('worktreeName', () => {
    test('is the branch, or the folder name for a detached worktree', () => {
      assert.deepEqual([byName('feature-a'), byName('twin')].map(worktreeName), ['feature-a', 'twin'])
    })
  })

  describe('matches', () => {
    test('ignores case and surrounding spaces, takes any of the texts, and an empty query takes everything', () => {
      assert.equal(matches('  FEAT ', 'feature-a'), true)
      assert.equal(matches('half', 'stash@{0}', 'On main: half done'), true)
      assert.equal(matches('zzz', 'feature-a'), false)
      assert.equal(matches('', 'anything'), true)
      assert.equal(matches('   ', 'anything'), true)
    })
  })

  describe('worktreeTree', () => {
    const shape = (query = '', meta = wts.metaAvailable) => worktreeTree(wts.worktrees, meta, query).map((n) => `${n.depth}:${worktreeName(n.worktree)}`)

    test('nests children under the worktree Orca says they came from; main first, other roots by name', () => {
      assert.deepEqual(shape(), ['0:main', '1:feature-a', '2:feature-a-child', '0:gone', '0:locked', '0:twin'])
    })

    test('without Orca data the list is flat, main first', () => {
      assert.deepEqual(shape('', false), ['0:main', '0:feature-a', '0:feature-a-child', '0:gone', '0:locked', '0:twin'])
    })

    test('a filter keeps the matches and the parents above them', () => {
      assert.deepEqual(shape('CHILD'), ['0:main', '1:feature-a', '2:feature-a-child'])
      assert.deepEqual(shape('twin'), ['0:twin'])
      assert.deepEqual(shape('nothing-like-this'), [])
    })

    test('a parent loop in the data does not hang or drop a worktree', () => {
      const looped = wts.worktrees.map((w) =>
        w.path === byName('main').path ? { ...w, parentPath: byName('feature-a-child').path } : w
      )
      const names = worktreeTree(looped, true, '').map((n) => worktreeName(n.worktree)).sort()
      assert.deepEqual(names, ['feature-a', 'feature-a-child', 'gone', 'locked', 'main', 'twin'])
    })
  })

  describe('refCell', () => {
    const commit = (subject: string) => page.commits.find((c) => c.subject === subject)!
    const cell = (c = commit('Merge branch feature-a')) => {
      const { shown, hidden } = refCell(c, new Map(wts.worktrees.map((w) => [w.path, w])))
      const text = (chip: (typeof shown)[number]) =>
        chip.kind === 'worktree' ? `wt:${worktreeName(chip.worktree)}` : chip.kind === 'tag' ? `tag:${chip.name}+${chip.more}` : `${chip.kind}:${chip.name}`
      return { shown: shown.map(text), hidden: hidden.map(text) }
    }

    test('two worktree labels on one commit are both shown, and the other refs go behind +N', () => {
      assert.deepEqual(cell(), { shown: ['wt:main', 'wt:twin'], hidden: ['local:gone'] })
    })

    test('a branch that a label on the same commit already names is not shown twice', () => {
      assert.deepEqual(cell(commit('add a.txt')), { shown: ['wt:locked', 'tag:v1.0+1'], hidden: [] })
    })

    test('a commit with only remote and local refs shows them; the first tag carries +N for the other tags', () => {
      assert.deepEqual(cell(commit('add b.txt')), { shown: ['remote:origin/main'], hidden: [] })
    })

    test('more refs than slots: the rest are hidden, in the order worktree, local, remote, tag', async () => {
      const c2 = git(world.repo.main, 'rev-parse', commit('add b.txt').sha).trim()
      for (const name of ['b1', 'b2']) git(world.repo.main, 'branch', name, c2)
      for (const name of ['t1', 't2', 't3']) git(world.repo.main, 'tag', name, c2)
      const more = await world.ask('graph.commits', { workspaceId: world.ids.feature, offset: 0 })
      const c = more.commits.find((x) => x.sha === c2)!
      assert.deepEqual(cell(c), { shown: ['local:b1', 'local:b2'], hidden: ['remote:origin/main', 'tag:t1+2'] })
    })

    test('a commit with no ref and no worktree has an empty cell', () => {
      assert.deepEqual(cell(commit('add c.txt')), { shown: [], hidden: [] })
    })
  })

  describe('buildRows', () => {
    const feature = (): string => byName('feature-a').path
    const rows = () => buildRows(page.commits, wts.worktrees, statuses)
    const idOf = (subject: string): string => page.commits.find((c) => c.subject === subject)!.sha

    test('a worktree with uncommitted files gets a WIP row right above its HEAD commit; clean worktrees get none', () => {
      const ids = rows().rows.map((r) => r.id)
      assert.equal(ids.length, page.commits.length + 1)
      assert.equal(ids.filter((id) => id.startsWith('wip:')).length, 1)
      assert.equal(ids[ids.indexOf(`wip:${feature()}`) + 1], idOf('add f2.txt'))
    })

    test('the WIP row is a child of its HEAD commit: nothing comes into it, one line leaves it for the HEAD, and it carries the file count', () => {
      const wip = rows().rows.find((r) => r.kind === 'wip')!
      assert.deepEqual(wip.lane.incoming, [])
      assert.deepEqual(wip.lane.outgoing.map((o) => [o.parent, o.to !== null]), [[idOf('add f2.txt'), true]])
      assert.equal(wip.kind === 'wip' && wip.status.fileCount, 2)
    })

    test('without statuses, or with a failed one, there is no WIP row', () => {
      assert.equal(buildRows(page.commits, wts.worktrees, []).rows.length, page.commits.length)
      const failed = statuses.map((s) => ({ ...s, files: [], fileCount: 0, failed: true }))
      assert.equal(buildRows(page.commits, wts.worktrees, failed).rows.length, page.commits.length)
    })

    test('the lane count is the widest row', () => {
      const built = rows()
      assert.equal(built.maxLanes, Math.max(...built.rows.map((r) => r.lane.width)))
      assert.equal(built.maxLanes >= 2, true)
    })
  })

  describe('ownerChain', () => {
    test('is the first-parent line from the owner HEAD, WIP row first, through every loaded commit', () => {
      const { rows } = buildRows(page.commits, wts.worktrees, statuses)
      const chain = ownerChain(rows, byName('feature-a').path)
      const subjects = rows.filter((r) => chain.rows.has(r.id)).map((r) => (r.kind === 'wip' ? 'WIP' : r.commit.subject))
      assert.deepEqual(subjects, ['WIP', 'add f2.txt', 'add f1.txt', 'add b.txt', 'add a.txt', 'add README.md'])
      const f2 = page.commits.find((c) => c.subject === 'add f2.txt')!.sha
      assert.equal(chain.edges.has(`wip:${byName('feature-a').path}>${f2}`), true)
    })

    test('follows the first parent of a merge only', () => {
      const { rows } = buildRows(page.commits, wts.worktrees, statuses)
      const chain = ownerChain(rows, byName('main').path)
      const subjects = rows.filter((r) => chain.rows.has(r.id)).map((r) => (r.kind === 'wip' ? 'WIP' : r.commit.subject))
      assert.deepEqual(subjects, ['Merge branch feature-a', 'add c.txt', 'add b.txt', 'add a.txt', 'add README.md'])
    })

    test('an owner whose HEAD is not loaded has an empty chain', () => {
      const { rows } = buildRows(page.commits, wts.worktrees, statuses)
      assert.equal(ownerChain(rows, '/no/such/worktree').rows.size, 0)
    })
  })

  describe('laneEmphasis', () => {
    const subject = (id: string): string => {
      const row = built.rows.find((r) => r.id === id)!
      return row.kind === 'wip' ? 'WIP' : row.commit.subject
    }
    let built: ReturnType<typeof buildRows>
    const emphasis = (ownerPath: string) => {
      built = buildRows(page.commits, wts.worktrees, statuses)
      return laneEmphasis(built.rows, ownerChain(built.rows, ownerPath))
    }

    test('the owner line is bold from the HEAD down: its outgoing edge, the lanes it passes through and its incoming edge', () => {
      const e = emphasis(byName('main').path)
      const row = (name: string) => built.rows.find((r) => r.kind === 'commit' && r.commit.subject === name)!
      // The merge's first-parent edge is bold, its second-parent edge (into feature-a) is not.
      assert.deepEqual(e.get(row('Merge branch feature-a').id)!.outgoing, [true, false])
      // The main line passes the rows of feature-a (f2, f1) on the way to c3 and c2.
      const through = (name: string) => row(name).lane.through.map((t, i) => [subject(t.parent), e.get(row(name).id)!.through[i]])
      assert.deepEqual(through('add f2.txt').find(([parent]) => parent === 'add c.txt'), ['add c.txt', true])
      assert.deepEqual(through('add f1.txt').find(([parent]) => parent === 'add b.txt'), ['add b.txt', true])
      // And it arrives bold at the next chain commit.
      assert.equal(e.get(row('add c.txt').id)!.incoming, true)
    })

    test('a line of another worktree stays thin', () => {
      const e = emphasis(byName('main').path)
      const f2 = built.rows.find((r) => r.kind === 'commit' && r.commit.subject === 'add f2.txt')!
      assert.equal(e.get(f2.id)!.incoming, false)
      assert.equal(e.get(f2.id)!.outgoing.every((bold) => !bold), true)
    })

    test('an owner with no loaded HEAD has no bold line', () => {
      const e = emphasis('/no/such/worktree')
      assert.equal([...e.values()].some((x) => x.incoming || x.through.some(Boolean) || x.outgoing.some(Boolean)), false)
    })
  })

  describe('shouldLoadMore', () => {
    test('stops when every worktree HEAD is loaded', () => {
      assert.deepEqual(page.missingWorktrees, [])
      assert.equal(shouldLoadMore(page), false)
    })

    test('goes on while a worktree HEAD is missing, or an extra tip is pending', () => {
      assert.equal(shouldLoadMore({ ...page, missingWorktrees: [byName('twin').path] }), true)
      assert.equal(shouldLoadMore({ ...page, extraTips: [{ sha: 'a'.repeat(40), state: 'pending' }] }), true)
    })

    test('stops at the cap even when worktrees are missing, and when a page came back empty', () => {
      assert.equal(shouldLoadMore({ ...page, missingWorktrees: [byName('twin').path], capReached: true }), false)
      assert.equal(shouldLoadMore({ ...page, commits: [], missingWorktrees: [byName('twin').path] }), false)
      assert.equal(shouldLoadMore({ ...page, extraTips: [{ sha: 'a'.repeat(40), state: 'beyond-cap' }] }), false)
    })
  })

  describe('refClickPlan', () => {
    const loaded = (): Set<string> => new Set(page.commits.map((c) => c.sha))
    const unloaded = 'b'.repeat(40)

    test('a ref whose commit is loaded scrolls to it', () => {
      assert.equal(refClickPlan(page.commits[0].sha, loaded(), []), 'scroll')
    })

    test('a ref whose commit is not loaded asks for its sha as an extra tip', () => {
      assert.equal(refClickPlan(unloaded, loaded(), []), 'add-tip')
    })

    test('a tip the worker could not reach inside the cap gets a notice, and is not asked again', () => {
      assert.equal(refClickPlan(unloaded, loaded(), [{ sha: unloaded, state: 'beyond-cap' }]), 'beyond-cap')
      assert.equal(refClickPlan(unloaded, loaded(), [{ sha: unloaded, state: 'pending' }]), 'beyond-cap')
    })

    test('stash and tag shas from the Ref list are plain commit shas', () => {
      assert.equal(refClickPlan(refs.stashes[0].sha, loaded(), []), 'add-tip')
      assert.equal(refClickPlan(refs.tags[0].sha, loaded(), []), 'scroll')
    })
  })
})

describe('refresh decisions', () => {
  const status = (fileCount: number): WorktreeStatus => ({ path: '/r/main', files: [], fileCount, truncated: false, failed: false })
  const base = { fingerprint: 'a'.repeat(64), statuses: [status(0)] }

  test('reloads for a new snapshot or a moved fingerprint, updates statuses for a WIP change alone, and does nothing otherwise', () => {
    assert.equal(refreshPlan(null, base), 'reload')
    assert.equal(refreshPlan(base, { ...base }), 'none')
    assert.equal(refreshPlan(base, { ...base, statuses: [status(2)] }), 'status')
    assert.equal(refreshPlan(base, { ...base, fingerprint: 'b'.repeat(64) }), 'reload')
    assert.equal(refreshPlan(base, { ...base, fingerprint: 'b'.repeat(64), statuses: [status(2)] }), 'reload')
  })

  test('a tick runs only when the tab is visible, no load is running and the previous tick has returned', () => {
    assert.equal(tickPlan({ visible: true, loading: false, inFlight: false }), 'run')
    assert.equal(tickPlan({ visible: false, loading: false, inFlight: false }), 'skip')
    assert.equal(tickPlan({ visible: true, loading: true, inFlight: false }), 'skip')
    assert.equal(tickPlan({ visible: true, loading: false, inFlight: true }), 'skip')
  })

  test('a WIP selection survives a dirty or failed worktree and drops when the worktree is clean or gone', () => {
    const at = (path: string, fileCount: number, failed = false): WorktreeStatus => ({ path, files: [], fileCount, truncated: false, failed })
    assert.equal(wipSelected([at('/a', 2)], '/a'), true)
    assert.equal(wipSelected([at('/a', 0, true)], '/a'), true)
    assert.equal(wipSelected([at('/a', 0)], '/a'), false)
    assert.equal(wipSelected([at('/b', 2)], '/a'), false)
  })
})
