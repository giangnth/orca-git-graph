// Host result fixtures are hand-built from the shapes in the Orca 1.4.294 host API reference
// (host-api.md: `workspace.readContext`, `workspace.list`, `editor.open`, `notifications.show`)
// and from the real `workspace.readContext` output of the 2026-12-08 spike
// ({ workspaceId: 'identity:wt2:local:<uuid>', branch, displayName, terminals: [] }).
// The ids, names and branches are fabricated. The worktree path is a real temp repo
// (test/helpers/temp-repo.ts), so `ensureSentinel` runs for real.
// The graph request tests also hand-build `workspace.list` rows with `status`
// ({ state, unread, terminalCount, lastActivityAt }, host-api.md `workspace.list`), and read the
// Orca CLI output from test/fixtures/orca-worktree-list.json through an injected command runner.
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { afterEach, assert, beforeEach, describe, mockHost, mountWorker, test } from 'orca/testing'
import { createTempRepo, git, type TempRepo } from '../test/helpers/temp-repo.ts'
import type { RunCommand } from './orca-meta.ts'
import * as worker from './worker.ts'

const COMMAND = 'worktree-graph.open'
const FEATURE_ID = 'identity:wt2:local:11111111-1111-4111-8111-111111111111'
const FOLDER_ID = 'identity:folder:local:22222222-2222-4222-8222-222222222222'

describe('worktree-graph.open', () => {
  let repo: TempRepo
  let featurePath: string
  let folderPath: string

  beforeEach(() => {
    repo = createTempRepo()
    featurePath = repo.addWorktree('feature')
    folderPath = join(repo.main, '..', 'plain-folder')
  })
  afterEach(() => repo.cleanup())

  type Row = { id: string; kind: 'worktree' | 'folder'; name: string; path: string; branch: string | null; hostId: string | null }
  const featureRow = (): Row => ({
    id: FEATURE_ID,
    kind: 'worktree',
    name: 'feature',
    path: featurePath,
    branch: 'feature',
    hostId: 'local'
  })

  const mount = async (focusedId: string | null, rows: Row[]) => {
    const host = mockHost({
      results: {
        'workspace.readContext':
          focusedId === null ? null : { workspaceId: focusedId, branch: 'feature', displayName: 'feature', terminals: [] },
        'workspace.list': { workspaces: rows, truncated: false },
        'editor.open': { opened: true },
        'notifications.show': { delivered: true }
      }
    })
    return mountWorker(worker, { host })
  }

  test('opens .orca-graph in the focused worktree and writes the sentinel', async () => {
    const w = await mount(FEATURE_ID, [featureRow()])
    await w.command(COMMAND)
    assert.deepEqual(w.host.callsOf('editor.open'), [{ workspaceId: FEATURE_ID, path: '.orca-graph' }])
    assert.equal(w.host.callsOf('notifications.show').length, 0)
    assert.equal(existsSync(join(featurePath, '.orca-graph')), true)
    assert.equal(git(featurePath, 'status', '--porcelain'), '')
    assert.deepEqual(w.refusals, [])
  })

  test('finds the focused row among several workspaces by id', async () => {
    const other: Row = { ...featureRow(), id: 'identity:wt2:local:33333333-3333-4333-8333-333333333333', path: repo.main }
    const w = await mount(FEATURE_ID, [other, featureRow()])
    await w.command(COMMAND)
    assert.deepEqual(w.host.callsOf('editor.open'), [{ workspaceId: FEATURE_ID, path: '.orca-graph' }])
    assert.equal(existsSync(join(repo.main, '.orca-graph')), false)
  })

  test('a folder workspace gets a notification and no editor tab', async () => {
    const folder: Row = { id: FOLDER_ID, kind: 'folder', name: 'plain-folder', path: folderPath, branch: null, hostId: 'local' }
    const w = await mount(FOLDER_ID, [featureRow(), folder])
    await w.command(COMMAND)
    assert.equal(w.host.callsOf('notifications.show').length, 1)
    assert.equal(w.host.callsOf('editor.open').length, 0)
    assert.equal(existsSync(join(folderPath, '.orca-graph')), false)
    assert.deepEqual(w.refusals, [])
  })

  test('no focused workspace gets a notification and no editor tab', async () => {
    const w = await mount(null, [featureRow()])
    await w.command(COMMAND)
    assert.equal(w.host.callsOf('notifications.show').length, 1)
    assert.equal(w.host.callsOf('editor.open').length, 0)
  })

  test('a focused id missing from workspace.list gets a notification and no editor tab', async () => {
    const w = await mount('identity:wt2:local:99999999-9999-4999-8999-999999999999', [featureRow()])
    await w.command(COMMAND)
    assert.equal(w.host.callsOf('notifications.show').length, 1)
    assert.equal(w.host.callsOf('editor.open').length, 0)
  })

  test('a worktree on another host gets a notification and no editor tab', async () => {
    const remote: Row = { ...featureRow(), hostId: 'ssh:build-box' }
    const w = await mount(FEATURE_ID, [remote])
    await w.command(COMMAND)
    assert.equal(w.host.callsOf('notifications.show').length, 1)
    assert.equal(w.host.callsOf('editor.open').length, 0)
    assert.equal(existsSync(join(featurePath, '.orca-graph')), false)
  })
})


