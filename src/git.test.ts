// Fixtures: real git repositories built by test/helpers/temp-repo.ts under os.tmpdir(). The one
// hand-written record, PORCELAIN below, is `git worktree list --porcelain` output from git 2.53.0
// on a repo with a linked, a locked (with reason), a detached and a prunable worktree.
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { join } from 'node:path'
import { afterEach, assert, beforeEach, describe, test } from 'orca/testing'
import { addEmptyCommits, createTempRepo, git, gitInput, type TempRepo } from '../test/helpers/temp-repo.ts'
import {
  listWorktrees,
  MAX_COMMITS,
  PAGE_SIZE,
  parseWorktreePorcelain,
  readCommitDetail,
  readCommitPage,
  readFileDiff,
  readFingerprint,
  readRefs,
  mapWithLimit,
  parseStatusPorcelain,
  readStatuses,
  STATUS_FILES_MAX
} from './git.ts'
import type { CommitPage } from './protocol.ts'

const PORCELAIN = `worktree /r/m
HEAD 224f7b07bf6a29ac758d433e6199ccffd9d99b85
branch refs/heads/main

worktree /r/det
HEAD 224f7b07bf6a29ac758d433e6199ccffd9d99b85
detached
locked because why

worktree /r/gone
HEAD 224f7b07bf6a29ac758d433e6199ccffd9d99b85
branch refs/heads/gone
prunable gitdir file points to non-existent location

worktree /r/bare.git
bare

worktree /r/new
HEAD 0000000000000000000000000000000000000000
branch refs/heads/new
locked
`

describe('parseWorktreePorcelain', () => {
  const parsed = parseWorktreePorcelain(PORCELAIN)

  test('reads one record per block and marks only the first as main', () => {
    assert.deepEqual(parsed.map((w) => [w.path, w.isMain]), [
      ['/r/m', true],
      ['/r/det', false],
      ['/r/gone', false],
      ['/r/bare.git', false],
      ['/r/new', false]
    ])
  })

  test('a branch loses its refs/heads/ prefix and a detached worktree has none', () => {
    assert.equal(parsed[0].branch, 'main')
    assert.equal(parsed[1].branch, null)
    assert.equal(parsed[1].detached, true)
    assert.equal(parsed[0].detached, false)
  })

  test('locked and prunable keep their reason; a bare locked line has none', () => {
    assert.deepEqual([parsed[1].locked, parsed[1].lockedReason], [true, 'because why'])
    assert.deepEqual([parsed[2].prunable, parsed[2].prunableReason], [true, 'gitdir file points to non-existent location'])
    assert.deepEqual([parsed[4].locked, parsed[4].lockedReason], [true, null])
    assert.deepEqual([parsed[0].locked, parsed[0].prunable], [false, false])
  })

  test('a bare repository has no HEAD, and an unborn branch has a null head', () => {
    assert.deepEqual([parsed[3].isBare, parsed[3].head], [true, null])
    assert.deepEqual([parsed[4].isBare, parsed[4].head], [false, null])
  })
})

describe('listWorktrees', () => {
  let repo: TempRepo
  beforeEach(() => {
    repo = createTempRepo()
  })
  afterEach(() => repo.cleanup())

  test('lists main and linked worktrees with their real branch and head', async () => {
    const feature = repo.addWorktree('feature')
    repo.commitFile(feature, 'f.txt', 'f')
    const list = await listWorktrees(repo.main)
    assert.deepEqual(list.map((w) => [w.path, w.branch, w.isMain]), [
      [repo.main, 'main', true],
      [feature, 'feature', false]
    ])
    assert.equal(list[0].head, git(repo.main, 'rev-parse', 'main').trim())
    assert.equal(list[1].head, git(feature, 'rev-parse', 'HEAD').trim())
  })

  test('a detached, a locked and a prunable worktree are listed with their state, and listing works from a linked worktree', async () => {
    const detached = join(repo.root, 'detached')
    git(repo.main, 'worktree', 'add', '-q', '--detach', detached)
    const locked = repo.addWorktree('locked')
    git(repo.main, 'worktree', 'lock', locked, '--reason', 'on a usb drive')
    const gone = repo.addWorktree('gone')
    rmSync(gone, { recursive: true })

    const list = await listWorktrees(locked)
    const byBranch = new Map(list.map((w) => [w.branch ?? w.path.split('/').pop(), w]))
    assert.equal(byBranch.get('detached')?.detached, true)
    assert.equal(byBranch.get('detached')?.branch, null)
    assert.deepEqual([byBranch.get('locked')?.locked, byBranch.get('locked')?.lockedReason], [true, 'on a usb drive'])
    assert.equal(byBranch.get('gone')?.prunable, true)
    assert.equal(list.length, 4)
  })

  test('a bare main repository is listed as bare and main, and its linked worktree is a normal one', async () => {
    const bare = createTempRepo({ bare: true })
    try {
      const linked = bare.addWorktree('feature')
      const list = await listWorktrees(linked)
      assert.deepEqual(list.map((w) => [w.path, w.isBare, w.isMain, w.head === null]), [
        [bare.main, true, true, true],
        [linked, false, false, false]
      ])
    } finally {
      bare.cleanup()
    }
  })

  test('rejects when the folder is not a git repository', async () => {
    const folder = join(repo.root, 'plain')
    mkdirSync(folder)
    await assert.rejects(listWorktrees(folder))
  })
})

const NOW = Math.floor(Date.now() / 1000)
const sha = (cwd: string, rev: string): string => git(cwd, 'rev-parse', rev).trim()
const answerBytes = (page: unknown): number => Buffer.byteLength(JSON.stringify(page))

