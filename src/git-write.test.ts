/**
 * Every repository here is built by real git commands under os.tmpdir() (test/helpers/temp-repo.ts),
 * and every status code a test discards is first read back from `git status --porcelain -z`, so no
 * fixture holds a code git does not print. The origin is a real bare repository.
 * Decision: docs/adr/0005-arch-ghi-git-qua-hanh-dong-tuong-minh.md
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, beforeEach, describe, test } from 'orca/testing'
import { createTempRepo, git, type TempRepo } from '../test/helpers/temp-repo.ts'
import { discardFile, pushUpTo, readPushTargets } from './git-write.ts'
import { parseStatusPorcelain } from './git.ts'

const ORIGINAL = 'line one\nline two\nline three\nline four\nline five\n'
const CHANGED = 'line one\nline two changed\nline three\nline four\nline five\n'

const codeOf = (cwd: string, path: string): string | undefined =>
  parseStatusPorcelain(git(cwd, 'status', '--porcelain', '-z')).find((f) => f.path === path)?.code

const read = (cwd: string, path: string): string => readFileSync(join(cwd, path), 'utf8')
const isRangeError = (error: unknown): boolean => error instanceof RangeError

describe('discardFile', () => {
  let repo: TempRepo
  let wt: string

  beforeEach(() => {
    repo = createTempRepo()
    wt = repo.main
    repo.commitFile(wt, 'tracked.txt', ORIGINAL)
    repo.commitFile(wt, 'other.txt', ORIGINAL)
    mkdirSync(join(wt, 'sub'))
    repo.commitFile(wt, 'sub/inner.txt', ORIGINAL)
  })
  afterEach(() => repo.cleanup())

  const expectClean = (path: string): void => assert.equal(codeOf(wt, path), undefined, `${path} is still listed by git status`)

  const modifiedCases: { code: string; setup: () => void }[] = [
    { code: 'M ', setup: () => (writeFileSync(join(wt, 'tracked.txt'), CHANGED), git(wt, 'add', 'tracked.txt')) },
    { code: ' M', setup: () => writeFileSync(join(wt, 'tracked.txt'), CHANGED) },
    {
      code: 'MM',
      setup: () => {
        writeFileSync(join(wt, 'tracked.txt'), CHANGED)
        git(wt, 'add', 'tracked.txt')
        writeFileSync(join(wt, 'tracked.txt'), `${CHANGED}and more\n`)
      }
    },
    { code: ' D', setup: () => rmSync(join(wt, 'tracked.txt')) },
    { code: 'D ', setup: () => git(wt, 'rm', '-q', 'tracked.txt') }
  ]
  for (const { code, setup } of modifiedCases) {
    test(`${JSON.stringify(code)} returns a file that is in HEAD to its HEAD content, staged part included`, async () => {
      setup()
      assert.equal(codeOf(wt, 'tracked.txt'), code)
      assert.deepEqual(await discardFile(wt, 'tracked.txt', code), { discarded: true })
      expectClean('tracked.txt')
      assert.equal(read(wt, 'tracked.txt'), ORIGINAL)
      assert.equal(git(wt, 'status', '--porcelain'), '')
    })
  }

  const newFileCases: { code: string; setup: () => void }[] = [
    { code: 'A ', setup: () => (writeFileSync(join(wt, 'fresh.txt'), CHANGED), git(wt, 'add', 'fresh.txt')) },
    {
      code: 'AM',
      setup: () => {
        writeFileSync(join(wt, 'fresh.txt'), CHANGED)
        git(wt, 'add', 'fresh.txt')
        writeFileSync(join(wt, 'fresh.txt'), `${CHANGED}and more\n`)
      }
    },
    { code: '??', setup: () => writeFileSync(join(wt, 'fresh.txt'), CHANGED) }
  ]
  for (const { code, setup } of newFileCases) {
    test(`${JSON.stringify(code)} removes a file that is not in HEAD from the index and from the disk`, async () => {
      setup()
      assert.equal(codeOf(wt, 'fresh.txt'), code)
      assert.deepEqual(await discardFile(wt, 'fresh.txt', code), { discarded: true })
      expectClean('fresh.txt')
      assert.equal(existsSync(join(wt, 'fresh.txt')), false)
      assert.equal(git(wt, 'ls-files', '--', 'fresh.txt'), '')
      assert.equal(git(wt, 'status', '--porcelain'), '')
    })
  }

  const renameCases: { code: string; setup: () => void }[] = [
    { code: 'R ', setup: () => git(wt, 'mv', 'tracked.txt', 'moved.txt') },
    {
      code: 'RM',
      setup: () => {
        git(wt, 'mv', 'tracked.txt', 'moved.txt')
        writeFileSync(join(wt, 'moved.txt'), `${ORIGINAL}appended\n`)
      }
    }
  ]
  for (const { code, setup } of renameCases) {
    test(`${JSON.stringify(code)} restores the old path from HEAD and removes the new path`, async () => {
      setup()
      assert.equal(codeOf(wt, 'moved.txt'), code)
      assert.deepEqual(await discardFile(wt, 'moved.txt', code), { discarded: true })
      expectClean('moved.txt')
      expectClean('tracked.txt')
      assert.equal(existsSync(join(wt, 'moved.txt')), false)
      assert.equal(read(wt, 'tracked.txt'), ORIGINAL)
      assert.equal(git(wt, 'status', '--porcelain'), '')
    })
  }

  test('discards one file only: a second dirty file keeps its change', async () => {
    writeFileSync(join(wt, 'tracked.txt'), CHANGED)
    writeFileSync(join(wt, 'other.txt'), CHANGED)
    assert.deepEqual(await discardFile(wt, 'tracked.txt', ' M'), { discarded: true })
    assert.equal(codeOf(wt, 'other.txt'), ' M')
    assert.equal(read(wt, 'other.txt'), CHANGED)
  })

  test('a file in a subfolder, and a file whose name has spaces and a leading dash, are found by their exact path', async () => {
    writeFileSync(join(wt, 'sub/inner.txt'), CHANGED)
    writeFileSync(join(wt, '-odd name.txt'), CHANGED)
    assert.deepEqual(await discardFile(wt, 'sub/inner.txt', ' M'), { discarded: true })
    assert.deepEqual(await discardFile(wt, '-odd name.txt', '??'), { discarded: true })
    assert.equal(git(wt, 'status', '--porcelain'), '')
    assert.equal(read(wt, 'sub/inner.txt'), ORIGINAL)
  })

  test('a name that is a git glob matches only itself, never its neighbours', async () => {
    writeFileSync(join(wt, 'a1.txt'), CHANGED)
    writeFileSync(join(wt, 'a2.txt'), CHANGED)
    writeFileSync(join(wt, 'a*.txt'), CHANGED)
    assert.deepEqual(await discardFile(wt, 'a*.txt', '??'), { discarded: true })
    assert.equal(codeOf(wt, 'a1.txt'), '??')
    assert.equal(codeOf(wt, 'a2.txt'), '??')
    assert.equal(existsSync(join(wt, 'a*.txt')), false)
  })

  test('a changed status code is refused: the file went from staged to unstaged after the row was drawn', async () => {
    writeFileSync(join(wt, 'tracked.txt'), CHANGED)
    const answer = await discardFile(wt, 'tracked.txt', 'M ')
    assert.deepEqual(answer, { discarded: false, reason: 'changed' })
    assert.equal(read(wt, 'tracked.txt'), CHANGED)
  })

  test('a file that is clean now is refused and left alone', async () => {
    assert.deepEqual(await discardFile(wt, 'tracked.txt', ' M'), { discarded: false, reason: 'changed' })
    assert.equal(read(wt, 'tracked.txt'), ORIGINAL)
  })

  test('a path that is not listed is refused: gone, truncated or never there', async () => {
    writeFileSync(join(wt, 'a-rather-long-name.txt'), CHANGED)
    assert.deepEqual(await discardFile(wt, 'a-rather-long-na…', '??'), { discarded: false, reason: 'changed' })
    assert.deepEqual(await discardFile(wt, 'a-rather-long-na', '??'), { discarded: false, reason: 'changed' })
    assert.deepEqual(await discardFile(wt, 'never-there.txt', '??'), { discarded: false, reason: 'changed' })
    assert.equal(existsSync(join(wt, 'a-rather-long-name.txt')), true)
  })

  test('a folder row (trailing slash) is refused, and nothing in it is touched', async () => {
    mkdirSync(join(wt, 'newdir'))
    writeFileSync(join(wt, 'newdir/x.txt'), CHANGED)
    assert.equal(codeOf(wt, 'newdir/'), '??')
    assert.deepEqual(await discardFile(wt, 'newdir/', '??'), { discarded: false, reason: 'directory' })
    assert.equal(existsSync(join(wt, 'newdir/x.txt')), true)
  })

  test('every conflict code is refused, and a real merge conflict keeps its markers', async () => {
    git(wt, 'checkout', '-q', '-b', 'side')
    repo.commitFile(wt, 'tracked.txt', 'side\n')
    git(wt, 'checkout', '-q', 'main')
    repo.commitFile(wt, 'tracked.txt', 'main\n')
    assert.throws(() => git(wt, 'merge', 'side'))
    assert.equal(codeOf(wt, 'tracked.txt'), 'UU')
    const before = read(wt, 'tracked.txt')
    assert.deepEqual(await discardFile(wt, 'tracked.txt', 'UU'), { discarded: false, reason: 'conflict' })
    assert.equal(read(wt, 'tracked.txt'), before)
    for (const code of ['AA', 'DD', 'AU', 'UA', 'DU', 'UD']) {
      assert.deepEqual(await discardFile(wt, 'tracked.txt', code), { discarded: false, reason: 'conflict' }, code)
    }
  })

  test('a path with .. or an absolute path is refused as a RangeError, and nothing outside is touched', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'worktree-graph-outside-'))
    try {
      writeFileSync(join(outside, 'victim.txt'), 'keep\n')
      await assert.rejects(discardFile(wt, `../${outside}/victim.txt`, '??'), isRangeError)
      await assert.rejects(discardFile(wt, join(outside, 'victim.txt'), '??'), isRangeError)
      await assert.rejects(discardFile(wt, '', '??'), isRangeError)
      assert.equal(readFileSync(join(outside, 'victim.txt'), 'utf8'), 'keep\n')
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })

  test('a folder that is a symlink to outside the worktree is refused, and the file outside survives', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'worktree-graph-outside-'))
    try {
      writeFileSync(join(outside, 'inner.txt'), 'outside content\n')
      rmSync(join(wt, 'sub'), { recursive: true })
      symlinkSync(outside, join(wt, 'sub'))
      const code = codeOf(wt, 'sub/inner.txt')
      assert.notEqual(code, undefined, 'git status lists the file behind the symlinked folder')
      assert.deepEqual(await discardFile(wt, 'sub/inner.txt', code as string), { discarded: false, reason: 'outside' })
      assert.equal(readFileSync(join(outside, 'inner.txt'), 'utf8'), 'outside content\n')
      assert.equal(read(wt, 'sub/inner.txt'), 'outside content\n')
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })

  test('works in a linked worktree and leaves the main worktree alone', async () => {
    const feature = repo.addWorktree('feature')
    writeFileSync(join(feature, 'tracked.txt'), CHANGED)
    writeFileSync(join(wt, 'tracked.txt'), `${CHANGED}main only\n`)
    assert.deepEqual(await discardFile(feature, 'tracked.txt', ' M'), { discarded: true })
    assert.equal(read(feature, 'tracked.txt'), ORIGINAL)
    assert.equal(read(wt, 'tracked.txt'), `${CHANGED}main only\n`)
  })

  test('a failing git step is answered as failed with git text, not thrown', async () => {
    writeFileSync(join(wt, 'tracked.txt'), CHANGED)
    writeFileSync(join(wt, '.git/index.lock'), '')
    const answer = await discardFile(wt, 'tracked.txt', ' M')
    assert.equal(answer.discarded, false)
    assert.equal(answer.discarded === false && answer.reason, 'failed')
    assert.equal(answer.discarded === false && typeof answer.message === 'string' && answer.message.length > 0, true)
    assert.equal(read(wt, 'tracked.txt'), CHANGED)
  })
})

describe('readPushTargets', () => {
  let repo: TempRepo
  let origin: string
  let c1: string
  let c2: string
  let c3: string
  const head = (cwd = repo.main): string => git(cwd, 'rev-parse', 'HEAD').trim()

  beforeEach(() => {
    repo = createTempRepo()
    origin = repo.addOrigin()
    c1 = head()
    repo.commitFile(repo.main, 'two.txt', '2\n')
    c2 = head()
    repo.commitFile(repo.main, 'three.txt', '3\n')
    c3 = head()
  })
  afterEach(() => repo.cleanup())

  test('a local commit above origin/main is a target: remote, ref and label come from the branch config', async () => {
    assert.deepEqual(await readPushTargets(repo.main, c2), {
      ok: true,
      branch: 'main',
      remote: 'origin',
      remoteRef: 'refs/heads/main',
      label: 'origin/main'
    })
    assert.equal((await readPushTargets(repo.main, c3)).ok, true)
  })

  test('the upstream may have another name than the branch: the label follows the upstream', async () => {
    git(repo.main, 'push', '-q', 'origin', `${c1}:refs/heads/trunk`)
    git(repo.main, 'branch', '-q', '--set-upstream-to=origin/trunk', 'main')
    const answer = await readPushTargets(repo.main, c2)
    assert.deepEqual(answer, { ok: true, branch: 'main', remote: 'origin', remoteRef: 'refs/heads/trunk', label: 'origin/trunk' })
  })

  test('a detached owner worktree has no branch to push', async () => {
    git(repo.main, 'checkout', '-q', '--detach', c3)
    assert.deepEqual(await readPushTargets(repo.main, c2), { ok: false, reason: 'detached' })
  })

  test('a commit the branch does not contain is not on the branch, even when another branch has it', async () => {
    const feature = repo.addWorktree('feature')
    repo.commitFile(feature, 'f.txt', 'f\n')
    assert.deepEqual(await readPushTargets(repo.main, head(feature)), { ok: false, reason: 'not-on-branch' })
  })

  test('a sha that is no object at all is not on the branch', async () => {
    assert.deepEqual(await readPushTargets(repo.main, 'f'.repeat(40)), { ok: false, reason: 'not-on-branch' })
  })

  test('a branch with no upstream has no target', async () => {
    git(repo.main, 'branch', '-q', '--unset-upstream', 'main')
    assert.deepEqual(await readPushTargets(repo.main, c2), { ok: false, reason: 'no-upstream' })
  })

  test('an upstream whose tracking ref is gone has no target', async () => {
    git(repo.main, 'update-ref', '-d', 'refs/remotes/origin/main')
    assert.deepEqual(await readPushTargets(repo.main, c2), { ok: false, reason: 'no-upstream' })
  })

  test('a local branch as upstream (remote ".") is not a push target', async () => {
    git(repo.main, 'branch', '-q', 'base', c1)
    git(repo.main, 'branch', '-q', '--set-upstream-to=base', 'main')
    assert.deepEqual(await readPushTargets(repo.main, c2), { ok: false, reason: 'local-upstream' })
  })

  test('a commit the upstream already holds is already pushed: the tip and an older one', async () => {
    assert.deepEqual(await readPushTargets(repo.main, c1), { ok: false, reason: 'already-pushed' })
    git(repo.main, 'push', '-q', 'origin', 'main')
    assert.deepEqual(await readPushTargets(repo.main, c3), { ok: false, reason: 'already-pushed' })
  })

  test('a branch that diverged from its upstream needs a force push, which the plugin never does', async () => {
    git(repo.main, 'push', '-q', 'origin', 'main')
    git(repo.main, 'reset', '-q', '--hard', c1)
    repo.commitFile(repo.main, 'rewritten.txt', 'r\n')
    assert.deepEqual(await readPushTargets(repo.main, head()), { ok: false, reason: 'needs-force' })
  })

  test('the answer is read from the owner worktree: another worktree on its own branch does not change it', async () => {
    const feature = repo.addWorktree('feature')
    repo.commitFile(feature, 'f.txt', 'f\n')
    assert.equal((await readPushTargets(repo.main, c2)).ok, true)
    assert.deepEqual(await readPushTargets(feature, c2), { ok: false, reason: 'no-upstream' })
  })

  test('a name that is not a full sha is a RangeError', async () => {
    await assert.rejects(readPushTargets(repo.main, 'HEAD'), isRangeError)
    await assert.rejects(readPushTargets(repo.main, '--all'), isRangeError)
  })

  describe('pushUpTo', () => {
    const originRef = (): string => git(origin, 'rev-parse', 'refs/heads/main').trim()

    test('pushes the chosen commit and its ancestors, and a later commit stays local', async () => {
      assert.deepEqual(await pushUpTo(repo.main, c2, 'main'), { pushed: true, label: 'origin/main' })
      assert.equal(originRef(), c2)
      assert.equal(git(repo.main, 'rev-parse', 'refs/remotes/origin/main').trim(), c2)
      assert.equal(git(origin, 'rev-list', 'main').includes(c3), false)
    })

    test('refuses a commit that is not a target, without running a push', async () => {
      assert.deepEqual(await pushUpTo(repo.main, c1, 'main'), { pushed: false, reason: 'already-pushed', message: null })
      assert.equal(originRef(), c1)
    })

    test('refuses when the owner worktree is on another branch than the one the menu showed', async () => {
      git(repo.main, 'checkout', '-q', '-b', 'other')
      git(repo.main, 'branch', '-q', '--set-upstream-to=origin/main', 'other')
      assert.deepEqual(await pushUpTo(repo.main, c2, 'main'), { pushed: false, reason: 'branch-changed', message: null })
      assert.equal(originRef(), c1)
    })

    test('never forces: a remote that moved is rejected by git and the plugin shows git text', async () => {
      const other = join(repo.root, 'other-clone')
      git(repo.root, 'clone', '-q', origin, other)
      git(other, 'config', 'user.name', 'test')
      git(other, 'config', 'user.email', 'test@example.invalid')
      repo.commitFile(other, 'theirs.txt', 'theirs\n')
      git(other, 'push', '-q', 'origin', 'main')
      const theirs = originRef()
      const answer = await pushUpTo(repo.main, c2, 'main')
      assert.equal(!answer.pushed && answer.reason, 'failed')
      assert.match(!answer.pushed ? (answer.message ?? '') : '', /rejected|fetch first|non-fast-forward/)
      assert.equal(originRef(), theirs)
    })

    test('never skips hooks: a failing pre-push hook stops the push', async () => {
      const hook = join(repo.main, '.git/hooks/pre-push')
      writeFileSync(hook, '#!/bin/sh\necho hook said no >&2\nexit 1\n')
      chmodSync(hook, 0o755)
      const answer = await pushUpTo(repo.main, c2, 'main')
      assert.equal(!answer.pushed && answer.reason, 'failed')
      assert.match(!answer.pushed ? (answer.message ?? '') : '', /hook said no/)
      assert.equal(originRef(), c1)
    })

    test('a push that outlives its timeout is answered as timeout, and the message says the result is unknown', async () => {
      const hook = join(repo.main, '.git/hooks/pre-push')
      writeFileSync(hook, '#!/bin/sh\nsleep 2\n')
      chmodSync(hook, 0o755)
      const answer = await pushUpTo(repo.main, c2, 'main', 300)
      assert.equal(!answer.pushed && answer.reason, 'timeout')
      assert.match(!answer.pushed ? (answer.message ?? '') : '', /unknown/i)
    })

    test('a name that is not a full sha is a RangeError', async () => {
      await assert.rejects(pushUpTo(repo.main, 'main', 'main'), isRangeError)
    })
  })
})
