// The Orca CLI output comes from test/fixtures/orca-worktree-list.json: hand-built, with the field
// names and types of the real `orca worktree list --json` output (its `_source` key says so). The
// paths in it are placeholders that each test replaces with the paths of a temp repo
// (test/helpers/temp-repo.ts). The CLI path is tested twice: with an injected command runner, and
// with a real executable script in the temp directory that prints the fixture.
import { chmodSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, assert, beforeEach, describe, test } from 'orca/testing'
import { createTempRepo, type TempRepo } from '../test/helpers/temp-repo.ts'
import { ORCA_FALLBACK, readOrcaMeta, type RunCommand } from './orca-meta.ts'
import { workspaceStatusToShow } from './protocol.ts'

const FIXTURE = readFileSync(new URL('../test/fixtures/orca-worktree-list.json', import.meta.url), 'utf8')

describe('readOrcaMeta', () => {
  let repo: TempRepo
  let feature: string
  let child: string
  let fixture: string

  beforeEach(() => {
    repo = createTempRepo()
    feature = repo.addWorktree('feature')
    child = repo.addWorktree('child')
    fixture = FIXTURE.replaceAll('{{main}}', repo.main).replaceAll('{{feature}}', feature).replaceAll('{{child}}', child)
  })
  afterEach(() => repo.cleanup())

  const answering =
    (stdout: string): RunCommand =>
    async () =>
      stdout

  test('reads workspace status and parent path of every worktree, keyed by realpath', async () => {
    const result = await readOrcaMeta(repo.main, answering(fixture))
    assert.equal(result.available, true)
    if (!result.available) return
    assert.deepEqual([...result.byPath], [
      [repo.main, { workspaceStatus: 'in-progress', parentPath: null }],
      [feature, { workspaceStatus: 'todo', parentPath: repo.main }],
      [child, { workspaceStatus: 'completed', parentPath: feature }]
    ])
  })

  test('a path through a symlink (like /var for /private/var) is keyed by its real path', async () => {
    const link = join(repo.root, 'link-to-feature')
    symlinkSync(feature, link)
    const result = await readOrcaMeta(repo.main, answering(fixture.replaceAll(feature, link)))
    assert.equal(result.available && result.byPath.has(feature), true)
    assert.equal(result.available && result.byPath.has(link), false)
    assert.equal(result.available && result.byPath.get(child)?.parentPath, feature)
  })

  test('asks for the repository by its main worktree path, up to 1000 worktrees, as JSON', async () => {
    const calls: { file: string; args: string[] }[] = []
    await readOrcaMeta(repo.main, async (file, args) => {
      calls.push({ file, args })
      return fixture
    })
    assert.deepEqual(calls, [
      { file: 'orca', args: ['worktree', 'list', '--repo', `path:${repo.main}`, '--limit', '1000', '--json'] }
    ])
  })

  test('a parent that is not in the list gives a null parent path', async () => {
    const orphan = fixture.replace(
      `"parentWorktreeId": "11111111-1111-4111-8111-111111111111::${feature}"`,
      '"parentWorktreeId": "99999999-9999-4999-8999-999999999999::/elsewhere/other"'
    )
    assert.notEqual(orphan, fixture)
    const result = await readOrcaMeta(repo.main, answering(orphan))
    assert.equal(result.available && result.byPath.get(child)?.parentPath, null)
  })

  test('falls back to the app bundle path when `orca` is not on PATH', async () => {
    const files: string[] = []
    const result = await readOrcaMeta(repo.main, async (file) => {
      files.push(file)
      if (file === 'orca') throw Object.assign(new Error('spawn orca ENOENT'), { code: 'ENOENT' })
      return fixture
    })
    assert.deepEqual(files, ['orca', ORCA_FALLBACK])
    assert.equal(result.available, true)
  })

  test('is unavailable, and does not throw, when the binary is missing everywhere', async () => {
    const missing = async (): Promise<string> => {
      throw Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })
    }
    assert.deepEqual(await readOrcaMeta(repo.main, missing), { available: false })
  })

  test('is unavailable when the command fails, times out, prints garbage or says ok:false', async () => {
    const failing = async (): Promise<string> => {
      throw Object.assign(new Error('Command failed'), { code: 1 })
    }
    assert.deepEqual(await readOrcaMeta(repo.main, failing), { available: false })
    assert.deepEqual(await readOrcaMeta(repo.main, answering('not json')), { available: false })
    assert.deepEqual(await readOrcaMeta(repo.main, answering(JSON.stringify({ ok: false, error: { code: 'not_found' } }))), { available: false })
    assert.deepEqual(await readOrcaMeta(repo.main, answering(JSON.stringify({ ok: true, result: {} }))), { available: false })
  })

  test('with the real runner: a missing binary gives unavailable', async () => {
    const result = await readOrcaMeta(repo.main, undefined, [join(repo.root, 'no-such-orca')])
    assert.deepEqual(result, { available: false })
  })

  test('with the real runner: an executable that prints the fixture is run with the right arguments', async () => {
    const fixtureFile = join(repo.root, 'fixture.json')
    const argsFile = join(repo.root, 'args.txt')
    writeFileSync(fixtureFile, fixture)
    const script = join(repo.root, 'fake-orca')
    writeFileSync(script, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\ncat '${fixtureFile}'\n`)
    chmodSync(script, 0o755)

    const result = await readOrcaMeta(repo.main, undefined, [script])
    assert.equal(result.available && result.byPath.get(feature)?.workspaceStatus, 'todo')
    assert.equal(readFileSync(argsFile, 'utf8'), `worktree\nlist\n--repo\npath:${repo.main}\n--limit\n1000\n--json\n`)
  })
})

describe('workspaceStatusToShow', () => {
  test('in-progress, empty and missing statuses are not shown; every other status is', () => {
    assert.equal(workspaceStatusToShow('in-progress'), null)
    assert.equal(workspaceStatusToShow(null), null)
    assert.equal(workspaceStatusToShow(undefined), null)
    assert.equal(workspaceStatusToShow(''), null)
    assert.equal(workspaceStatusToShow('todo'), 'todo')
    assert.equal(workspaceStatusToShow('completed'), 'completed')
    assert.equal(workspaceStatusToShow('in-review'), 'in-review')
  })
})