describe('readCommitPage', () => {
  let repo: TempRepo
  beforeEach(() => {
    repo = createTempRepo()
  })
  afterEach(() => repo.cleanup())

  const page = async (offset = 0, from = repo.main): Promise<CommitPage> => readCommitPage(from, await listWorktrees(from), offset)

  test('lists the commits of every worktree head in commit date order, newest first', async () => {
    const feature = repo.addWorktree('feature')
    repo.commitFile(repo.main, 'm1.txt', '1', NOW + 10)
    repo.commitFile(feature, 'f1.txt', '1', NOW + 20)
    repo.commitFile(repo.main, 'm2.txt', '2', NOW + 30)
    repo.commitFile(feature, 'f2.txt', '2', NOW + 40)
    const result = await page()
    // f2 (+40), m2 (+30), f1 (+20), m1 (+10), then the shared first commit.
    assert.deepEqual(result.commits.map((c) => c.sha), [
      sha(feature, 'HEAD'),
      sha(repo.main, 'HEAD'),
      sha(feature, 'HEAD~1'),
      sha(repo.main, 'HEAD~1'),
      sha(repo.main, 'HEAD~2')
    ])
    assert.deepEqual(result.missingWorktrees, [])
    assert.equal(result.capReached, false)
  })

  test('a commit carries its parents, author name, author time, subject, refs and the worktrees headed there', async () => {
    git(repo.main, 'config', 'user.name', 'Ada Example')
    const feature = repo.addWorktree('feature')
    repo.commitFile(repo.main, 'a.txt', 'a', NOW + 10)
    const tip = sha(repo.main, 'HEAD')
    git(repo.main, 'update-ref', 'refs/remotes/origin/main', tip)
    git(repo.main, 'tag', 'light', tip)
    git(repo.main, 'tag', '-a', 'annotated', '-m', 'release', tip)
    const result = await page()
    const head = result.commits[0]
    assert.equal(head.sha, tip)
    assert.deepEqual(head.parents, [sha(repo.main, 'HEAD~1')])
    assert.equal(head.author, 'Ada Example')
    assert.equal(head.time, NOW + 10)
    assert.equal(head.subject, 'add a.txt')
    assert.deepEqual(head.refs, [
      { kind: 'local', name: 'main' },
      { kind: 'remote', name: 'origin/main' },
      { kind: 'tag', name: 'annotated' },
      { kind: 'tag', name: 'light' }
    ])
    assert.deepEqual(head.worktrees, [repo.main])
    const root = result.commits[1]
    assert.deepEqual(root.worktrees, [feature])
    assert.deepEqual(root.refs, [{ kind: 'local', name: 'feature' }])
    assert.equal(JSON.stringify(result).includes('example.invalid'), false, 'no email in the answer')
  })

  test('a root commit has no parents and an empty subject survives', async () => {
    const empty = createTempRepo()
    try {
      git(empty.main, 'commit', '-q', '--allow-empty', '--allow-empty-message', '-m', '', '--date', `${NOW + 5} +0000`)
      const result = await readCommitPage(empty.main, await listWorktrees(empty.main), 0)
      assert.deepEqual(result.commits.map((c) => [c.subject, c.parents.length]), [['', 1], ['add README.md', 0]])
    } finally {
      empty.cleanup()
    }
  })

  test('pages of 300 follow git order, and the pages joined equal `git rev-list --date-order`', async () => {
    const old = repo.addWorktree('old')
    const root = sha(old, 'HEAD')
    addEmptyCommits(repo.main, 'main', 650, NOW + 100)
    const mid = join(repo.root, 'mid')
    git(repo.main, 'worktree', 'add', '-q', '--detach', mid, 'main~350')

    const first = await page(0)
    const second = await page(300)
    const third = await page(600)
    assert.equal(PAGE_SIZE, 300)
    assert.deepEqual([first.commits.length, second.commits.length, third.commits.length], [300, 300, 51])

    const expected = git(repo.main, 'rev-list', '--date-order', 'main', 'old').trim().split('\n')
    assert.deepEqual([...first.commits, ...second.commits, ...third.commits].map((c) => c.sha), expected)
    assert.equal(expected.at(-1), root)

    // main is on page 1. `mid` is main~350: index 350, on page 2. `old` is the root: the last commit.
    assert.deepEqual([...first.missingWorktrees].sort(), [mid, old].sort())
    assert.deepEqual(second.missingWorktrees, [old])
    assert.deepEqual(third.missingWorktrees, [])
    assert.deepEqual([first.capReached, second.capReached, third.capReached], [false, false, false])
  })

  test('stops at 3,000 commits and reports the worktrees whose head lies beyond', async () => {
    const old = repo.addWorktree('old')
    addEmptyCommits(repo.main, 'main', 3500, NOW + 100)
    assert.equal(MAX_COMMITS, 3000)

    const tenth = await page(2700)
    assert.equal(tenth.commits.length, 300)
    assert.deepEqual(tenth.missingWorktrees, [old])
    assert.equal(tenth.capReached, true)

    const past = await page(3000)
    assert.deepEqual(past.commits, [])
    assert.deepEqual(past.missingWorktrees, [old])
    assert.equal(past.capReached, true)

    const ninth = await page(2400)
    assert.equal(ninth.capReached, false, 'the cap is reached on the page that ends at 3,000')
  })

  test('the cap is not reported when every head is inside it', async () => {
    addEmptyCommits(repo.main, 'main', 3500, NOW + 100)
    const result = await page(2700)
    assert.deepEqual(result.missingWorktrees, [])
    assert.equal(result.capReached, false)
  })

  test('a prunable worktree is listed but its head commit is not loaded; detached and locked ones are', async () => {
    const detached = join(repo.root, 'detached')
    git(repo.main, 'worktree', 'add', '-q', '--detach', detached)
    repo.commitFile(detached, 'd.txt', 'd', NOW + 10)
    const locked = repo.addWorktree('locked')
    repo.commitFile(locked, 'l.txt', 'l', NOW + 20)
    git(repo.main, 'worktree', 'lock', locked)
    const gone = repo.addWorktree('gone')
    repo.commitFile(gone, 'g.txt', 'g', NOW + 30)
    const goneHead = sha(gone, 'HEAD')
    rmSync(gone, { recursive: true })

    const worktrees = await listWorktrees(repo.main)
    assert.equal(worktrees.find((w) => w.path === gone)?.prunable, true)
    const result = await readCommitPage(repo.main, worktrees, 0)
    const shas = result.commits.map((c) => c.sha)
    assert.equal(shas.includes(goneHead), false)
    assert.equal(shas.includes(sha(detached, 'HEAD')), true)
    assert.equal(shas.includes(sha(locked, 'HEAD')), true)
    assert.deepEqual(result.missingWorktrees, [])
  })

  test('a bare main repository has no head of its own: only the linked worktrees are read', async () => {
    const bare = createTempRepo({ bare: true })
    try {
      const alone = await readCommitPage(bare.main, await listWorktrees(bare.main), 0)
      assert.deepEqual(alone.commits, [], 'with no worktree head git log must not fall back to HEAD')

      const linked = bare.addWorktree('feature')
      bare.commitFile(linked, 'f.txt', 'f', NOW + 10)
      const result = await readCommitPage(linked, await listWorktrees(linked), 0)
      assert.deepEqual(result.commits.map((c) => c.subject), ['add f.txt', 'add README.md'])
    } finally {
      bare.cleanup()
    }
  })

  /** A branch `lonely` and a tag `lonely-tag`, on commits that no worktree head reaches. */
  const makeUnreachable = (lonelyTime: number, tagTime: number): { branchTip: string; tagTip: string } => {
    git(repo.main, 'branch', 'lonely')
    const branchTip = addEmptyCommits(repo.main, 'lonely', 2, lonelyTime)
    git(repo.main, 'branch', 'scratch')
    const tagTip = addEmptyCommits(repo.main, 'scratch', 3, tagTime)
    git(repo.main, 'tag', 'lonely-tag', tagTip)
    git(repo.main, 'branch', '-D', 'scratch')
    return { branchTip, tagTip }
  }

  test('a branch and a tag that no worktree head reaches are absent without extra tips', async () => {
    const { branchTip, tagTip } = makeUnreachable(NOW + 50, NOW + 500)
    const result = await page()
    const shas = result.commits.map((c) => c.sha)
    assert.equal(shas.includes(branchTip) || shas.includes(tagTip), false)
    assert.deepEqual(result.extraTips, [])
  })

  test('extra tips add their commits in date order, with their refs, and are reported as loaded', async () => {
    const { branchTip, tagTip } = makeUnreachable(NOW + 50, NOW + 500)
    const result = await readCommitPage(repo.main, await listWorktrees(repo.main), 0, [branchTip, tagTip])
    const shas = result.commits.map((c) => c.sha)
    // tag chain (+500..+502) first, then the branch chain (+50, +51), then the shared first commit.
    assert.equal(shas.length, 1 + 2 + 3)
    assert.equal(shas[0], tagTip)
    assert.equal(shas.indexOf(tagTip) < shas.indexOf(branchTip), true)
    assert.deepEqual(result.commits.map((c) => c.time), [...result.commits.map((c) => c.time)].sort((a, b) => b - a))
    assert.deepEqual(result.commits.find((c) => c.sha === tagTip)?.refs, [{ kind: 'tag', name: 'lonely-tag' }])
    assert.deepEqual(result.commits.find((c) => c.sha === branchTip)?.refs, [{ kind: 'local', name: 'lonely' }])
    assert.deepEqual(result.extraTips, [
      { sha: branchTip, state: 'loaded' },
      { sha: tagTip, state: 'loaded' }
    ])
    assert.deepEqual(result.missingWorktrees, [])
  })

  test('an extra tip on a later page is pending; one past 3,000 commits is beyond the cap', async () => {
    git(repo.main, 'branch', 'lonely')
    const tip = addEmptyCommits(repo.main, 'lonely', 1, NOW - 1000)
    addEmptyCommits(repo.main, 'main', 3500, NOW + 100)
    const worktrees = await listWorktrees(repo.main)

    const first = await readCommitPage(repo.main, worktrees, 0, [tip])
    assert.deepEqual(first.extraTips, [{ sha: tip, state: 'pending' }])
    const ninth = await readCommitPage(repo.main, worktrees, 2400, [tip])
    assert.deepEqual(ninth.extraTips, [{ sha: tip, state: 'pending' }])
    const tenth = await readCommitPage(repo.main, worktrees, 2700, [tip])
    assert.deepEqual(tenth.extraTips, [{ sha: tip, state: 'beyond-cap' }])
    assert.equal(tenth.capReached, false, 'capReached still speaks only of worktree heads')
    assert.deepEqual(tenth.missingWorktrees, [])
  })

  test('an extra tip that is not a full sha is refused', async () => {
    const worktrees = await listWorktrees(repo.main)
    await assert.rejects(readCommitPage(repo.main, worktrees, 0, ['HEAD']))
    await assert.rejects(readCommitPage(repo.main, worktrees, 0, ['--output=/tmp/x']))
  })

  test('an offset that is not a non-negative integer is refused', async () => {
    await assert.rejects(page(-1))
    await assert.rejects(page(1.5))
  })

  test('a page with long subjects, long author names and thousands of refs stays well under 1 MiB', async () => {
    const author = 'A'.repeat(500)
    const tip = addEmptyCommits(repo.main, 'main', 300, NOW + 100, { message: (i) => `${i} ${'x'.repeat(5000)}`, author })
    const commits = git(repo.main, 'rev-list', '--max-count=300', tip).trim().split('\n')
    const refLines = Array.from({ length: 3000 }, (_, i) => `create refs/heads/${'b'.repeat(120)}-${i} ${commits[i % commits.length]}`)
    gitInput(repo.main, `${refLines.join('\n')}\n`, 'update-ref', '--stdin')

    const result = await page()
    const bytes = answerBytes(result)
    console.log(`largest commit page measured: ${bytes} bytes (${result.commits.length} commits)`)
    assert.equal(result.commits.length, 300)
    assert.equal(result.refsTruncated, true)
    assert.equal(result.commits[0].subject.length <= 300, true)
    assert.equal(result.commits[0].author.length <= 100, true)
    assert.equal(bytes < 600 * 1024, true, `answer is ${bytes} bytes`)
  })

  test('a normal page of 300 commits with a few refs is small', async () => {
    addEmptyCommits(repo.main, 'main', 300, NOW + 100)
    const result = await page()
    const bytes = answerBytes(result)
    console.log(`typical commit page measured: ${bytes} bytes (${result.commits.length} commits)`)
    assert.equal(result.refsTruncated, false)
    assert.equal(bytes < 200 * 1024, true, `answer is ${bytes} bytes`)
  })
})