const FIXTURE = readFileSync(new URL('../test/fixtures/orca-worktree-list.json', import.meta.url), 'utf8')
const WS = (n: number): string => `identity:wt2:local:0000000${n}-0000-4000-8000-00000000000${n}`
const NOW = Math.floor(Date.now() / 1000)

type ListRow = {
  id: string
  kind: 'worktree' | 'folder'
  name: string
  path: string
  branch: string | null
  hostId: string | null
  status?: { state: 'working' | 'permission' | 'done' | 'active' | 'inactive'; unread: boolean; terminalCount: number; lastActivityAt: number | null }
}
type Answered = { code?: string; message?: string }
const failure = async (request: Promise<unknown>): Promise<Answered> => request.then(() => ({}), (error: Answered) => error)

describe('graph requests', () => {
  let repo: TempRepo
  let feature: string
  let detached: string
  let gone: string
  let rows: ListRow[]

  beforeEach(() => {
    repo = createTempRepo()
    feature = repo.addWorktree('feature')
    repo.commitFile(feature, 'f.txt', 'f\n', NOW + 10)
    detached = join(repo.root, 'detached')
    git(repo.main, 'worktree', 'add', '-q', '--detach', detached)
    gone = repo.addWorktree('gone')
    rmSync(gone, { recursive: true })
    // Orca manages main, feature and gone. It does not manage `detached`.
    rows = [
      { id: WS(1), kind: 'worktree', name: 'main', path: repo.main, branch: 'main', hostId: 'local', status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: null } },
      { id: WS(2), kind: 'worktree', name: 'feature', path: feature, branch: 'feature', hostId: 'local', status: { state: 'working', unread: true, terminalCount: 2, lastActivityAt: 1700000000000 } },
      { id: WS(3), kind: 'worktree', name: 'gone', path: gone, branch: 'gone', hostId: 'local' },
      { id: WS(9), kind: 'folder', name: 'plain', path: join(repo.root, 'plain'), branch: null, hostId: 'local' }
    ]
  })
  afterEach(() => repo.cleanup())

  const cliOutput = (): string =>
    FIXTURE.replaceAll('{{main}}', repo.main).replaceAll('{{feature}}', feature).replaceAll('{{child}}', gone)

  /** Mounts the handlers with an injected `orca` CLI runner, on a host whose API minor version is `minor`. */
  const mount = async (options: { run?: RunCommand; minor?: number; editorOpen?: () => unknown } = {}) => {
    const host = mockHost({
      results: {
        'workspace.list': { workspaces: rows, truncated: false },
        'workspace.open': { opened: true },
        'editor.open': options.editorOpen ?? { opened: true }
      }
    })
    const run = options.run ?? (async () => cliOutput())
    const activate = (orca: OrcaWorkerApi): void =>
      worker.registerHandlers(options.minor === undefined ? orca : { ...orca, api: { major: 1, minor: options.minor } }, { runCommand: run })
    return mountWorker({ default: activate }, { host })
  }

  test('every request name has a handler, and the manifest capabilities are enough for all of them', async () => {
    const w = await mount()
    const sha = git(repo.main, 'rev-parse', 'HEAD').trim()
    const inputs: [string, object][] = [
      ['graph.worktrees', { workspaceId: WS(1) }],
      ['graph.commits', { workspaceId: WS(1), offset: 0 }],
      ['graph.refs', { workspaceId: WS(1) }],
      ['graph.status', { workspaceId: WS(1) }],
      ['graph.commit', { workspaceId: WS(1), sha }],
      ['graph.diff', { workspaceId: WS(1), source: { kind: 'commit', sha }, path: 'README.md', mode: 'file' }],
      ['graph.openFile', { workspaceId: WS(2), path: 'f.txt' }],
      ['graph.discard', { workspaceId: WS(2), worktree: feature, path: 'f.txt', code: ' M' }],
      ['graph.pushTargets', { workspaceId: WS(1), sha }],
      ['graph.push', { workspaceId: WS(1), sha, branch: 'main' }],
      ['worktree.open', { path: feature }]
    ]
    for (const [name, input] of inputs) {
      const error = await failure(w.request(name as never, input as never))
      assert.equal(error.code, undefined, `${name}: ${error.message}`)
    }
    assert.deepEqual(w.refusals, [])
  })

  test('the real worker module also registers the handlers', async () => {
    const host = mockHost({ results: { 'workspace.list': { workspaces: rows, truncated: false } } })
    const w = await mountWorker(worker, { host })
    const answer = await w.request('graph.commits', { workspaceId: WS(1), offset: 0 })
    assert.equal(answer.commits.length > 0, true)
    assert.deepEqual(w.refusals, [])
  })

  test('graph.worktrees joins git, Orca workspaces, agent status and the orca CLI', async () => {
    const w = await mount()
    const answer = await w.request('graph.worktrees', { workspaceId: WS(2) })
    assert.equal(answer.metaAvailable, true)
    assert.equal(answer.agentStatusAvailable, true)
    assert.deepEqual(w.host.callsOf('workspace.list'), [{ includeStatus: true }])

    const byPath = new Map(answer.worktrees.map((x) => [x.path, x]))
    assert.equal(answer.worktrees.length, 4)
    const main = byPath.get(repo.main)!
    assert.deepEqual([main.isMain, main.workspaceId, main.agentStatus, main.workspaceStatus, main.parentPath], [true, WS(1), 'inactive', 'in-progress', null])
    const feat = byPath.get(feature)!
    assert.deepEqual([feat.workspaceId, feat.agentStatus, feat.workspaceStatus, feat.parentPath], [WS(2), 'working', 'todo', repo.main])
    const unmanaged = byPath.get(detached)!
    assert.deepEqual([unmanaged.detached, unmanaged.workspaceId, unmanaged.agentStatus, unmanaged.workspaceStatus], [true, null, null, null])
    const prunable = byPath.get(gone)!
    assert.deepEqual([prunable.prunable, prunable.workspaceId, prunable.workspaceStatus, prunable.parentPath], [true, WS(3), 'completed', feature])
  })

  test('the Orca row is found by realpath: a workspace path through a symlink still joins', async () => {
    const link = join(repo.root, 'link-to-feature')
    symlinkSync(feature, link)
    rows[1] = { ...rows[1], path: link }
    const w = await mount()
    const answer = await w.request('graph.worktrees', { workspaceId: WS(2) })
    assert.equal(answer.worktrees.find((x) => x.path === feature)?.workspaceId, WS(2))
  })

  test('a host without agent status (API 1.6) is asked for no status and the answer says so', async () => {
    // An older host never returns `status` on a row, so the rows here carry none.
    rows = rows.map(({ status: _status, ...row }) => row)
    const w = await mount({ minor: 6 })
    const answer = await w.request('graph.worktrees', { workspaceId: WS(2) })
    assert.deepEqual(w.host.callsOf('workspace.list'), [undefined])
    assert.equal(answer.agentStatusAvailable, false)
    assert.deepEqual(answer.worktrees.map((x) => x.agentStatus), [null, null, null, null])
    assert.equal(answer.worktrees.find((x) => x.path === feature)?.workspaceId, WS(2))
  })

  test('without the orca CLI the answer has no workspace status and no parent, and still lists every worktree', async () => {
    const missing: RunCommand = async () => {
      throw Object.assign(new Error('spawn orca ENOENT'), { code: 'ENOENT' })
    }
    const w = await mount({ run: missing })
    const answer = await w.request('graph.worktrees', { workspaceId: WS(2) })
    assert.equal(answer.metaAvailable, false)
    assert.equal(answer.worktrees.length, 4)
    assert.deepEqual(answer.worktrees.map((x) => [x.workspaceStatus, x.parentPath]), [[null, null], [null, null], [null, null], [null, null]])
    assert.equal(answer.worktrees.find((x) => x.path === feature)?.agentStatus, 'working')
  })

  test('the orca CLI is asked about the repository by its main worktree', async () => {
    const calls: string[][] = []
    const w = await mount({
      run: async (_file, args) => {
        calls.push(args)
        return cliOutput()
      }
    })
    await w.request('graph.worktrees', { workspaceId: WS(2) })
    assert.deepEqual(calls, [['worktree', 'list', '--repo', `path:${repo.main}`, '--limit', '1000', '--json']])
  })

  test('a folder workspace, a remote workspace and an unknown id are refused with invalid_params', async () => {
    rows.push({ id: WS(8), kind: 'worktree', name: 'remote', path: feature, branch: 'feature', hostId: 'ssh:build-box' })
    const w = await mount()
    for (const workspaceId of [WS(9), WS(8), 'identity:wt2:local:nope']) {
      assert.equal((await failure(w.request('graph.worktrees', { workspaceId }))).code, 'invalid_params', workspaceId)
      assert.equal((await failure(w.request('graph.commits', { workspaceId, offset: 0 }))).code, 'invalid_params', workspaceId)
    }
  })

  test('graph.commits pages from the worktree heads and refuses a bad offset', async () => {
    const w = await mount()
    const first = await w.request('graph.commits', { workspaceId: WS(2), offset: 0 })
    assert.deepEqual(first.commits.map((c) => c.subject), ['add f.txt', 'add README.md'])
    assert.deepEqual(first.commits[0].worktrees, [feature])
    assert.deepEqual(first.missingWorktrees, [])
    assert.equal((await failure(w.request('graph.commits', { workspaceId: WS(2), offset: -1 }))).code, 'invalid_params')
  })

  test('graph.commits takes extra tips and refuses one that is not a full sha with invalid_params', async () => {
    git(repo.main, 'branch', 'lonely')
    git(repo.main, 'update-ref', 'refs/heads/lonely', git(repo.main, 'commit-tree', '-p', 'HEAD', '-m', 'unreachable', 'HEAD^{tree}').trim())
    const tip = git(repo.main, 'rev-parse', 'lonely').trim()
    const w = await mount()
    const without = await w.request('graph.commits', { workspaceId: WS(2), offset: 0 })
    assert.equal(without.commits.some((c) => c.sha === tip), false)
    const withTip = await w.request('graph.commits', { workspaceId: WS(2), offset: 0, extraTips: [tip] })
    assert.equal(withTip.commits.some((c) => c.sha === tip), true)
    assert.deepEqual(withTip.extraTips, [{ sha: tip, state: 'loaded' }])
    assert.equal((await failure(w.request('graph.commits', { workspaceId: WS(2), offset: 0, extraTips: ['main'] }))).code, 'invalid_params')
  })

  test('graph.status lists the uncommitted files of the managed and the unmanaged worktrees, and skips the prunable one', async () => {
    writeFileSync(join(feature, 'f.txt'), 'changed\n')
    writeFileSync(join(detached, 'new.txt'), 'n\n')
    const w = await mount()
    const answer = await w.request('graph.status', { workspaceId: WS(2) })
    const byPath = new Map(answer.statuses.map((s) => [s.path, s]))
    assert.deepEqual([...byPath.keys()].sort(), [repo.main, feature, detached].sort())
    assert.deepEqual(byPath.get(feature)!.files, [{ code: ' M', path: 'f.txt', oldPath: null }])
    assert.deepEqual(byPath.get(detached)!.files, [{ code: '??', path: 'new.txt', oldPath: null }])
    assert.deepEqual(byPath.get(repo.main)!.files, [])
    assert.match(answer.fingerprint, /^[0-9a-f]{64}$/)
    const before = answer.fingerprint
    writeFileSync(join(feature, 'later.txt'), 'later\n')
    assert.equal((await w.request('graph.status', { workspaceId: WS(2) })).fingerprint, before)
    repo.commitFile(feature, 'c.txt', 'c\n', NOW + 20)
    assert.notEqual((await w.request('graph.status', { workspaceId: WS(2) })).fingerprint, before)
    assert.equal((await failure(w.request('graph.status', { workspaceId: WS(9) }))).code, 'invalid_params')
  })

  test('graph.refs, graph.commit and graph.diff answer for the workspace repository', async () => {
    const w = await mount()
    const refs = await w.request('graph.refs', { workspaceId: WS(2) })
    assert.deepEqual(refs.local.map((r) => r.name), ['feature', 'gone', 'main'])
    const sha = git(feature, 'rev-parse', 'HEAD').trim()
    const detail = await w.request('graph.commit', { workspaceId: WS(2), sha })
    assert.deepEqual(detail.files.map((f) => f.path), ['f.txt'])
    const diff = await w.request('graph.diff', { workspaceId: WS(2), source: { kind: 'commit', sha }, path: 'f.txt', mode: 'file' })
    assert.equal(diff.patch.includes('+f'), true)
    assert.deepEqual([diff.binary, diff.collapsed, diff.truncated, diff.openable], [false, false, false, true])
    assert.equal((await failure(w.request('graph.commit', { workspaceId: WS(2), sha: 'HEAD' }))).code, 'invalid_params')
  })

  test('graph.diff reads a worktree source in that worktree and marks openable only for the owner worktree', async () => {
    writeFileSync(join(feature, 'f.txt'), 'changed\n')
    const w = await mount()
    const owned = await w.request('graph.diff', { workspaceId: WS(2), source: { kind: 'worktree', path: feature }, path: 'f.txt', mode: 'file' })
    assert.equal(owned.patch.includes('+changed'), true)
    assert.equal(owned.openable, true)
    const foreign = await w.request('graph.diff', { workspaceId: WS(1), source: { kind: 'worktree', path: feature }, path: 'f.txt', mode: 'file' })
    assert.equal(foreign.patch.includes('+changed'), true)
    assert.equal(foreign.openable, false)
  })

  test('graph.diff computes openable for a commit source from the owner worktree, not the commit', async () => {
    const sha = git(feature, 'rev-parse', 'HEAD').trim()
    const w = await mount()
    const present = await w.request('graph.diff', { workspaceId: WS(2), source: { kind: 'commit', sha }, path: 'f.txt', mode: 'file' })
    assert.equal(present.openable, true)
    rmSync(join(feature, 'f.txt'))
    const absent = await w.request('graph.diff', { workspaceId: WS(2), source: { kind: 'commit', sha }, path: 'f.txt', mode: 'file' })
    assert.equal(absent.openable, false)
  })

  test('graph.diff refuses a prunable, a bare and a foreign worktree source with invalid_params', async () => {
    const w = await mount()
    const prunable = await failure(w.request('graph.diff', { workspaceId: WS(1), source: { kind: 'worktree', path: gone }, path: 'f.txt', mode: 'file' }))
    assert.equal(prunable.code, 'invalid_params')

    const foreignRepo = createTempRepo()
    try {
      const foreign = await failure(
        w.request('graph.diff', { workspaceId: WS(1), source: { kind: 'worktree', path: foreignRepo.main }, path: 'README.md', mode: 'file' })
      )
      assert.equal(foreign.code, 'invalid_params')
    } finally {
      foreignRepo.cleanup()
    }

    const bare = createTempRepo({ bare: true })
    try {
      rows = [{ id: WS(1), kind: 'worktree', name: 'bare', path: bare.main, branch: null, hostId: 'local' }]
      const bareWorker = await mount()
      const answer = await failure(
        bareWorker.request('graph.diff', { workspaceId: WS(1), source: { kind: 'worktree', path: bare.main }, path: 'README.md', mode: 'file' })
      )
      assert.equal(answer.code, 'invalid_params')
    } finally {
      bare.cleanup()
    }
  })

  test('graph.diff refuses an absolute path or one with .. with invalid_params', async () => {
    const w = await mount()
    const sha = git(feature, 'rev-parse', 'HEAD').trim()
    for (const path of [join(feature, 'f.txt'), '../escape.txt', 'a/../../b.txt']) {
      const answer = await failure(w.request('graph.diff', { workspaceId: WS(2), source: { kind: 'commit', sha }, path, mode: 'file' }))
      assert.equal(answer.code, 'invalid_params', path)
    }
  })

  test('graph.openFile opens a real file of a managed worktree', async () => {
    const w = await mount()
    assert.deepEqual(await w.request('graph.openFile', { workspaceId: WS(2), path: 'f.txt' }), { opened: true })
    assert.deepEqual(w.host.callsOf('editor.open'), [{ workspaceId: WS(2), path: 'f.txt' }])
  })

  test('graph.openFile answers missing for a file that is gone and not-file for a directory', async () => {
    mkdirSync(join(feature, 'subdir'))
    const w = await mount()
    assert.deepEqual(await w.request('graph.openFile', { workspaceId: WS(2), path: 'nope.txt' }), { opened: false, reason: 'missing' })
    assert.deepEqual(await w.request('graph.openFile', { workspaceId: WS(2), path: 'subdir' }), { opened: false, reason: 'not-file' })
    assert.equal(w.host.callsOf('editor.open').length, 0)
  })

  test('graph.openFile answers not-managed for a folder workspace and an unknown id', async () => {
    const w = await mount()
    for (const workspaceId of [WS(9), 'identity:wt2:local:nope']) {
      assert.deepEqual(await w.request('graph.openFile', { workspaceId, path: 'f.txt' }), { opened: false, reason: 'not-managed' })
    }
    assert.equal(w.host.callsOf('editor.open').length, 0)
  })

  test('graph.openFile answers outside for an absolute path, .. and a symlink escape', async () => {
    symlinkSync(join(repo.main, 'README.md'), join(feature, 'escape'))
    const w = await mount()
    for (const path of [join(feature, 'f.txt'), '../escape.txt', 'escape']) {
      assert.deepEqual(await w.request('graph.openFile', { workspaceId: WS(2), path }), { opened: false, reason: 'outside' }, path)
    }
    assert.equal(w.host.callsOf('editor.open').length, 0)
  })

  test('graph.openFile answers unavailable when the host refuses to open the editor', async () => {
    const w = await mount({
      editorOpen: async () => {
        throw new Error('no editor')
      }
    })
    assert.deepEqual(await w.request('graph.openFile', { workspaceId: WS(2), path: 'f.txt' }), { opened: false, reason: 'unavailable' })
  })

  test('worktree.open opens the workspace of an Orca-managed worktree', async () => {
    const w = await mount()
    assert.deepEqual(await w.request('worktree.open', { path: feature }), { opened: true })
    assert.deepEqual(w.host.callsOf('workspace.open'), [{ workspaceId: WS(2) }])
  })

  test('worktree.open finds the workspace by realpath', async () => {
    const link = join(repo.root, 'link-to-feature')
    symlinkSync(feature, link)
    const w = await mount()
    assert.deepEqual(await w.request('worktree.open', { path: link }), { opened: true })
    assert.deepEqual(w.host.callsOf('workspace.open'), [{ workspaceId: WS(2) }])
  })

  test('worktree.open refuses a worktree Orca does not manage, without calling the host', async () => {
    const w = await mount()
    assert.deepEqual(await w.request('worktree.open', { path: detached }), { opened: false, reason: 'not-managed' })
    assert.equal(w.host.callsOf('workspace.open').length, 0)
    assert.deepEqual(w.refusals, [])
  })
})

