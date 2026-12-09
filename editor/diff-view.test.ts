// The diff pane's HTML for every state it can be in. The patches are the shapes
// `editor/patch.test.ts` builds from `git diff-tree -p`: file headers, hunk headers, context,
// removed and added lines, and a paired change that marks the characters inside the lines.
import { assert, describe, test } from 'orca/testing'
import type { FileDiff } from '../src/protocol.ts'
import { diffBlockCount, openFailureText, renderDiffPane, type DiffPaneView, type OpenFailure } from './diff-view.ts'

const diffOf = (...lines: string[]): string => lines.join('\n') + '\n'

const twoHunkPatch = diffOf(
  'diff --git a/notes.txt b/notes.txt',
  'index 1111111..2222222 100644',
  '--- a/notes.txt',
  '+++ b/notes.txt',
  '@@ -1,3 +1,3 @@ notes',
  ' alpha',
  '-let x = 1',
  '+let x = 2',
  ' omega',
  '@@ -10,2 +10,2 @@',
  ' ten',
  '-eleven',
  '+ELEVEN'
)

const changedCharactersPatch = diffOf('--- a/c.txt', '+++ b/c.txt', '@@ -1,2 +1,2 @@', '-a<b>c', '+a<i>d')

const ready = (overrides: Partial<FileDiff> = {}): FileDiff => ({
  patch: twoHunkPatch,
  truncated: false,
  binary: false,
  collapsed: false,
  openable: true,
  ...overrides
})

const view = (overrides: Partial<DiffPaneView> = {}): DiffPaneView => ({
  path: 'notes.txt',
  oldPath: null,
  mode: 'split',
  scope: 'file',
  state: { state: 'ready', diff: ready() },
  block: 0,
  blockCount: 2,
  openFailure: null,
  ...overrides
})

const tagOf = (html: string, marker: string): string => html.match(new RegExp(`<button[^>]*${marker}[^>]*>`))?.[0] ?? ''
const count = (html: string, pattern: RegExp): number => [...html.matchAll(pattern)].length