describe('readRefs', () => {
  let repo: TempRepo
  beforeEach(() => {
    repo = createTempRepo()
  })
  afterEach(() => repo.cleanup())

  test('lists local and remote branches, tags peeled to their commit, and stashes, each with a commit sha', async () => {
    repo.addWorktree('feature')
    const first = sha(repo.main, 'HEAD')
    repo.commitFile(repo.main, 'a.txt', 'a', NOW + 10)
    const tip = sha(repo.main, 'HEAD')
    git(repo.main, 'update-ref', 'refs/remotes/origin/main', tip)
    git(repo.main, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    git(repo.main, 'tag', 'light', first)
    git(repo.main, 'tag', '-a', 'annotated', '-m', 'release', tip)
    git(repo.main, '-c', 'advice.nestedTag=false', 'tag', '-a', 'nested', '-m', 'tag of a tag', 'annotated')
    writeFileSync(join(repo.main, 'README.md'), 'changed\n')
    git(repo.main, 'stash', 'push', '-q', '-m', 'half done')
    const stashSha = sha(repo.main, 'stash@{0}')

    const refs = await readRefs(repo.main)
    assert.deepEqual(refs.local, [
      { name: 'feature', sha: first },
      { name: 'main', sha: tip }
    ])
    assert.deepEqual(refs.remote, [{ name: 'origin/main', sha: tip }], 'origin/HEAD is not a branch')
    assert.deepEqual(refs.tags, [
      { name: 'annotated', sha: tip },
      { name: 'light', sha: first },
      { name: 'nested', sha: tip }
    ])
    assert.notEqual(sha(repo.main, 'annotated'), tip, 'the tag object itself is a different object')
    assert.deepEqual(refs.stashes, [{ name: 'stash@{0}', message: 'On main: half done', sha: stashSha }])
    assert.equal(refs.truncated, false)
  })

  test('a repository with no remote, tag or stash gives empty lists', async () => {
    const refs = await readRefs(repo.main)
    assert.deepEqual([refs.remote, refs.tags, refs.stashes], [[], [], []])
  })

  test('thousands of long ref names are cut to stay under 1 MiB and say so', async () => {
    const tip = sha(repo.main, 'HEAD')
    const lines = Array.from({ length: 6000 }, (_, i) => `create refs/tags/${'t'.repeat(150)}-${i} ${tip}`)
    gitInput(repo.main, `${lines.join('\n')}\n`, 'update-ref', '--stdin')
    const refs = await readRefs(repo.main)
    const bytes = answerBytes(refs)
    console.log(`largest ref list measured: ${bytes} bytes (${refs.tags.length} of 6000 tags)`)
    assert.equal(refs.truncated, true)
    assert.equal(refs.tags.length < 6000, true)
    assert.equal(bytes < 600 * 1024, true, `answer is ${bytes} bytes`)
  })
})

describe('readCommitDetail and readFileDiff', () => {
  let repo: TempRepo
  beforeEach(() => {
    repo = createTempRepo()
  })
  afterEach(() => repo.cleanup())

  const write = (file: string, content: string | Buffer): void => {
    mkdirSync(dirname(join(repo.main, file)), { recursive: true })
    writeFileSync(join(repo.main, file), content)
  }
  const commitAll = (message: string): string => {
    git(repo.main, 'add', '-A')
    git(repo.main, 'commit', '-q', '-m', message)
    return sha(repo.main, 'HEAD')
  }
  const patchLines = (patch: string): number => patch.split('\n').length - 1
  const commitDiff = (sha: string, path: string, oldPath: string | null = null, mode: 'file' | 'changes' = 'file') =>
    readFileDiff(repo.main, { kind: 'commit', sha }, path, oldPath, mode)
  const worktreeDiff = (cwd: string, path: string, mode: 'file' | 'changes' = 'file', oldPath: string | null = null) =>
    readFileDiff(cwd, { kind: 'worktree', path: cwd }, path, oldPath, mode)
  const lines = (count: number, text: (i: number) => string): string => Array.from({ length: count }, (_, i) => text(i)).join('\n') + '\n'

  test('lists the changed files of a normal commit with added and deleted line counts', async () => {
    write('a.txt', 'one\ntwo\nthree\n')
    commitAll('add a')
    write('a.txt', 'one\nTWO\nthree\nfour\n')
    write('sp ace/\u00e9.txt', 'x\n')
    const tip = commitAll('change a and add a file with a space and an accent')
    const detail = await readCommitDetail(repo.main, tip)
    assert.deepEqual(detail.files, [
      { path: 'a.txt', oldPath: null, status: 'M', added: 2, deleted: 1, binary: false },
      { path: 'sp ace/\u00e9.txt', oldPath: null, status: 'A', added: 1, deleted: 0, binary: false }
    ])
    assert.equal(detail.sha, tip)
    assert.equal(detail.message, 'change a and add a file with a space and an accent')
    assert.deepEqual(detail.parents, [sha(repo.main, 'HEAD~1')])
    assert.equal(detail.comparedWith, sha(repo.main, 'HEAD~1'))
    assert.equal(detail.fileCount, 2)
    assert.equal(detail.truncated, false)
  })

  test('has the full multi-line message, the author name and the author time, and no email', async () => {
    git(repo.main, 'config', 'user.name', 'Ada Example')
    write('a.txt', 'a\n')
    git(repo.main, 'add', '-A')
    git(repo.main, 'commit', '-q', '-m', 'Subject line', '-m', 'Body paragraph one.\nStill paragraph one.', '--date', `${NOW + 7} +0000`)
    const detail = await readCommitDetail(repo.main, sha(repo.main, 'HEAD'))
    assert.equal(detail.message, 'Subject line\n\nBody paragraph one.\nStill paragraph one.')
    assert.equal(detail.author, 'Ada Example')
    assert.equal(detail.time, NOW + 7)
    assert.equal(detail.messageTruncated, false)
    assert.equal(JSON.stringify(detail).includes('example.invalid'), false)
  })

  test('a binary file has a binary flag and no line counts', async () => {
    write('img.bin', Buffer.from([0, 1, 2, 3, 0, 255]))
    const tip = commitAll('add binary')
    const detail = await readCommitDetail(repo.main, tip)
    assert.deepEqual(detail.files, [{ path: 'img.bin', oldPath: null, status: 'A', added: null, deleted: null, binary: true }])
    const diff = await commitDiff(tip, 'img.bin')
    assert.deepEqual(diff, { patch: '', truncated: false, binary: true, collapsed: false })
  })

  test('a rename shows its old and new path and the lines that changed', async () => {
    write('old name.txt', 'l1\nl2\nl3\nl4\n')
    commitAll('add')
    git(repo.main, 'mv', 'old name.txt', 'new name.txt')
    write('new name.txt', 'l1\nl2\nl3\nl4\nl5\n')
    const tip = commitAll('rename and extend')
    const detail = await readCommitDetail(repo.main, tip)
    assert.deepEqual(detail.files, [{ path: 'new name.txt', oldPath: 'old name.txt', status: 'R', added: 1, deleted: 0, binary: false }])
    const diff = await commitDiff(tip, 'new name.txt', 'old name.txt')
    assert.equal(diff.patch.includes('rename from old name.txt'), true)
    assert.equal(diff.patch.includes('+l5'), true)
    assert.equal(diff.patch.includes('-l1'), false, 'a rename diff does not delete and re-add every line')
    assert.deepEqual([diff.binary, diff.collapsed, diff.truncated], [false, false, false])
  })

  test('a root commit is compared with nothing and every file is added', async () => {
    const root = sha(repo.main, 'HEAD')
    const detail = await readCommitDetail(repo.main, root)
    assert.equal(detail.comparedWith, null)
    assert.deepEqual(detail.parents, [])
    assert.deepEqual(detail.files, [{ path: 'README.md', oldPath: null, status: 'A', added: 1, deleted: 0, binary: false }])
    const diff = await commitDiff(root, 'README.md')
    assert.equal(diff.patch.includes('+hello'), true)
    assert.deepEqual([diff.binary, diff.collapsed, diff.truncated], [false, false, false])
  })

  test('a merge commit is shown against its first parent only', async () => {
    const feature = repo.addWorktree('feature')
    repo.commitFile(feature, 'f.txt', 'from feature\n')
    repo.commitFile(repo.main, 'm.txt', 'from main\n')
    git(repo.main, 'merge', '--no-ff', '-q', '-m', 'merge feature', 'feature')
    const merge = sha(repo.main, 'HEAD')
    const detail = await readCommitDetail(repo.main, merge)
    assert.equal(detail.parents.length, 2)
    assert.equal(detail.comparedWith, sha(repo.main, 'HEAD^1'))
    assert.deepEqual(detail.files.map((f) => [f.path, f.status]), [['f.txt', 'A']], 'what the merge brought into main, not what main already had')
    const diff = await commitDiff(merge, 'f.txt')
    assert.equal(diff.patch.includes('+from feature'), true)
    assert.deepEqual(await commitDiff(merge, 'm.txt'), { patch: '', truncated: false, binary: false, collapsed: false })
  })

  test('a commit with more than 1,000 files lists 1,000 and says it cut', async () => {
    for (let i = 0; i < 1200; i++) write(`many/f${String(i).padStart(4, '0')}.txt`, `${i}\n`)
    const tip = commitAll('touch 1200 files')
    const detail = await readCommitDetail(repo.main, tip)
    assert.equal(detail.files.length, 1000)
    assert.equal(detail.fileCount, 1200)
    assert.equal(detail.truncated, true)
    assert.equal(detail.files[0].path, 'many/f0000.txt')
  })

  test('1,000 files with very long paths are cut by size and the answer stays under 1 MiB', async () => {
    const dir = `${'d'.repeat(200)}/${'e'.repeat(200)}/${'g'.repeat(200)}`
    for (let i = 0; i < 1000; i++) write(`${dir}/f${i}.txt`, 'x\n')
    const tip = commitAll('long paths')
    const detail = await readCommitDetail(repo.main, tip)
    const bytes = answerBytes(detail)
    console.log(`largest commit detail measured: ${bytes} bytes (${detail.files.length} of ${detail.fileCount} files)`)
    assert.equal(detail.truncated, true)
    assert.equal(detail.files.length < 1000, true)
    assert.equal(bytes < 600 * 1024, true, `answer is ${bytes} bytes`)
  })

  test('a message of 200 KB is cut and says so', async () => {
    write('a.txt', 'a\n')
    git(repo.main, 'add', '-A')
    writeFileSync(join(repo.root, 'msg.txt'), `${'m'.repeat(200 * 1024)}\n`)
    git(repo.main, 'commit', '-q', '-F', join(repo.root, 'msg.txt'))
    const detail = await readCommitDetail(repo.main, sha(repo.main, 'HEAD'))
    assert.equal(detail.messageTruncated, true)
    assert.equal(detail.message.length < 64 * 1024, true)
  })

  test('a sha that is not a full hash, or not in the repository, is refused', async () => {
    await assert.rejects(readCommitDetail(repo.main, '--output=/tmp/x'))
    await assert.rejects(readCommitDetail(repo.main, 'HEAD'))
    await assert.rejects(readCommitDetail(repo.main, 'a'.repeat(40)))
    await assert.rejects(readFileDiff(repo.main, { kind: 'commit', sha: '--output=/tmp/x' }, 'a.txt', null, 'file'))
    await assert.rejects(readFileDiff(repo.main, { kind: 'commit', sha: 'HEAD' }, 'a.txt', null, 'file'))
  })

  test('a file mode diff carries the whole file; a changes mode diff carries only three context lines', async () => {
    write('whole.txt', lines(100, (i) => `line ${i}`))
    commitAll('add whole')
    write('whole.txt', lines(100, (i) => (i === 50 ? 'changed 50' : `line ${i}`)))
    const tip = commitAll('change one line')
    const full = await commitDiff(tip, 'whole.txt')
    assert.equal(full.patch.includes('\n line 0\n'), true)
    assert.equal(full.patch.includes('\n line 99\n'), true)
    assert.equal(full.collapsed, false)
    const changed = await commitDiff(tip, 'whole.txt', null, 'changes')
    assert.equal(changed.patch.includes('\n line 0\n'), false)
    assert.equal(changed.patch.includes('+changed 50'), true)
    assert.equal(patchLines(changed.patch) < 20, true)
    assert.equal(changed.collapsed, false)
  })

  test('file mode collapses a side over 5,000 lines to three context lines', async () => {
    write('many.txt', lines(6000, (i) => `line ${i}`))
    commitAll('add many')
    write('many.txt', lines(6000, (i) => (i === 3000 ? 'changed 3000' : `line ${i}`)))
    const tip = commitAll('change one of many')
    const diff = await commitDiff(tip, 'many.txt')
    assert.equal(diff.collapsed, true)
    assert.equal(diff.patch.includes('+changed 3000'), true)
    assert.equal(diff.patch.includes('\n line 0\n'), false)
    assert.equal(patchLines(diff.patch) < 30, true)
    assert.equal(diff.truncated, false)
  })

  test('file mode collapses a side over 256 KiB to three context lines', async () => {
    write('wide.txt', lines(3000, (i) => `${i} ${'w'.repeat(100)}`))
    commitAll('add wide')
    write('wide.txt', lines(3000, (i) => (i === 1500 ? `changed ${'w'.repeat(100)}` : `${i} ${'w'.repeat(100)}`)))
    const tip = commitAll('change one wide line')
    const diff = await commitDiff(tip, 'wide.txt')
    assert.equal(diff.collapsed, true)
    assert.equal(diff.patch.includes('+changed'), true)
    assert.equal(patchLines(diff.patch) < 30, true)
    assert.equal(diff.truncated, false)
  })

  test('changes mode never collapses and stays at three context lines for a large file', async () => {
    write('many.txt', lines(6000, (i) => `line ${i}`))
    commitAll('add many')
    write('many.txt', lines(6000, (i) => (i === 3000 ? 'changed 3000' : `line ${i}`)))
    const tip = commitAll('change one of many')
    const diff = await commitDiff(tip, 'many.txt', null, 'changes')
    assert.equal(diff.collapsed, false)
    assert.equal(diff.patch.includes('+changed 3000'), true)
    assert.equal(patchLines(diff.patch), 13)
  })

  test('a full-context patch over 5,000 lines collapses even when both sides are smaller', async () => {
    write('swap.txt', lines(4000, (i) => `old ${i}`))
    commitAll('add swap')
    write('swap.txt', lines(4000, (i) => `new ${i}`))
    const tip = commitAll('swap every line')
    const diff = await commitDiff(tip, 'swap.txt')
    assert.equal(diff.collapsed, true)
    assert.equal(diff.truncated, true)
  })

  test('an added file is cut at 5,000 lines in file mode and never collapses', async () => {
    write('long.txt', lines(6000, (i) => `line ${i}`))
    const tip = commitAll('long file')
    const diff = await commitDiff(tip, 'long.txt')
    assert.equal(diff.collapsed, false)
    assert.equal(diff.truncated, true)
    assert.equal(patchLines(diff.patch), 5000)
  })

  test('an added file is cut at 2,000 lines in changes mode', async () => {
    write('long.txt', lines(6000, (i) => `line ${i}`))
    const tip = commitAll('long file')
    const diff = await commitDiff(tip, 'long.txt', null, 'changes')
    assert.equal(diff.collapsed, false)
    assert.equal(diff.truncated, true)
    assert.equal(patchLines(diff.patch), 2000)
  })

  test('a deleted file is cut in file mode and never collapses', async () => {
    write('doomed.txt', lines(6000, (i) => `line ${i}`))
    commitAll('add doomed')
    rmSync(join(repo.main, 'doomed.txt'))
    const tip = commitAll('delete doomed')
    const diff = await commitDiff(tip, 'doomed.txt')
    assert.equal(diff.collapsed, false)
    assert.equal(diff.truncated, true)
    assert.equal(diff.patch.includes('deleted file mode'), true)
  })

  test('a diff of 100 lines of 5,000 characters is whole in file mode and cut at 256 KiB in changes mode', async () => {
    write('wide.txt', lines(100, (i) => `${i} ${'w'.repeat(5000)}`))
    const tip = commitAll('wide file')
    const full = await commitDiff(tip, 'wide.txt')
    assert.equal(full.truncated, false)
    assert.equal(Buffer.byteLength(full.patch) > 400 * 1024, true)
    const changed = await commitDiff(tip, 'wide.txt', null, 'changes')
    assert.equal(changed.truncated, true)
    assert.equal(Buffer.byteLength(changed.patch) <= 256 * 1024, true)
    assert.equal(Buffer.byteLength(changed.patch) > 200 * 1024, true, 'it keeps what fits')
    assert.equal(patchLines(changed.patch) < 2000, true)
  })

  test('a diff that fits is returned whole and not marked', async () => {
    write('small.txt', 'a\nb\n')
    const tip = commitAll('small file')
    const diff = await commitDiff(tip, 'small.txt')
    assert.deepEqual([diff.truncated, diff.binary, diff.collapsed], [false, false, false])
    assert.equal(diff.patch.endsWith('+b\n'), true)
  })

  test('a diff whose characters all escape in JSON still fits in 1 MiB', async () => {
    write('esc.txt', lines(1500, () => '\u0001'.repeat(170)))
    const tip = commitAll('control characters')
    const diff = await commitDiff(tip, 'esc.txt', null, 'changes')
    const bytes = answerBytes(diff)
    console.log(`largest file diff measured: ${bytes} bytes`)
    assert.equal(diff.truncated, true)
    assert.equal(bytes < 1024 * 1024, true, `answer is ${bytes} bytes`)
  })

  test('a 30 MB diff is cut without keeping it all in memory and says so', async () => {
    write('huge.txt', lines(300_000, (i) => `${i} ${'h'.repeat(100)}`))
    const tip = commitAll('huge file')
    const diff = await commitDiff(tip, 'huge.txt')
    assert.equal(diff.truncated, true)
    assert.equal(diff.collapsed, false)
    assert.equal(Buffer.byteLength(diff.patch) <= 900 * 1024, true)
  })

  test('a path that starts with a dash is a path, not an option', async () => {
    write('-dash.txt', 'd\n')
    const tip = commitAll('dash')
    const diff = await commitDiff(tip, '-dash.txt')
    assert.equal(diff.patch.includes('+d'), true)
  })
})

describe('readFileDiff worktree', () => {
  let repo: TempRepo
  beforeEach(() => {
    repo = createTempRepo()
  })
  afterEach(() => repo.cleanup())

  const worktreeDiff = (cwd: string, path: string, mode: 'file' | 'changes' = 'file') =>
    readFileDiff(cwd, { kind: 'worktree', path: cwd }, path, null, mode)
  const patchLines = (patch: string): number => patch.split('\n').length - 1

  test('shows a staged change, an unstaged change and the working tree over the index', async () => {
    repo.commitFile(repo.main, 'staged.txt', 'one\n', NOW + 10)
    repo.commitFile(repo.main, 'unstaged.txt', 'one\n', NOW + 11)
    repo.commitFile(repo.main, 'both.txt', 'one\n', NOW + 12)
    writeFileSync(join(repo.main, 'staged.txt'), 'two\n')
    git(repo.main, 'add', 'staged.txt')
    writeFileSync(join(repo.main, 'unstaged.txt'), 'two\n')
    writeFileSync(join(repo.main, 'both.txt'), 'two\n')
    git(repo.main, 'add', 'both.txt')
    writeFileSync(join(repo.main, 'both.txt'), 'three\n')

    const staged = await worktreeDiff(repo.main, 'staged.txt')
    const unstaged = await worktreeDiff(repo.main, 'unstaged.txt')
    const both = await worktreeDiff(repo.main, 'both.txt')
    assert.equal(staged.patch.includes('+two'), true)
    assert.equal(unstaged.patch.includes('+two'), true)
    assert.equal(both.patch.includes('+three'), true)
    assert.equal(both.patch.includes('+two'), false)
    assert.deepEqual([staged.collapsed, unstaged.collapsed, both.collapsed], [false, false, false])
  })

  test('shows a deleted file with one empty side', async () => {
    repo.commitFile(repo.main, 'gone.txt', 'gone\n', NOW + 20)
    rmSync(join(repo.main, 'gone.txt'))
    const diff = await worktreeDiff(repo.main, 'gone.txt')
    assert.equal(diff.patch.includes('deleted file mode 100644'), true)
    assert.equal(diff.patch.includes('-gone'), true)
    assert.deepEqual([diff.binary, diff.collapsed, diff.truncated], [false, false, false])
  })

  test('builds an untracked file patch with the new file headers and no newline marker', async () => {
    writeFileSync(join(repo.main, 'fresh.txt'), 'a\nb')
    const diff = await worktreeDiff(repo.main, 'fresh.txt')
    assert.equal(diff.patch.includes('diff --git a/fresh.txt b/fresh.txt'), true)
    assert.equal(diff.patch.includes('new file mode 100644'), true)
    assert.equal(diff.patch.includes('--- /dev/null'), true)
    assert.equal(diff.patch.includes('+++ b/fresh.txt'), true)
    assert.equal(diff.patch.includes('@@ -0,0 +1,2 @@'), true)
    assert.equal(diff.patch.includes('+a\n+b\n\\ No newline at end of file\n'), true)
    assert.deepEqual([diff.truncated, diff.binary, diff.collapsed], [false, false, false])
  })

  test('cuts an untracked file over 256 KiB in changes mode instead of failing', async () => {
    writeFileSync(join(repo.main, 'big.txt'), Array.from({ length: 3000 }, (_, i) => `${i} ${'x'.repeat(100)}`).join('\n') + '\n')
    const diff = await worktreeDiff(repo.main, 'big.txt', 'changes')
    assert.equal(diff.truncated, true)
    assert.equal(diff.collapsed, false)
    assert.equal(Buffer.byteLength(diff.patch) <= 256 * 1024, true)
    const full = await worktreeDiff(repo.main, 'big.txt')
    assert.equal(full.truncated, false)
  })

  test('cuts an untracked file over 5,000 lines in file mode', async () => {
    writeFileSync(join(repo.main, 'long.txt'), Array.from({ length: 6000 }, (_, i) => `line ${i}`).join('\n') + '\n')
    const diff = await worktreeDiff(repo.main, 'long.txt')
    assert.equal(diff.truncated, true)
    assert.equal(diff.collapsed, false)
    assert.equal(patchLines(diff.patch), 5000)
  })

  test('a NUL byte makes an untracked file binary with no patch', async () => {
    writeFileSync(join(repo.main, 'blob.bin'), Buffer.from([0, 1, 2, 3, 0, 255]))
    const diff = await worktreeDiff(repo.main, 'blob.bin')
    assert.deepEqual(diff, { patch: '', truncated: false, binary: true, collapsed: false })
  })

  test("a symlink's patch is its target, not the file it points at", async () => {
    symlinkSync('target.txt', join(repo.main, 'link.txt'))
    const diff = await worktreeDiff(repo.main, 'link.txt')
    assert.equal(diff.patch.includes('new file mode 120000'), true)
    assert.equal(diff.patch.includes('+target.txt'), true)
    assert.equal(diff.patch.includes('\\ No newline at end of file'), true)
    assert.deepEqual([diff.binary, diff.collapsed, diff.truncated], [false, false, false])
  })

  test('a FIFO is binary and is never read', async () => {
    execFileSync('mkfifo', [join(repo.main, 'pipe')])
    const diff = await Promise.race([
      worktreeDiff(repo.main, 'pipe'),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('a FIFO was read')), 2000).unref())
    ])
    assert.deepEqual(diff, { patch: '', truncated: false, binary: true, collapsed: false })
  })

  test('a tracked file replaced by a FIFO is binary and is never read', async () => {
    repo.commitFile(repo.main, 'pipe.txt', 'content\n', NOW + 30)
    rmSync(join(repo.main, 'pipe.txt'))
    execFileSync('mkfifo', [join(repo.main, 'pipe.txt')])
    const diff = await Promise.race([
      worktreeDiff(repo.main, 'pipe.txt'),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('a tracked FIFO was read')), 2000).unref())
    ])
    assert.deepEqual(diff, { patch: '', truncated: false, binary: true, collapsed: false })
  })

  test('an empty untracked file has no hunk header', async () => {
    writeFileSync(join(repo.main, 'empty.txt'), '')
    const diff = await worktreeDiff(repo.main, 'empty.txt')
    assert.equal(diff.patch.includes('@@'), false)
    assert.equal(diff.patch.includes('new file mode 100644'), true)
  })

  test('a large binary file is binary without a collapse notice', async () => {
    repo.commitFile(repo.main, 'big.bin', 'a\n', NOW + 31)
    writeFileSync(join(repo.main, 'big.bin'), Buffer.concat([Buffer.from([0]), Buffer.alloc(300 * 1024, 1)]))
    const diff = await worktreeDiff(repo.main, 'big.bin')
    assert.deepEqual([diff.binary, diff.collapsed, diff.truncated], [true, false, false])
  })

  test('a repository with no commit shows files on disk as new', async () => {
    const unborn = join(repo.root, 'unborn')
    mkdirSync(unborn)
    git(unborn, 'init', '-q', '-b', 'main')
    git(unborn, 'config', 'user.name', 'test')
    git(unborn, 'config', 'user.email', 'test@example.invalid')
    writeFileSync(join(unborn, 'fresh.txt'), 'fresh\n')
    const diff = await worktreeDiff(unborn, 'fresh.txt')
    assert.equal(diff.patch.includes('new file mode 100644'), true)
    assert.equal(diff.patch.includes('+fresh'), true)
    assert.deepEqual([diff.truncated, diff.binary, diff.collapsed], [false, false, false])
  })

  test('a file only in the index takes its content from the index', async () => {
    writeFileSync(join(repo.main, 'indexed.txt'), 'only in index\n')
    git(repo.main, 'add', 'indexed.txt')
    rmSync(join(repo.main, 'indexed.txt'))
    const diff = await worktreeDiff(repo.main, 'indexed.txt')
    assert.equal(diff.patch.includes('new file mode 100644'), true)
    assert.equal(diff.patch.includes('+only in index'), true)
  })

  test('a file only in the index of an unborn repository takes its content from the index', async () => {
    const unborn = join(repo.root, 'unborn-index')
    mkdirSync(unborn)
    git(unborn, 'init', '-q', '-b', 'main')
    git(unborn, 'config', 'user.name', 'test')
    git(unborn, 'config', 'user.email', 'test@example.invalid')
    writeFileSync(join(unborn, 'staged.txt'), 'staged\n')
    git(unborn, 'add', 'staged.txt')
    rmSync(join(unborn, 'staged.txt'))
    const diff = await worktreeDiff(unborn, 'staged.txt')
    assert.equal(diff.patch.includes('+staged'), true)
    assert.equal(diff.binary, false)
  })
})

