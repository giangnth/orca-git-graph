// Fixtures come from test/helpers/temp-repo.ts: real git repos and `git worktree add` under
// os.tmpdir(). Expected values are read back with git itself (`git status`, `--git-path`).
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, assert, beforeEach, describe, test } from 'orca/testing'
import { createTempRepo, git, type TempRepo } from '../test/helpers/temp-repo.ts'
import { ensureSentinel } from './sentinel.ts'

const SENTINEL = '.orca-graph'

describe('ensureSentinel', () => {
  let repo: TempRepo
  let linked: string
  let excludePath: string

  beforeEach(() => {
    repo = createTempRepo()
    linked = repo.addWorktree('feature')
    excludePath = git(linked, 'rev-parse', '--path-format=absolute', '--git-path', 'info/exclude').trim()
  })
  afterEach(() => repo.cleanup())

  const excludeLines = (): string[] =>
    existsSync(excludePath) ? readFileSync(excludePath, 'utf8').split('\n').filter((l) => l === SENTINEL) : []
  const status = (cwd: string): string => git(cwd, 'status', '--porcelain')

  test('creates an empty file in a linked worktree and one exclude line in the shared info/exclude', async () => {
    assert.equal(status(linked), '')
    await ensureSentinel(linked)
    assert.equal(statSync(join(linked, SENTINEL)).size, 0)
    assert.equal(excludePath, join(repo.main, '.git', 'info', 'exclude'))
    assert.equal(excludeLines().length, 1)
    assert.equal(status(linked), '')
    assert.equal(status(repo.main), '')
  })

  test('a second call adds no second line and keeps the file', async () => {
    await ensureSentinel(linked)
    writeFileSync(join(linked, SENTINEL), 'keep me')
    await ensureSentinel(linked)
    assert.equal(excludeLines().length, 1)
    assert.equal(readFileSync(join(linked, SENTINEL), 'utf8'), 'keep me')
  })

  test('adds a newline first when info/exclude does not end with one', async () => {
    writeFileSync(excludePath, '*.log')
    await ensureSentinel(linked)
    assert.equal(readFileSync(excludePath, 'utf8'), `*.log\n${SENTINEL}\n`)
  })

  test('creates info/ when it is missing', async () => {
    rmSync(dirname(excludePath), { recursive: true })
    await ensureSentinel(linked)
    assert.equal(readFileSync(excludePath, 'utf8'), `${SENTINEL}\n`)
    assert.equal(status(linked), '')
  })

  test('writes no exclude line when .gitignore already ignores the file', async () => {
    repo.commitFile(repo.main, '.gitignore', `${SENTINEL}\n`)
    git(linked, 'merge', '-q', 'main')
    const before = readFileSync(excludePath, 'utf8')
    await ensureSentinel(linked)
    assert.equal(readFileSync(excludePath, 'utf8'), before)
    assert.equal(existsSync(join(linked, SENTINEL)), true)
    assert.equal(status(linked), '')
  })

  test('leaves a tracked file and the exclude file untouched', async () => {
    repo.commitFile(repo.main, SENTINEL, 'tracked content')
    git(linked, 'merge', '-q', 'main')
    const before = readFileSync(excludePath, 'utf8')
    await ensureSentinel(linked)
    assert.equal(readFileSync(excludePath, 'utf8'), before)
    assert.equal(readFileSync(join(linked, SENTINEL), 'utf8'), 'tracked content')
    assert.equal(status(linked), '')
  })

  test('concurrent calls for worktrees of one repo write exactly one line', async () => {
    const second = repo.addWorktree('other')
    await Promise.all([
      ensureSentinel(linked),
      ensureSentinel(repo.main),
      ensureSentinel(second),
      ensureSentinel(linked),
      ensureSentinel(repo.main),
      ensureSentinel(second)
    ])
    assert.equal(excludeLines().length, 1)
    assert.equal(status(linked) + status(repo.main) + status(second), '')
  })

  test('rejects and creates no file when the folder is not a git worktree', async () => {
    const plain = join(dirname(repo.main), 'plain')
    mkdirSync(plain)
    await assert.rejects(() => ensureSentinel(plain))
    assert.equal(existsSync(join(plain, SENTINEL)), false)
  })
})