describe('ready split', () => {
  const html = renderDiffPane(view())

  test('draws a gutter and a side for every row in each pane, with the hunk headers in both', () => {
    assert.equal(count(html, /class="dl dl-split/g), 10)
    assert.equal(count(html, /class="gutter gutter-old"/g), 5)
    assert.equal(count(html, /class="gutter gutter-new"/g), 5)
    assert.equal(count(html, /class="dl dl-hunk"/g), 4)
    assert.equal(count(html, /@@ -1,3 \+1,3 @@ notes/g), 2)
  })

  test('numbers the old and the new side', () => {
    assert.equal(html.includes('<span class="gutter gutter-old">1</span>'), true)
    assert.equal(html.includes('<span class="gutter gutter-new">1</span>'), true)
    assert.equal(html.includes('<span class="gutter gutter-old">10</span>'), true)
    assert.equal(html.includes('<span class="gutter gutter-new">11</span>'), true)
  })

  test('marks the paired change and the characters inside it', () => {
    assert.equal(count(html, /class="dl dl-split changed"/g), 4)
    assert.equal(count(html, /class="intra"/g), 4)
    assert.equal(html.includes('<span class="intra">1</span>'), true)
    assert.equal(html.includes('<span class="intra">ELEVEN</span>'), true)
  })

  test('marks the first row of each change block', () => {
    assert.equal(count(html, /data-block="/g), 2)
    assert.equal(html.includes('data-block="0"'), true)
    assert.equal(html.includes('data-block="1"'), true)
  })

  test('gives each side its own pane, with the same rows in the same order', () => {
    assert.equal(html.includes('class="diff-grid diff-grid-split"'), true)
    const [oldPane, newPane] = html.split('class="split-pane split-pane-new"')
    assert.equal(count(oldPane, /class="dl dl-split/g), 5)
    assert.equal(count(newPane, /class="dl dl-split/g), 5)
    assert.equal(count(oldPane, /class="dl dl-hunk"/g), 2)
    assert.equal(count(newPane, /class="dl dl-hunk"/g), 2)
    assert.equal(count(html, /class="gutter gutter-old"[^>]*data-block=/g), 2)
  })
})

describe('ready inline', () => {
  const html = renderDiffPane(view({ mode: 'inline' }))

  test('draws one row per patch line and no split row', () => {
    assert.equal(count(html, /class="dl dl-split/g), 0)
    assert.equal(count(html, /class="dl dl-inline/g), 7)
    assert.equal(count(html, /class="dl dl-hunk"/g), 2)
    assert.equal(count(html, /class="gutter gutter-old"/g), 7)
    assert.equal(count(html, /class="gutter gutter-new"/g), 7)
  })

  test('marks added, removed and changed characters', () => {
    assert.equal(count(html, /class="dl dl-inline del"/g), 2)
    assert.equal(count(html, /class="dl dl-inline add"/g), 2)
    assert.equal(count(html, /class="intra"/g), 4)
  })

  test('marks the first row of each change block', () => {
    assert.equal(count(html, /data-block="/g), 2)
  })
})

describe('special diffs', () => {
  test('a binary file shows its own notice and no rows', () => {
    const html = renderDiffPane(view({ state: { state: 'ready', diff: ready({ patch: '', binary: true }) } }))
    assert.equal(html.includes('data-empty="binary"'), true)
    assert.equal(html.includes('data-empty="no-change"'), false)
    assert.equal(count(html, /class="dl dl-split/g), 0)
  })

  test('an empty patch with no binary shows no content change', () => {
    const html = renderDiffPane(view({ state: { state: 'ready', diff: ready({ patch: '' }) } }))
    assert.equal(html.includes('data-empty="no-change"'), true)
    assert.equal(html.includes('data-empty="binary"'), false)
  })

  test('collapsed shows one notice and still draws the hunk patch', () => {
    const html = renderDiffPane(view({ state: { state: 'ready', diff: ready({ collapsed: true }) } }))
    assert.equal(html.includes('data-notice="collapsed"'), true)
    assert.equal(html.includes('data-notice="truncated"'), false)
    assert.equal(count(html, /class="dl dl-split/g), 10)
  })

  test('truncated shows one notice', () => {
    const html = renderDiffPane(view({ state: { state: 'ready', diff: ready({ truncated: true }) } }))
    assert.equal(html.includes('data-notice="truncated"'), true)
    assert.equal(html.includes('data-notice="collapsed"'), false)
  })

  test('collapsed and truncated each show their notice when both are set', () => {
    const html = renderDiffPane(view({ state: { state: 'ready', diff: ready({ collapsed: true, truncated: true }) } }))
    assert.equal(html.includes('data-notice="collapsed"'), true)
    assert.equal(html.includes('data-notice="truncated"'), true)
  })
})

describe('pane states', () => {
  test('loading keeps the header and the close button and disables the controls that need a diff', () => {
    const html = renderDiffPane(view({ state: { state: 'loading' }, block: -1, blockCount: 0 }))
    assert.equal(html.includes('data-state="loading"'), true)
    assert.equal(tagOf(html, 'data-diff="close"').includes('disabled'), false)
    assert.equal(tagOf(html, 'data-diff="prev"').includes('disabled'), true)
    assert.equal(tagOf(html, 'data-diff="next"').includes('disabled'), true)
    assert.equal(tagOf(html, 'data-open-file').includes('disabled'), true)
  })

  test('an error keeps the header and shows the error body', () => {
    const html = renderDiffPane(view({ state: { state: 'error', message: '<boom> &' } }))
    assert.equal(tagOf(html, 'data-diff="close"').length > 0, true)
    assert.equal(html.includes('data-state="error"'), true)
    assert.equal(html.includes('detail.diffError'), true)
    assert.equal(html.includes('<boom>'), false)
  })
})

describe('the toolbar', () => {
  test('the open button follows openable', () => {
    assert.equal(tagOf(renderDiffPane(view()), 'data-open-file').includes('disabled'), false)
    const closed = renderDiffPane(view({ state: { state: 'ready', diff: ready({ openable: false }) } }))
    assert.equal(tagOf(closed, 'data-open-file').includes('disabled'), true)
  })

  test('previous and next are disabled at the ends', () => {
    const first = renderDiffPane(view({ block: 0, blockCount: 3 }))
    assert.equal(tagOf(first, 'data-diff="prev"').includes('disabled'), true)
    assert.equal(tagOf(first, 'data-diff="next"').includes('disabled'), false)
    const last = renderDiffPane(view({ block: 2, blockCount: 3 }))
    assert.equal(tagOf(last, 'data-diff="prev"').includes('disabled'), false)
    assert.equal(tagOf(last, 'data-diff="next"').includes('disabled'), true)
    const none = renderDiffPane(view({ block: -1, blockCount: 0 }))
    assert.equal(tagOf(none, 'data-diff="prev"').includes('disabled'), true)
    assert.equal(tagOf(none, 'data-diff="next"').includes('disabled'), true)
  })

  test('mode and scope buttons carry their state, their group label and a tooltip', () => {
    const html = renderDiffPane(view({ mode: 'inline', scope: 'changes' }))
    assert.equal(tagOf(html, 'data-mode="split"').includes('aria-pressed="false"'), true)
    assert.equal(tagOf(html, 'data-mode="inline"').includes('aria-pressed="true"'), true)
    assert.equal(tagOf(html, 'data-scope="file"').includes('aria-pressed="false"'), true)
    assert.equal(tagOf(html, 'data-scope="changes"').includes('aria-pressed="true"'), true)
    assert.equal(html.includes('role="group"'), true)
    for (const marker of ['data-mode="split"', 'data-mode="inline"', 'data-scope="file"', 'data-scope="changes"', 'data-diff="close"']) {
      assert.equal(tagOf(html, marker).includes('title="'), true, marker)
      assert.equal(tagOf(html, marker).includes('aria-label="'), true, marker)
    }
  })

  test('the file path is the header, with the old path of a rename', () => {
    const html = renderDiffPane(view({ path: 'new.txt', oldPath: 'old.txt' }))
    assert.equal(html.includes('<span class="diff-title"'), true)
    assert.equal(html.includes('old.txt'), true)
    assert.equal(html.includes('new.txt'), true)
  })

  test('offers a search box and a match count', () => {
    const html = renderDiffPane(view())
    const input = html.match(/<input[^>]*data-search-input[^>]*>/)?.[0] ?? ''
    assert.equal(input.includes('type="search"'), true)
    assert.equal(input.includes('placeholder="'), true)
    assert.equal(input.includes('aria-label="'), true)
    assert.equal(html.includes('data-search-count'), true)
  })
})

describe('escaping', () => {
  test('a path and a patch line containing markup are escaped', () => {
    const html = renderDiffPane(
      view({
        path: '<img src=x onerror="a()">',
        state: { state: 'ready', diff: ready({ patch: changedCharactersPatch }) }
      })
    )
    assert.equal(html.includes('<img src=x'), false)
    assert.equal(html.includes('&lt;img src=x onerror=&quot;a()&quot;&gt;'), true)
    assert.equal(html.includes('<b>'), false)
    assert.equal(html.includes('<i>'), false)
    assert.equal(html.includes('a&lt;'), true)
    assert.equal(count(html, /class="intra"/g), 2)
    assert.equal(html.includes('<span class="intra">b&gt;c</span>'), true)
    assert.equal(html.includes('<span class="intra">i&gt;d</span>'), true)
  })
})

describe('open failures', () => {
  const reasons: OpenFailure[] = ['missing', 'not-file', 'not-managed', 'outside', 'unavailable']

  test('each reason gets its own notice key', () => {
    const texts = new Set<string>()
    for (const reason of reasons) {
      const html = renderDiffPane(view({ openFailure: reason }))
      assert.equal(html.includes(`data-open-error="${reason}"`), true, reason)
      const text = openFailureText(reason)
      assert.equal(text.trim() !== '', true, reason)
      texts.add(text)
    }
    assert.equal(texts.size, reasons.length)
  })

  test('a failed open keeps the diff body', () => {
    const html = renderDiffPane(view({ openFailure: 'missing' }))
    assert.equal(count(html, /class="dl dl-split/g), 10)
  })
})

describe('diffBlockCount', () => {
  test('counts the change blocks of each layout', () => {
    assert.equal(diffBlockCount(ready(), 'split'), 2)
    assert.equal(diffBlockCount(ready(), 'inline'), 2)
    assert.equal(diffBlockCount(ready({ patch: '' }), 'split'), 0)
  })
})