describe('parseStatusPorcelain', () => {
  // `git status --porcelain -z` output from git 2.53.0 in a repo with a modified, a staged-new, a
  // renamed (staged), a deleted and an untracked file. Entries end in NUL; a rename is `new\0old\0`.
  const OUT = ' M a.txt\0A  b.txt\0R  new name.txt\0old name.txt\0 D gone.txt\0?? untracked dir/\0'

  test('reads the two-letter code and the path of each entry, and the old path of a rename', () => {
    assert.deepEqual(parseStatusPorcelain(OUT), [
      { code: ' M', path: 'a.txt', oldPath: null },
      { code: 'A ', path: 'b.txt', oldPath: null },
      { code: 'R ', path: 'new name.txt', oldPath: 'old name.txt' },
      { code: ' D', path: 'gone.txt', oldPath: null },
      { code: '??', path: 'untracked dir/', oldPath: null }
    ])
  })

  test('a clean worktree prints nothing and has no entries', () => {
    assert.deepEqual(parseStatusPorcelain(''), [])
  })
})

describe('mapWithLimit', () => {
  test('keeps the order of the results and never runs more than the limit at once', async () => {
    let running = 0
    let peak = 0
    const out = await mapWithLimit([1, 2, 3, 4, 5, 6, 7, 8, 9], 4, async (n) => {
      running++
      peak = Math.max(peak, running)
      await new Promise((resolve) => setTimeout(resolve, 5 + (n % 3) * 3))
      running--
      return n * 10
    })
    assert.deepEqual(out, [10, 20, 30, 40, 50, 60, 70, 80, 90])
    assert.equal(peak, 4)
  })
})

