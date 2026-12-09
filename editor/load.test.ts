// Real worker handlers over real temporary repositories (test/helpers/world.ts). Long histories are
// built with `git fast-import` (test/helpers/temp-repo.ts `addEmptyCommits`).
import { afterEach, assert, beforeEach, describe, test } from 'orca/testing'
import { addEmptyCommits, createTempRepo, git, type TempRepo } from '../test/helpers/temp-repo.ts'
import { createWorld, makeAsk, WS, type World, type WorkspaceRow } from '../test/helpers/world.ts'
import { loadCommits, loadSnapshot, revealRef, type Ask } from './load.ts'

const T = 1_700_000_000

describe('loadSnapshot on the world repository', () => {
  let world: World
  beforeEach(() => {
    world = createWorld()
  })
  afterEach(() => world.cleanup())

  test('reads worktrees, refs, uncommitted files and every commit in one load', async () => {
    const snapshot = await loadSnapshot(world.ask, world.ids.feature)
    assert.equal(snapshot.worktrees.worktrees.length, 6)
    assert.deepEqual(snapshot.refs.stashes.map((s) => s.name), ['stash@{0}'])
    assert.deepEqual(snapshot.statuses.filter((s) => s.fileCount > 0).map((s) => s.fileCount), [2])
    assert.equal(snapshot.commits.length, 8)
    assert.deepEqual([snapshot.missingWorktrees, snapshot.capReached, snapshot.tips, snapshot.extraTips], [[], false, [], []])
    assert.match(snapshot.fingerprint, /^[0-9a-f]{64}$/)
    assert.equal(snapshot.fingerprint, (await world.ask('graph.status', { workspaceId: world.ids.feature })).fingerprint)
  })

  test('every request carries the tab’s own workspace id, and nothing is written to the host', async () => {
    const seen: string[] = []
    const watching: Ask = (name, input) => {
      seen.push(`${name}:${(input as { workspaceId: string }).workspaceId}`)
      return world.ask(name, input)
    }
    await loadSnapshot(watching, world.ids.feature)
    assert.deepEqual([...new Set(seen.map((s) => s.split(':')[0]))].sort(), ['graph.commits', 'graph.refs', 'graph.status', 'graph.worktrees'])
    assert.equal(seen.every((s) => s.endsWith(world.ids.feature)), true)
    assert.deepEqual(world.hostCalls.map((c) => c.method).filter((m) => m !== 'workspace.list'), [])
  })
})

describe('paging', () => {
  let repo: TempRepo
  let ask: Ask
  let calls: { offset: number; extraTips?: string[] }[]
  let feature: string
  let rows: WorkspaceRow[]

  // `main` gets `mainCommits` newer commits; `feature` stays on the first commit. The Orca side is
  // hand-built: two workspace rows and an `orca` CLI that is not installed.
  const build = (mainCommits: number): void => {
    repo = createTempRepo()
    feature = repo.addWorktree('feature')
    addEmptyCommits(repo.main, 'main', mainCommits, T)
    rows = [
      { id: WS(1), kind: 'worktree', name: 'main', path: repo.main, branch: 'main', hostId: 'local' },
      { id: WS(2), kind: 'worktree', name: 'feature', path: feature, branch: 'feature', hostId: 'local' }
    ]
    const real = makeAsk(rows, '{}').ask
    calls = []
    ask = (name, input) => {
      if (name === 'graph.commits') calls.push(input as { offset: number; extraTips?: string[] })
      return real(name, input)
    }
  }
  afterEach(() => repo.cleanup())

  test('a worktree HEAD on the second page makes a second request, and the loop stops once every HEAD is loaded', async () => {
    build(350)
    const loaded = await loadCommits(ask, WS(1), [])
    assert.deepEqual(calls.map((c) => c.offset), [0, 300])
    assert.equal(loaded.commits.length, 351)
    assert.deepEqual([loaded.missingWorktrees, loaded.capReached], [[], false])
  })

  test('one page is enough when every HEAD is on it, and a one-commit repository asks once', async () => {
    build(5)
    await loadCommits(ask, WS(1), [])
    assert.deepEqual(calls.map((c) => c.offset), [0])
  })

  test('stops at 3,000 commits, and the worktree beyond is reported as missing', async () => {
    build(3100)
    const loaded = await loadCommits(ask, WS(1), [])
    assert.equal(calls.length, 10)
    assert.equal(loaded.commits.length, 3000)
    assert.deepEqual([loaded.capReached, loaded.missingWorktrees], [true, [feature]])
  })

  test('an extra tip on a later page keeps the loop going until it is loaded, and the tip is sent on every page', async () => {
    build(350)
    // A branch that no worktree reaches, with commits older than every commit of main.
    const base = git(repo.main, 'rev-list', '--max-parents=0', 'main').trim()
    git(repo.main, 'branch', 'side', base)
    const tip = addEmptyCommits(repo.main, 'side', 3, T - 1000)
    const loaded = await loadCommits(ask, WS(1), [tip])
    assert.deepEqual(calls.map((c) => c.offset), [0, 300])
    assert.deepEqual(calls.map((c) => c.extraTips), [[tip], [tip]])
    assert.deepEqual(loaded.tips, [{ sha: tip, state: 'loaded' }])
  })

  test('no extraTips field is sent when there are none', async () => {
    build(5)
    await loadCommits(ask, WS(1), [])
    assert.equal('extraTips' in calls[0], false)
  })

  describe('revealRef', () => {
    test('a ref whose commit is loaded needs no request', async () => {
      build(5)
      const snapshot = await loadSnapshot(ask, WS(1))
      const before = calls.length
      const head = git(repo.main, 'rev-parse', 'main').trim()
      const result = await revealRef(ask, WS(1), snapshot, head)
      assert.deepEqual([result.outcome, calls.length], ['found', before])
    })

    test('a ref no worktree reaches is added as an extra tip, the commits are reloaded and it is found', async () => {
      build(5)
      const snapshot = await loadSnapshot(ask, WS(1))
      const base = git(repo.main, 'rev-list', '--max-parents=0', 'main').trim()
      git(repo.main, 'branch', 'side', base)
      const tip = addEmptyCommits(repo.main, 'side', 2, T - 1000)
      assert.equal(snapshot.commits.some((c) => c.sha === tip), false)

      const result = await revealRef(ask, WS(1), snapshot, tip)
      assert.equal(result.outcome, 'found')
      assert.deepEqual(result.snapshot.extraTips, [tip])
      assert.equal(result.snapshot.commits.some((c) => c.sha === tip), true)
      assert.equal(result.snapshot.worktrees, snapshot.worktrees) // only the commits were reloaded
    })

    test('a ref past the 3,000-commit cap says so, keeps its tip so it is not asked again, and asks nothing the second time', async () => {
      build(3100)
      const snapshot = await loadSnapshot(ask, WS(1))
      const base = git(repo.main, 'rev-list', '--max-parents=0', 'main').trim()
      git(repo.main, 'branch', 'side', base)
      const tip = addEmptyCommits(repo.main, 'side', 1, T - 1000)

      const first = await revealRef(ask, WS(1), snapshot, tip)
      assert.deepEqual([first.outcome, first.snapshot.extraTips], ['beyond-cap', [tip]])
      const before = calls.length
      const second = await revealRef(ask, WS(1), first.snapshot, tip)
      assert.deepEqual([second.outcome, calls.length], ['beyond-cap', before])
    })
  })
})
