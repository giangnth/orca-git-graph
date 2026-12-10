import { assert, describe, test } from 'orca/testing'
import type { PushTargetsAnswer } from '../src/protocol.ts'
import { commitMenuEntries, discardBlockedReason, discardConfirm, pushMenuState, type MenuEntry } from './menu.ts'

const SHA = 'a'.repeat(40)
const TARGET = { branch: 'main', remote: 'origin', remoteRef: 'refs/heads/main', label: 'origin/main' }
const item = (entry: MenuEntry): Extract<MenuEntry, { kind: 'item' }> => {
  assert.equal(entry.kind, 'item')
  return entry as Extract<MenuEntry, { kind: 'item' }>
}

describe('commitMenuEntries', () => {
  const actions = (log: string[]) => ({
    push: (sha: string, branch: string, target: string) => log.push(`push ${sha} ${branch} ${target}`),
    copy: (sha: string) => log.push(`copy ${sha}`)
  })

  test('the menu is push, a separator, then copy', () => {
    const entries = commitMenuEntries(SHA, null, { ok: true, ...TARGET }, null, actions([]))
    assert.deepEqual(entries.map((entry) => entry.kind), ['item', 'separator', 'item'])
    assert.equal(item(entries[2]).label, 'menu.copySha')
  })

  test('copy runs with the full sha and stays enabled while a push runs', () => {
    const log: string[] = []
    const entries = commitMenuEntries(SHA, { sha: SHA, target: 'origin/main' }, null, null, actions(log))
    const copy = item(entries[2])
    assert.equal(copy.disabled, false)
    copy.run?.()
    assert.deepEqual(log, [`copy ${SHA}`])
  })

  test('copy stays enabled while the push target is still being checked or blocked', () => {
    const blocked: PushTargetsAnswer = { ok: false, reason: 'needs-force' }
    for (const targets of [null, blocked]) {
      const entries = commitMenuEntries(SHA, null, targets, null, actions([]))
      assert.equal(item(entries[2]).disabled, false)
    }
  })

  test('push runs only in the ready state, with the branch and target', () => {
    const log: string[] = []
    const entries = commitMenuEntries(SHA, null, { ok: true, ...TARGET }, null, actions(log))
    item(entries[0]).run?.()
    assert.deepEqual(log, [`push ${SHA} main origin/main`])
  })

  test('a blocked or checking push item runs nothing', () => {
    const blocked: PushTargetsAnswer = { ok: false, reason: 'needs-force' }
    for (const targets of [null, blocked]) {
      const log: string[] = []
      const push = item(commitMenuEntries(SHA, null, targets, null, actions(log))[0])
      assert.equal(push.run, null)
      assert.deepEqual(log, [])
    }
  })
})

describe('pushMenuState', () => {
  test('before the worker answers, the item is checking', () => {
    assert.deepEqual(pushMenuState(null, null), { kind: 'checking' })
  })

  test('a pushable commit is ready with its branch and target', () => {
    assert.deepEqual(pushMenuState(null, { ok: true, ...TARGET }), { kind: 'ready', branch: 'main', target: 'origin/main' })
  })

  test('every block reason is passed through', () => {
    for (const reason of ['detached', 'not-on-branch', 'no-upstream', 'local-upstream', 'already-pushed', 'needs-force'] as const) {
      assert.deepEqual(pushMenuState(null, { ok: false, reason }), { kind: 'blocked', reason })
    }
  })

  test('while one push runs, the item stays pushing and cannot start a second', () => {
    assert.deepEqual(pushMenuState({ sha: SHA, target: 'origin/main' }, { ok: true, ...TARGET }), { kind: 'pushing', target: 'origin/main' })
  })

  test('a push whose target is not known yet still blocks a second one', () => {
    assert.deepEqual(pushMenuState({ sha: SHA, target: null }, null), { kind: 'pushing', target: null })
  })
})

describe('discardBlockedReason', () => {
  test('a folder row cannot be discarded', () => {
    assert.equal(discardBlockedReason('??', 'dir/'), 'directory')
  })

  test('a file in conflict cannot be discarded', () => {
    for (const code of ['UU', 'AA', 'DD', 'AU', 'UA', 'DU', 'UD']) assert.equal(discardBlockedReason(code, 'a.txt'), 'conflict', code)
  })

  test('an ordinary changed, new or untracked file can', () => {
    for (const [code, path] of [[' M', 'a.txt'], ['??', 'a.txt'], ['A ', 'a.txt'], ['R ', 'a.txt']] as const) {
      assert.equal(discardBlockedReason(code, path), null, code)
    }
  })
})

describe('discardConfirm', () => {
  test('a tracked change says both staged and unstaged changes are lost', () => {
    assert.equal(discardConfirm('restore', 'src/a.ts', null).body, 'discard.confirm.restore')
  })

  test('a new staged file says it leaves the index and the disk', () => {
    assert.equal(discardConfirm('delete-new', 'src/a.ts', null).body, 'discard.confirm.new')
  })

  test('an untracked file says it is deleted from the disk', () => {
    assert.equal(discardConfirm('delete-untracked', 'notes.txt', null).body, 'discard.confirm.untracked')
  })

  test('a rename names both paths', () => {
    assert.equal(discardConfirm('restore-rename', 'new.ts', 'old.ts').body, 'discard.confirm.rename')
  })

  test('Cancel is the button the dialog offers first', () => {
    assert.equal(discardConfirm('restore', 'a.txt', null).cancel, 'discard.confirm.cancel')
  })
})