describe('readStatuses', () => {
  let repo: TempRepo
  beforeEach(() => {
    repo = createTempRepo()
  })
  afterEach(() => repo.cleanup())

  const byPath = (statuses: Awaited<ReturnType<typeof readStatuses>>) => new Map(statuses.map((s) => [s.path, s]))

  test('lists the uncommitted files of each worktree with their codes, and a clean worktree has none', async () => {
    const feature = repo.addWorktree('feature')
    repo.commitFile(feature, 'keep.txt', 'k\n', NOW + 1)
    repo.commitFile(feature, 'old.txt', 'o\n', NOW + 2)
    repo.commitFile(feature, 'gone.txt', 'g\n', NOW + 3)
    writeFileSync(join(feature, 'keep.txt'), 'changed\n')
    git(feature, 'mv', 'old.txt', 'renamed.txt')
    rmSync(join(feature, 'gone.txt'))
    writeFileSync(join(feature, 'new.txt'), 'n\n')
    git(feature, 'add', 'new.txt')
    mkdirSync(join(feature, 'dir with space'))
    writeFileSync(join(feature, 'dir with space', 'u.txt'), 'u\n')

    const statuses = byPath(await readStatuses(await listWorktrees(repo.main)))
    const here = statuses.get(feature)!
    assert.deepEqual([here.failed, here.truncated, here.fileCount], [false, false, 5])
    assert.deepEqual(
      [...here.files].sort((a, b) => a.path.localeCompare(b.path)),
      [
        { code: '??', path: 'dir with space/', oldPath: null },
        { code: ' D', path: 'gone.txt', oldPath: null },
        { code: ' M', path: 'keep.txt', oldPath: null },
        { code: 'A ', path: 'new.txt', oldPath: null },
        { code: 'R ', path: 'renamed.txt', oldPath: 'old.txt' }
      ]
    )
    assert.deepEqual(statuses.get(repo.main), { path: repo.main, files: [], fileCount: 0, truncated: false, failed: false })
  })

  test('a prunable worktree, a bare repository and a worktree that cannot be read are not run, or are marked failed', async () => {
    const gone = repo.addWorktree('gone')
    rmSync(gone, { recursive: true })
    const worktrees = await listWorktrees(repo.main)
    assert.equal(worktrees.find((w) => w.path === gone)?.prunable, true)
    assert.deepEqual((await readStatuses(worktrees)).map((s) => s.path), [repo.main])

    const bare = createTempRepo({ bare: true })
    try {
      const barePath = bare.addWorktree('linked')
      writeFileSync(join(barePath, 'x.txt'), 'x\n')
      const paths = (await readStatuses(await listWorktrees(bare.main))).map((s) => s.path)
      assert.deepEqual(paths, [barePath])
    } finally {
      bare.cleanup()
    }

    const broken = { ...worktrees[0], path: join(repo.root, 'no-such-folder') }
    assert.deepEqual(await readStatuses([broken]), [{ path: broken.path, files: [], fileCount: 0, truncated: false, failed: true }])
  })

  test(`more than ${STATUS_FILES_MAX} changed files keep ${STATUS_FILES_MAX}, count them all and say it cut`, async () => {
    const feature = repo.addWorktree('feature')
    for (let i = 0; i < STATUS_FILES_MAX + 25; i++) writeFileSync(join(feature, `f${i}.txt`), 'x\n')
    const here = byPath(await readStatuses(await listWorktrees(repo.main))).get(feature)!
    assert.deepEqual([here.files.length, here.fileCount, here.truncated], [STATUS_FILES_MAX, STATUS_FILES_MAX + 25, true])
  })

  test('the answer for many worktrees with long paths stays under 1 MiB', async () => {
    const long = 'p'.repeat(200)
    const roots = Array.from({ length: 12 }, (_, i) => repo.addWorktree(`w${i}`))
    for (const root of roots) for (let i = 0; i < STATUS_FILES_MAX; i++) writeFileSync(join(root, `${long}${i}.txt`), 'x\n')
    const statuses = await readStatuses(await listWorktrees(repo.main))
    assert.equal(answerBytes({ statuses }) < 1024 * 1024, true)
    assert.equal(statuses.every((s) => s.fileCount === s.files.length || s.truncated), true)
  })

  test('reading the status does not rewrite the worktree index, even when the stat data is stale', async () => {
    const feature = repo.addWorktree('feature')
    repo.commitFile(feature, 'f.txt', 'f\n', NOW + 1)
    // Same content, new mtime: a plain `git status` would refresh and rewrite the index.
    const later = new Date(Date.now() + 60_000)
    utimesSync(join(feature, 'f.txt'), later, later)
    const indexPath = git(feature, '--no-optional-locks', 'rev-parse', '--path-format=absolute', '--git-path', 'index').trim()
    const before = readFileSync(indexPath)

    const statuses = byPath(await readStatuses(await listWorktrees(repo.main)))
    assert.equal(statuses.get(feature)!.fileCount, 0)
    assert.equal(Buffer.compare(readFileSync(indexPath), before), 0)
    assert.equal(existsSync(`${indexPath}.lock`), false)
  })
})

