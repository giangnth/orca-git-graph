// The Graph tab opens a file, so the plugin keeps an empty `.orca-graph` in each worktree it opens
// a graph for. A line in the repo's info/exclude keeps that file out of `git status`.
// Why: docs/adr/0001-ui-graph-tab-qua-file-moi.md
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const SENTINEL = '.orca-graph'
const GIT_TIMEOUT_MS = 10_000

// Exit code 0 is true, exit code 1 is false. Any other failure (not a repo, timeout) throws.
async function gitAnswers(cwd: string, args: string[]): Promise<boolean> {
  try {
    await run('git', args, { cwd, timeout: GIT_TIMEOUT_MS })
    return true
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return false
    throw error
  }
}

async function gitOutput(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run('git', args, { cwd, timeout: GIT_TIMEOUT_MS })
  return stdout.trim()
}

// Worktrees of one repo share one info/exclude, so their read-then-append must not interleave.
// The queue is keyed by that file's path.
const queues = new Map<string, Promise<unknown>>()

function serialize(key: string, task: () => Promise<void>): Promise<void> {
  const previous = queues.get(key) ?? Promise.resolve()
  const result = previous.then(task)
  queues.set(key, result.catch(() => undefined))
  return result
}

async function excludeSentinel(worktreePath: string, excludePath: string): Promise<void> {
  if (await gitAnswers(worktreePath, ['ls-files', '--error-unmatch', SENTINEL])) return
  if (await gitAnswers(worktreePath, ['check-ignore', '-q', SENTINEL])) return

  await mkdir(dirname(excludePath), { recursive: true })
  const current = existsSync(excludePath) ? await readFile(excludePath, 'utf8') : ''
  const separator = current === '' || current.endsWith('\n') ? '' : '\n'
  await appendFile(excludePath, `${separator}${SENTINEL}\n`)
}

/** Makes `<worktreePath>/.orca-graph` exist and keeps it out of `git status`. Throws when git fails. */
export async function ensureSentinel(worktreePath: string): Promise<void> {
  const excludePath = await gitOutput(worktreePath, [
    'rev-parse',
    '--path-format=absolute',
    '--git-path',
    'info/exclude'
  ])
  await serialize(excludePath, () => excludeSentinel(worktreePath, excludePath))

  const file = join(worktreePath, SENTINEL)
  if (!existsSync(file)) await writeFile(file, '')
}
