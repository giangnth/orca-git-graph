// Runs the real worker (src/worker.ts) against a temporary repository, with no Orca around it.
// The fake `orca` below answers only the host calls the worker makes; the repository is real git
// under os.tmpdir(). Exits 1 on the first failed check, 0 when every check passes.
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { shouldLoadMore } from '../editor/logic.ts'
import { listWorktrees } from '../src/git.ts'
import * as worker from '../src/worker.ts'
import { addEmptyCommits, createTempRepo, git } from '../test/helpers/temp-repo.ts'

const MAIN_ID = 'identity:wt2:local:11111111-1111-4111-8111-111111111111'
const FEATURE_ID = 'identity:wt2:local:22222222-2222-4222-8222-222222222222'
const T = 1_700_000_000

const repo = createTempRepo()
const feature = repo.addWorktree('feature')
addEmptyCommits(repo.main, 'main', 350, T)
const rows = [
  { id: MAIN_ID, kind: 'worktree', name: 'main', path: repo.main, branch: 'main', hostId: 'local' },
  { id: FEATURE_ID, kind: 'worktree', name: 'feature', path: feature, branch: 'feature', hostId: 'local' }
]
const context = { workspaceId: MAIN_ID, branch: 'main', displayName: 'main', terminals: [] }

const handlers = new Map()
const hostCalls = []
let command = null
let opened = null
let notice = null

const fake = {
  api: { major: 1, minor: 10 },
  panels: { handle: (name, handler) => handlers.set(name, handler) },
  commands: { register: (_id, run) => (command = run) },
  host: {
    has: () => true,
    call: async (method, input) => {
      hostCalls.push(method)
      if (method === 'workspace.readContext') return context
      if (method === 'workspace.list') return { workspaces: rows, truncated: false }
      if (method === 'editor.open') {
        opened = input
        return { opened: true }
      }
      if (method === 'notifications.show') {
        notice = input
        return { delivered: true }
      }
      throw new Error(`unexpected host call: ${method}`)
    }
  }
}

const request = async (name, input) => {
  const handler = handlers.get(name)
  assert.equal(typeof handler, 'function', `${name} has no handler`)
  return JSON.parse(JSON.stringify(await handler(input)))
}

const checks = []
const check = (name, run) => {
  const result = run()
  checks.push(name)
  return result
}
const checkAsync = async (name, run) => {
  const result = await run()
  checks.push(name)
  return result
}

const main = async () => {
  worker.default(fake)
  assert.equal(typeof command, 'function', 'worktree-graph.open was not registered')
  await command()
  check('open writes .orca-graph and opens it', () => {
    assert.equal(existsSync(join(repo.main, '.orca-graph')), true)
    assert.equal(opened?.path, '.orca-graph')
    assert.equal(opened?.workspaceId, MAIN_ID)
    assert.equal(notice, null)
    assert.equal(git(repo.main, 'status', '--porcelain'), '')
  })

  const first = await checkAsync('graph.status answers a 64-hex fingerprint and statuses', async () => {
    const answer = await request('graph.status', { workspaceId: MAIN_ID })
    assert.match(answer.fingerprint, /^[0-9a-f]{64}$/)
    assert.equal(answer.statuses.length, 2)
    return answer
  })

  let pages = 0
  await checkAsync('graph.commits pages until every worktree HEAD is loaded', async () => {
    const all = []
    let page = null
    let offset = 0
    do {
      page = await request('graph.commits', { workspaceId: MAIN_ID, offset })
      all.push(...page.commits)
      offset += page.commits.length
      pages++
      assert.equal(pages < 20, true, 'pagination did not stop')
    } while (shouldLoadMore(page))
    assert.equal(page.missingWorktrees.length, 0)
    assert.equal(pages >= 2, true, 'the feature HEAD was expected on a later page')
    const loaded = new Set(all.map((c) => c.sha))
    const heads = (await listWorktrees(repo.main)).map((w) => w.head).filter((head) => head !== null)
    assert.equal(heads.every((head) => loaded.has(head)), true)
  })

  await checkAsync('a dirty file keeps the fingerprint and moves the status count', async () => {
    writeFileSync(join(feature, 'dirty.txt'), 'd\n')
    const answer = await request('graph.status', { workspaceId: MAIN_ID })
    assert.equal(answer.fingerprint, first.fingerprint)
    assert.equal(answer.statuses.find((s) => s.path === feature)?.fileCount, 1)
  })

  await checkAsync('a commit moves the fingerprint', async () => {
    repo.commitFile(repo.main, 'committed.txt', 'c\n', T + 1000)
    const answer = await request('graph.status', { workspaceId: MAIN_ID })
    assert.notEqual(answer.fingerprint, first.fingerprint)
  })

  await checkAsync('graph.diff answers a patch for a commit file', async () => {
    const root = git(repo.main, 'rev-list', '--max-parents=0', 'HEAD').trim()
    const diff = await request('graph.diff', { workspaceId: MAIN_ID, source: { kind: 'commit', sha: root }, path: 'README.md', mode: 'file' })
    assert.equal(diff.binary, false)
    assert.equal(diff.patch.includes('README'), true)
    assert.equal(diff.openable, true)
  })

  return { checks, pages, hostCalls: [...new Set(hostCalls)] }
}

let report
try {
  report = await main()
  console.log(JSON.stringify(report, null, 2))
} finally {
  repo.cleanup()
}