describe('readFingerprint', () => {
  let repo: TempRepo
  beforeEach(() => {
    repo = createTempRepo()
  })
  afterEach(() => repo.cleanup())

  const digest = async (): Promise<string> => readFingerprint(repo.main, await listWorktrees(repo.main))

  test('is 64 hex, ignores a dirty file, and changes on commit, branch, remote ref, stash, lock and worktree add/remove', async () => {
    const feature = repo.addWorktree('feature')
    repo.commitFile(feature, 'f.txt', 'f\n', NOW + 1)
    let before = await digest()
    assert.match(before, /^[0-9a-f]{64}$/)
    assert.equal(await digest(), before)

    writeFileSync(join(feature, 'dirty.txt'), 'd\n')
    assert.equal(await digest(), before, 'an unstaged file is a status change, not a fingerprint change')

    repo.commitFile(repo.main, 'c.txt', 'c\n', NOW + 2)
    let after = await digest()
    assert.notEqual(after, before, 'a commit moves a ref and a HEAD')
    before = after

    git(repo.main, 'branch', 'topic')
    after = await digest()
    assert.notEqual(after, before, 'a new branch is a new ref')
    before = after
    git(repo.main, 'branch', '-D', 'topic')
    after = await digest()
    assert.notEqual(after, before, 'a deleted branch leaves the ref table')
    before = after

    git(repo.main, 'update-ref', 'refs/remotes/origin/x', git(repo.main, 'rev-parse', 'HEAD').trim())
    after = await digest()
    assert.notEqual(after, before, 'a fetched remote ref is in the fingerprint')
    before = after

    writeFileSync(join(repo.main, 's1.txt'), 's1\n')
    git(repo.main, 'stash', 'push', '-u', '-m', 'one')
    after = await digest()
    assert.notEqual(after, before, 'a new stash entry is a new ref')
    before = after
    writeFileSync(join(repo.main, 's2.txt'), 's2\n')
    git(repo.main, 'stash', 'push', '-u', '-m', 'two')
    after = await digest()
    assert.notEqual(after, before, 'a second stash moves the stash tip')
    before = after
    git(repo.main, 'stash', 'drop', 'stash@{1}')
    after = await digest()
    assert.notEqual(after, before, 'dropping the older stash entry changes only the stash reflog')
    before = after

    git(repo.main, 'worktree', 'lock', feature)
    after = await digest()
    assert.notEqual(after, before, 'a locked worktree is a worktree field')
    before = after
    git(repo.main, 'worktree', 'unlock', feature)
    after = await digest()
    assert.notEqual(after, before, 'an unlocked worktree is a worktree field')
    before = after

    const added = repo.addWorktree('added')
    after = await digest()
    assert.notEqual(after, before, 'a new worktree is a new row')
    before = after
    git(repo.main, 'worktree', 'remove', added)
    after = await digest()
    assert.notEqual(after, before, 'a removed worktree is a missing row')
  })

  test('answers for a bare repository, where stash list cannot run', async () => {
    const bare = createTempRepo({ bare: true })
    try {
      assert.match(await readFingerprint(bare.main, await listWorktrees(bare.main)), /^[0-9a-f]{64}$/)
    } finally {
      bare.cleanup()
    }
  })
})

