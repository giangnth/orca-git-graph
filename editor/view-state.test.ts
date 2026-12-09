import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readView, viewKey, writeView, type SavedView, type StorageLike } from './view-state.ts'

class Memory implements StorageLike {
  private store = new Map<string, string>()
  getItem(key: string): string | null {
    return this.store.get(key) ?? null
  }
  setItem(key: string, value: string): void {
    this.store.set(key, value)
  }
}

const SHA = 'a'.repeat(40)

/** The record the editor writes in `currentView` (editor/main.ts): scrolls, mode/scope, selection, open file. */
const full: SavedView = {
  v: 1,
  graph: 240,
  refs: 12,
  detail: 80,
  diff: 30,
  mode: 'inline',
  scope: 'changes',
  selection: { kind: 'commit', sha: SHA },
  file: { source: { kind: 'commit', sha: SHA }, path: 'src/a.ts', oldPath: 'src/old.ts' }
}

test('the key is per workspace', () => {
  const memory = new Memory()
  const one = viewKey('ws-one')
  const two = viewKey('ws-two')
  assert.notEqual(one, two)
  assert.equal(one, 'worktree-graph.view.ws-one')
  writeView(memory, 'ws-one', full)
  assert.equal(readView(memory, 'ws-two'), null)
  assert.deepEqual(readView(memory, 'ws-one'), full)
})

test('a full view survives a round trip', () => {
  const memory = new Memory()
  assert.equal(writeView(memory, 'ws', full), true)
  assert.deepEqual(readView(memory, 'ws'), full)
})

test('mode and scope survive with no open file', () => {
  const memory = new Memory()
  const view: SavedView = { ...full, selection: null, file: null }
  writeView(memory, 'ws', view)
  assert.deepEqual(readView(memory, 'ws'), view)
})

test('corrupt, absent and foreign-version values read as null', () => {
  const memory = new Memory()
  assert.equal(readView(memory, 'ws'), null)
  memory.setItem(viewKey('ws'), '{')
  assert.equal(readView(memory, 'ws'), null)
  memory.setItem(viewKey('ws'), '')
  assert.equal(readView(memory, 'ws'), null)
  memory.setItem(viewKey('ws'), 'null')
  assert.equal(readView(memory, 'ws'), null)
  memory.setItem(viewKey('ws'), JSON.stringify({ ...full, v: 999 }))
  assert.equal(readView(memory, 'ws'), null)
  memory.setItem(viewKey('ws'), '"text"')
  assert.equal(readView(memory, 'ws'), null)
})

test('invalid fields are rejected', () => {
  const memory = new Memory()
  const reject = (view: unknown): void => {
    memory.setItem(viewKey('ws'), JSON.stringify(view))
    assert.equal(readView(memory, 'ws'), null)
  }
  reject({ ...full, graph: -1 })
  reject({ ...full, refs: Number.NaN })
  reject({ ...full, detail: Number.POSITIVE_INFINITY })
  reject({ ...full, diff: -5 })
  reject({ ...full, mode: 'wrapped' })
  reject({ ...full, scope: 'all' })
  reject({ ...full, selection: { kind: 'commit', sha: '' } })
  reject({ ...full, selection: { kind: 'tag', name: 'v1' } })
  reject({ ...full, selection: { kind: 'wip', path: '' } })
  reject({ ...full, file: { source: { kind: 'commit', sha: '' }, path: 'a.ts', oldPath: '' } })
  reject({ ...full, file: { source: { kind: 'worktree', path: 'wt' }, path: '', oldPath: '' } })
})

test('a file for a different selection drops only the file', () => {
  const memory = new Memory()
  const other = 'b'.repeat(40)
  memory.setItem(
    viewKey('ws'),
    JSON.stringify({ ...full, file: { source: { kind: 'commit', sha: other }, path: 'src/a.ts', oldPath: '' } })
  )
  assert.deepEqual(readView(memory, 'ws'), { ...full, file: null })
})

test('a storage that throws never breaks the tab', () => {
  const throwing: StorageLike = {
    getItem(): string | null {
      throw new Error('SecurityError')
    },
    setItem(): void {
      throw new Error('QuotaExceededError')
    }
  }
  assert.equal(readView(throwing, 'ws'), null)
  assert.equal(writeView(throwing, 'ws', full), false)
})