describe('git write requests', () => {
  let repo: TempRepo
  let origin: string
  let feature: string

  beforeEach(() => {
    repo = createTempRepo()
    origin = repo.addOrigin()
    feature = repo.addWorktree('feature')
    repo.commitFile(feature, 'f.txt', 'f\n')
  })
  afterEach(() => repo.cleanup())

  const TARGET = { branch: 'main', remote: 'origin', remoteRef: 'refs/heads/main', label: 'origin/main' }

  const mount = async () => {
    const host = mockHost({
      results: {
        'workspace.list': {
          workspaces: [
            { id: WS(1), kind: 'worktree', name: 'main', path: repo.main, branch: 'main', hostId: 'local' },
            { id: WS(2), kind: 'worktree', name: 'feature', path: feature, branch: 'feature', hostId: 'local' },
            { id: WS(9), kind: 'folder', name: 'plain', path: join(repo.root, 'plain'), branch: null, hostId: 'local' }
          ],
          truncated: false
        }
      }
    })
    const run: RunCommand = async () => {
      throw Object.assign(new Error('spawn orca ENOENT'), { code: 'ENOENT' })
    }
    const activate = (orca: OrcaWorkerApi): void => worker.registerHandlers(orca, { runCommand: run })
    return mountWorker({ default: activate }, { host })
  }

  test('graph.discard returns one file of a worktree to HEAD', async () => {
    writeFileSync(join(feature, 'f.txt'), 'changed\n')
    const w = await mount()
    assert.deepEqual(await w.request('graph.discard', { workspaceId: WS(2), worktree: feature, path: 'f.txt', code: ' M' }), { discarded: true })
    assert.equal(readFileSync(join(feature, 'f.txt'), 'utf8'), 'f\n')
  })

  test('graph.discard refuses a code the file no longer has and writes nothing', async () => {
    writeFileSync(join(feature, 'f.txt'), 'changed\n')
    const w = await mount()
    assert.deepEqual(await w.request('graph.discard', { workspaceId: WS(2), worktree: feature, path: 'f.txt', code: 'D ' }), {
      discarded: false,
      reason: 'changed'
    })
    assert.equal(readFileSync(join(feature, 'f.txt'), 'utf8'), 'changed\n')
  })

  test('graph.discard refuses a worktree this repository does not have, and a path out of it', async () => {
    const w = await mount()
    const foreign = await failure(w.request('graph.discard', { workspaceId: WS(2), worktree: join(repo.root, 'elsewhere'), path: 'f.txt', code: ' M' }))
    assert.equal(foreign.code, 'invalid_params')
    const escape = await failure(w.request('graph.discard', { workspaceId: WS(2), worktree: feature, path: '../f.txt', code: ' M' }))
    assert.equal(escape.code, 'invalid_params')
  })

  test('graph.pushTargets answers the upstream of a commit the branch holds', async () => {
    const before = git(repo.main, 'rev-parse', 'HEAD').trim()
    repo.commitFile(repo.main, 'a.txt', 'a\n')
    const tip = git(repo.main, 'rev-parse', 'HEAD').trim()
    const w = await mount()
    assert.deepEqual(await w.request('graph.pushTargets', { workspaceId: WS(1), sha: tip }), { ok: true, ...TARGET })
    assert.deepEqual(await w.request('graph.pushTargets', { workspaceId: WS(1), sha: before }), { ok: false, reason: 'already-pushed' })
  })

  test('graph.push sends the commit to the upstream and refuses another branch', async () => {
    repo.commitFile(repo.main, 'a.txt', 'a\n')
    const tip = git(repo.main, 'rev-parse', 'HEAD').trim()
    const w = await mount()
    assert.deepEqual(await w.request('graph.push', { workspaceId: WS(1), sha: tip, branch: 'feature' }), {
      pushed: false,
      reason: 'branch-changed',
      message: null
    })
    assert.deepEqual(await w.request('graph.push', { workspaceId: WS(1), sha: tip, branch: 'main' }), { pushed: true, label: 'origin/main' })
    assert.equal(git(origin, 'rev-parse', 'refs/heads/main').trim(), tip)
  })

  test('graph.pushTargets refuses a sha that is not a full id and a folder workspace', async () => {
    const w = await mount()
    const sha = git(repo.main, 'rev-parse', 'HEAD').trim()
    assert.equal((await failure(w.request('graph.pushTargets', { workspaceId: WS(1), sha: 'HEAD' }))).code, 'invalid_params')
    assert.equal((await failure(w.request('graph.pushTargets', { workspaceId: WS(9), sha }))).code, 'invalid_params')
  })
})