describe('read-only git', () => {
  let repo: TempRepo
  beforeEach(() => {
    repo = createTempRepo()
  })
  afterEach(() => repo.cleanup())

  test('every git call passes --no-optional-locks, and no read changes the index or leaves a lock', async () => {
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
    const shimDir = join(repo.root, 'shim')
    const log = join(repo.root, 'git-calls.log')
    mkdirSync(shimDir)
    writeFileSync(join(shimDir, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${realGit}' "$@"\n`)
    chmodSync(join(shimDir, 'git'), 0o755)

    const feature = repo.addWorktree('feature')
    repo.commitFile(feature, 'f.txt', 'f', NOW + 10)
    const head = sha(feature, 'HEAD')
    const indexBefore = readFileSync(join(repo.main, '.git', 'index'))

    const originalPath = process.env.PATH
    process.env.PATH = `${shimDir}:${originalPath}`
    try {
      const worktrees = await listWorktrees(feature)
      await readCommitPage(feature, worktrees, 0)
      await readRefs(feature)
      await readCommitDetail(feature, head)
      await readFileDiff(feature, { kind: 'commit', sha: head }, 'f.txt', null, 'file')
      await readStatuses(worktrees)
      await readFingerprint(feature, worktrees)
    } finally {
      process.env.PATH = originalPath
    }

    const calls = readFileSync(log, 'utf8').trim().split('\n')
    assert.equal(calls.some((call) => call.includes(' status ')), true, 'status was not called')
    assert.equal(calls.length >= 8, true, `only ${calls.length} calls were logged`)
    for (const call of calls) assert.equal(call.startsWith('--no-optional-locks '), true, call)
    assert.equal(Buffer.compare(readFileSync(join(repo.main, '.git', 'index')), indexBefore), 0)
    assert.equal(git(repo.main, 'status', '--porcelain'), '')
  })
})
