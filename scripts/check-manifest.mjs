// Checks what Orca will show the user for this plugin: `orca plugin inspect <dir> --json`.
// Usage: node scripts/check-manifest.mjs [plugin-dir]   (default: the repo root)
// Exit 0 when every check passes, 1 otherwise. Each failed check is printed.
//
// Command ids are not in inspect's JSON (it lists the command title; a keybinding's `detail` is
// its command id), so the command id is also read from orca-plugin.json.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const COMMAND_ID = 'worktree-graph.open'
const COMMAND_TITLE = 'Worktree Graph: Open'
const KEY = 'Mod+Alt+G'
const SENTINEL = '.orca-graph'
const CAPABILITIES = ['notifications:show', 'workspace:read', 'workspace:write']
const FALLBACK_ORCA = '/Applications/Orca.app/Contents/Resources/bin/orca'
const TIMEOUT_MS = 60_000

const dir = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..'))
const failures = []
const expect = (ok, message) => {
  if (!ok) failures.push(message)
}

function runInspect() {
  for (const orca of ['orca', FALLBACK_ORCA]) {
    if (orca === FALLBACK_ORCA && !existsSync(orca)) break
    const run = spawnSync(orca, ['plugin', 'inspect', dir, '--json'], { encoding: 'utf8', timeout: TIMEOUT_MS })
    if (run.error?.code === 'ENOENT') continue
    if (run.error) throw run.error
    try {
      return JSON.parse(run.stdout)
    } catch {
      throw new Error(`orca plugin inspect printed no JSON (exit ${run.status}): ${run.stdout}${run.stderr}`)
    }
  }
  throw new Error(`orca not found on PATH or at ${FALLBACK_ORCA}`)
}

const inspect = runInspect()
const plugin = inspect.ok ? inspect.result.plugin : inspect.error?.data?.plugin
if (!inspect.ok) {
  failures.push(`inspect failed: ${(inspect.error?.data?.errors ?? [inspect.error?.message]).join('; ')}`)
}

if (plugin) {
  const { execution, capabilities, contributions } = plugin.grants
  const hasContribution = (kind, name, detail) =>
    contributions.some((c) => c.kind === kind && c.name === name && (detail === undefined || c.detail === detail))

  expect(execution === 'trusted-worker', `execution is ${execution}, expected trusted-worker`)
  const kinds = capabilities.map((c) => c.kind).sort()
  expect(
    JSON.stringify(kinds) === JSON.stringify(CAPABILITIES),
    `capabilities are [${kinds}], expected exactly [${CAPABILITIES}]`
  )
  expect(hasContribution('commands', COMMAND_TITLE), `no command titled "${COMMAND_TITLE}"`)
  expect(hasContribution('keybindings', KEY, COMMAND_ID), `no keybinding ${KEY} for ${COMMAND_ID}`)
  expect(hasContribution('customEditors', 'Worktree Graph'), 'no custom editor titled "Worktree Graph"')
}

const manifest = JSON.parse(readFileSync(join(dir, 'orca-plugin.json'), 'utf8'))
const commandIds = (manifest.contributes?.commands ?? []).map((c) => c.id)
expect(commandIds.includes(COMMAND_ID), `orca-plugin.json has no command ${COMMAND_ID} (has [${commandIds}])`)
const statusBarItems = manifest.contributes?.statusBarItems ?? []
expect(statusBarItems.some((item) => item.command === COMMAND_ID), `orca-plugin.json has no status bar item for ${COMMAND_ID}`)
const newFiles = manifest.contributes?.newFiles ?? []
expect(newFiles.some((item) => item.extension === SENTINEL), `orca-plugin.json has no new file for ${SENTINEL}`)
const customEditors = manifest.contributes?.customEditors ?? []
expect(
  customEditors.some((editor) => [...(editor.filenames ?? []), ...(editor.extensions ?? [])].includes(SENTINEL)),
  `orca-plugin.json has no custom editor for ${SENTINEL}`
)

if (failures.length > 0) {
  console.error(`check-manifest: ${failures.length} check(s) failed in ${dir}`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log(`check-manifest: ok (${dir})`)
