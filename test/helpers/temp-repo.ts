// Test fixture builder. Every record a test reads comes from this code path: real `git init`,
// `git commit` and `git worktree add` run in a directory under os.tmpdir(). Nothing here touches
// a real repository or an Orca worktree. Paths are realpath'd because macOS tmpdir is a symlink
// (/var -> /private/var) and git prints the resolved form.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Keep the user's global and system git config (excludesFile, hooks, identity) out of the tests.
process.env.GIT_CONFIG_GLOBAL = '/dev/null'
process.env.GIT_CONFIG_NOSYSTEM = '1'

const GIT_TIMEOUT_MS = 10_000

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', timeout: GIT_TIMEOUT_MS })
}

/** Like `git`, with `input` on stdin (for `git update-ref --stdin`). */
export function gitInput(cwd: string, input: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, input, encoding: 'utf8', timeout: GIT_TIMEOUT_MS })
}

export type TempRepo = {
  /** The temp directory that holds the main worktree and every worktree `addWorktree` makes. */
  root: string
  /** The main worktree, one commit on branch `main`. With `{ bare: true }`, a bare repository. */
  main: string
  /** `git worktree add -b <name>` next to the main worktree; returns its realpath. */
  addWorktree(name: string): string
  /**
   * Writes `content` to `file` in `cwd`, `git add` and `git commit`. `unixTime` sets the author
   * and committer date, so a test can give every commit its own date.
   */
  commitFile(cwd: string, file: string, content: string, unixTime?: number): void
  /**
   * Makes a real bare repository `origin.git` next to the main worktree, adds it as remote `origin`
   * and runs `git push -u origin main`, so `main` has an upstream and `refs/remotes/origin/main`
   * exists. Returns the bare repository's path. Not for `{ bare: true }` repos.
   */
  addOrigin(): string
  /** Removes the whole temp directory. */
  cleanup(): void
}

export function createTempRepo(options: { bare?: boolean } = {}): TempRepo {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-graph-test-')))
  const seed = join(root, options.bare ? 'seed' : 'main')
  mkdirSync(seed)
  git(seed, 'init', '-q', '-b', 'main')
  git(seed, 'config', 'user.name', 'test')
  git(seed, 'config', 'user.email', 'test@example.invalid')

  const commitFile = (cwd: string, file: string, content: string, unixTime?: number): void => {
    writeFileSync(join(cwd, file), content)
    git(cwd, 'add', file)
    const date = unixTime === undefined ? {} : { GIT_AUTHOR_DATE: `${unixTime} +0000`, GIT_COMMITTER_DATE: `${unixTime} +0000` }
    execFileSync('git', ['commit', '-q', '-m', `add ${file}`], {
      cwd,
      timeout: GIT_TIMEOUT_MS,
      env: { ...process.env, ...date }
    })
  }
  commitFile(seed, 'README.md', 'hello\n')

  let main = seed
  if (options.bare) {
    main = join(root, 'main.git')
    git(root, 'clone', '-q', '--bare', seed, main)
    git(main, 'config', 'user.name', 'test')
    git(main, 'config', 'user.email', 'test@example.invalid')
    rmSync(seed, { recursive: true, force: true })
  }

  return {
    root,
    main,
    addWorktree(name) {
      const path = join(root, name)
      git(main, 'worktree', 'add', '-q', '-b', name, path)
      return realpathSync(path)
    },
    commitFile,
    addOrigin() {
      const origin = join(root, 'origin.git')
      git(root, 'init', '-q', '--bare', '-b', 'main', origin)
      git(main, 'remote', 'add', 'origin', origin)
      git(main, 'push', '-q', '-u', 'origin', 'main')
      return realpathSync(origin)
    },
    cleanup() {
      rmSync(root, { recursive: true, force: true })
    }
  }
}

/**
 * Appends `count` empty commits to `ref` (a branch name that exists) in one `git fast-import`
 * run, a linear chain. The commit at index i has the committer date `firstUnixTime + i`, so later
 * commits are newer. Returns the sha of the last commit. `git fast-import` is used because a
 * loop of `git commit` takes minutes for thousands of commits.
 */
export function addEmptyCommits(
  cwd: string,
  ref: string,
  count: number,
  firstUnixTime: number,
  options: { message?: (i: number) => string; author?: string } = {}
): string {
  const author = options.author ?? 'test'
  const lines: string[] = [`commit refs/heads/${ref}`]
  for (let i = 0; i < count; i++) {
    const message = options.message?.(i) ?? `generated commit ${i}`
    if (i > 0) lines.push(`commit refs/heads/${ref}`)
    lines.push(`committer ${author} <test@example.invalid> ${firstUnixTime + i} +0000`)
    lines.push(`data ${Buffer.byteLength(message)}`, message)
    if (i === 0) lines.push(`from refs/heads/${ref}^0`)
    lines.push('')
  }
  execFileSync('git', ['fast-import', '--quiet', '--force'], { cwd, input: lines.join('\n'), timeout: GIT_TIMEOUT_MS })
  return git(cwd, 'rev-parse', `refs/heads/${ref}`).trim()
}
