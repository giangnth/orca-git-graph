/**
 * Hand-built patches in the exact shapes `git diff-tree -p` writes: file headers, `new file mode`
 * and `deleted file mode`, rename metadata, hunk headers with the count kept or omitted, and
 * `\ No newline at end of file` markers. No repository is needed.
 */
import { assert, describe, test } from 'orca/testing'
import { changeBlockStarts, inlineRows, intraRanges, parsePatch, splitRows } from './patch.ts'

const diffOf = (...lines: string[]): string => lines.join('\n') + '\n'

const wholePatch = diffOf(
  'diff --git a/notes.txt b/notes.txt',
  'index 1111111..2222222 100644',
  '--- a/notes.txt',
  '+++ b/notes.txt',
  '@@ -1,3 +1,3 @@ notes',
  ' alpha',
  '-let x = 1',
  '+let x = 2',
  ' omega'
)

const manyPatch = diffOf(
  'diff --git a/app.ts b/app.ts',
  'index 1111111..2222222 100644',
  '--- a/app.ts',
  '+++ b/app.ts',
  '@@ -1,2 +1,2 @@',
  ' one',
  '-two',
  '+TWO',
  '@@ -10,2 +10,2 @@',
  ' ten',
  '-eleven',
  '+ELEVEN'
)

const createdPatch = diffOf(
  'diff --git a/created.txt b/created.txt',
  'new file mode 100644',
  'index 0000000..2222222',
  '--- /dev/null',
  '+++ b/created.txt',
  '@@ -0,0 +1,2 @@',
  '+first',
  '+second'
)

const deletedPatch = diffOf(
  'diff --git a/gone.txt b/gone.txt',
  'deleted file mode 100644',
  'index 2222222..0000000',
  '--- a/gone.txt',
  '+++ /dev/null',
  '@@ -1,2 +0,0 @@',
  '-first',
  '-second',
  '\\ No newline at end of file'
)

const renamedPatch = diffOf(
  'diff --git a/old.txt b/new.txt',
  'similarity index 100%',
  'rename from old.txt',
  'rename to new.txt'
)

const noNewlinePatch = diffOf(
  'diff --git a/eof.txt b/eof.txt',
  'index 1111111..2222222 100644',
  '--- a/eof.txt',
  '+++ b/eof.txt',
  '@@ -1,2 +1,2 @@',
  ' keep',
  '-last',
  '\\ No newline at end of file',
  '+last!',
  '\\ No newline at end of file'
)

const cutPatch = [
  'diff --git a/big.txt b/big.txt',
  'index 1111111..2222222 100644',
  '--- a/big.txt',
  '+++ b/big.txt',
  '@@ -1,5 +1,5 @@',
  ' one',
  '-two',
  '+TWO',
  ' three',
  '-fo'
].join('\n')

const twoPairsPatch = diffOf('--- a/p.txt', '+++ b/p.txt', '@@ -1,2 +1,2 @@', '-one', '-two', '+ONE', '+TWO')
const insertPatch = diffOf('--- a/i.txt', '+++ b/i.txt', '@@ -1,2 +1,4 @@', ' ctx', '+added one', '+added two', ' tail')
const deletePatch = diffOf('--- a/d.txt', '+++ b/d.txt', '@@ -1,4 +1,2 @@', ' ctx', '-gone one', '-gone two', ' tail')

const blocksPatch = diffOf(
  'diff --git a/b.ts b/b.ts',
  'index 1111111..2222222 100644',
  '--- a/b.ts',
  '+++ b/b.ts',
  '@@ -1,5 +1,5 @@',
  ' ctx1',
  '-del1',
  '+add1',
  ' ctx2',
  '-del2',
  '+add2',
  ' ctx3',
  '@@ -20,3 +20,3 @@',
  ' ctx20',
  '-del20',
  '+add20',
  ' ctx21'
)

describe('parsePatch', () => {
  test('one whole-file hunk: the file header is ignored and every line carries its numbers', () => {
    assert.deepEqual(parsePatch(wholePatch), [
      {
        header: '@@ -1,3 +1,3 @@ notes',
        oldStart: 1,
        newStart: 1,
        lines: [
          { kind: 'ctx', text: 'alpha', oldLine: 1, newLine: 1 },
          { kind: 'del', text: 'let x = 1', oldLine: 2, newLine: null },
          { kind: 'add', text: 'let x = 2', oldLine: null, newLine: 2 },
          { kind: 'ctx', text: 'omega', oldLine: 3, newLine: 3 }
        ]
      }
    ])
  })

  test('multiple hunks: each header restarts both counters at its own starts', () => {
    const hunks = parsePatch(manyPatch)
    assert.equal(hunks.length, 2)
    assert.deepEqual(
      hunks.map((hunk) => [hunk.oldStart, hunk.newStart]),
      [
        [1, 1],
        [10, 10]
      ]
    )
    assert.deepEqual(hunks[1].lines, [
      { kind: 'ctx', text: 'ten', oldLine: 10, newLine: 10 },
      { kind: 'del', text: 'eleven', oldLine: 11, newLine: null },
      { kind: 'add', text: 'ELEVEN', oldLine: null, newLine: 11 }
    ])
  })

  test('a count of 1 is omitted by git: `@@ -5 +7 @@` still starts at 5 and 7', () => {
    assert.deepEqual(parsePatch(diffOf('--- a/x', '+++ b/x', '@@ -5 +7 @@', '-before', '+after')), [
      {
        header: '@@ -5 +7 @@',
        oldStart: 5,
        newStart: 7,
        lines: [
          { kind: 'del', text: 'before', oldLine: 5, newLine: null },
          { kind: 'add', text: 'after', oldLine: null, newLine: 7 }
        ]
      }
    ])
  })

  test('a new file has no old side: `-0,0` and added lines numbered from 1', () => {
    assert.deepEqual(parsePatch(createdPatch), [
      {
        header: '@@ -0,0 +1,2 @@',
        oldStart: 0,
        newStart: 1,
        lines: [
          { kind: 'add', text: 'first', oldLine: null, newLine: 1 },
          { kind: 'add', text: 'second', oldLine: null, newLine: 2 }
        ]
      }
    ])
  })

  test('a deleted file has no new side: `+0,0`, deleted lines, and a no-newline marker', () => {
    assert.deepEqual(parsePatch(deletedPatch), [
      {
        header: '@@ -1,2 +0,0 @@',
        oldStart: 1,
        newStart: 0,
        lines: [
          { kind: 'del', text: 'first', oldLine: 1, newLine: null },
          { kind: 'del', text: 'second', oldLine: 2, newLine: null }
        ]
      }
    ])
  })

  test('a pure rename and a binary patch have no hunk at all', () => {
    assert.deepEqual(parsePatch(renamedPatch), [])
    assert.deepEqual(
      parsePatch(diffOf('diff --git a/a.bin b/a.bin', 'index 1111111..2222222 100644', 'Binary files a/a.bin and b/a.bin differ')),
      []
    )
  })

  test('`\\ No newline at end of file` is dropped and advances neither counter', () => {
    const lines = parsePatch(noNewlinePatch)[0].lines
    assert.equal(lines.length, 3)
    assert.deepEqual(lines, [
      { kind: 'ctx', text: 'keep', oldLine: 1, newLine: 1 },
      { kind: 'del', text: 'last', oldLine: 2, newLine: null },
      { kind: 'add', text: 'last!', oldLine: null, newLine: 2 }
    ])
  })

  test('a patch cut mid-hunk keeps every complete line and the partial line', () => {
    const lines = parsePatch(cutPatch)[0].lines
    assert.deepEqual(lines, [
      { kind: 'ctx', text: 'one', oldLine: 1, newLine: 1 },
      { kind: 'del', text: 'two', oldLine: 2, newLine: null },
      { kind: 'add', text: 'TWO', oldLine: null, newLine: 2 },
      { kind: 'ctx', text: 'three', oldLine: 3, newLine: 3 },
      { kind: 'del', text: 'fo', oldLine: 4, newLine: null }
    ])
  })

  test('an empty patch and a newline-only patch yield no hunks', () => {
    assert.deepEqual(parsePatch(''), [])
    assert.deepEqual(parsePatch('\n'), [])
  })
})

describe('intraRanges', () => {
  test('the common prefix end and the common suffix start are marked on both sides', () => {
    assert.deepEqual(intraRanges('const value = oldValue', 'const value = newValue'), {
      left: { start: 14, end: 17 },
      right: { start: 14, end: 17 }
    })
    assert.deepEqual(intraRanges('oldValue', 'newValue'), {
      left: { start: 0, end: 3 },
      right: { start: 0, end: 3 }
    })
  })

  test('equal strings differ nowhere, so there is no range', () => {
    assert.equal(intraRanges('same', 'same'), null)
    assert.equal(intraRanges('', ''), null)
  })

  test('an insertion marks an empty left range and the inserted right range', () => {
    assert.deepEqual(intraRanges('abc', 'abcd'), { left: { start: 3, end: 3 }, right: { start: 3, end: 4 } })
    assert.deepEqual(intraRanges('', 'new'), { left: { start: 0, end: 0 }, right: { start: 0, end: 3 } })
  })

  test('a deletion marks the removed left range and an empty right range', () => {
    assert.deepEqual(intraRanges('abcd', 'abc'), { left: { start: 3, end: 4 }, right: { start: 3, end: 3 } })
    assert.deepEqual(intraRanges('gone', ''), { left: { start: 0, end: 4 }, right: { start: 0, end: 0 } })
  })

  test('1000 characters is still compared; 1001 is skipped', () => {
    const shared = 'a'.repeat(999)
    assert.deepEqual(intraRanges(`${shared}x`, `${shared}y`), {
      left: { start: 999, end: 1000 },
      right: { start: 999, end: 1000 }
    })
    assert.equal(intraRanges('a'.repeat(1001) + 'x', 'a'.repeat(1001) + 'y'), null)
    assert.equal(intraRanges('a'.repeat(1001), 'short'), null)
  })
})

describe('splitRows', () => {
  test('context is one row with both sides; a paired delete/add is one changed row with intra ranges', () => {
    assert.deepEqual(splitRows(parsePatch(wholePatch)), [
      { kind: 'hunk', text: '@@ -1,3 +1,3 @@ notes' },
      {
        kind: 'row',
        left: { line: 1, text: 'alpha', intra: null },
        right: { line: 1, text: 'alpha', intra: null },
        changed: false
      },
      {
        kind: 'row',
        left: { line: 2, text: 'let x = 1', intra: { start: 8, end: 9 } },
        right: { line: 2, text: 'let x = 2', intra: { start: 8, end: 9 } },
        changed: true
      },
      {
        kind: 'row',
        left: { line: 3, text: 'omega', intra: null },
        right: { line: 3, text: 'omega', intra: null },
        changed: false
      }
    ])
  })

  test('two pairs in one run are paired by position, delete 1 with add 1', () => {
    assert.deepEqual(splitRows(parsePatch(twoPairsPatch)), [
      { kind: 'hunk', text: '@@ -1,2 +1,2 @@' },
      {
        kind: 'row',
        left: { line: 1, text: 'one', intra: { start: 0, end: 3 } },
        right: { line: 1, text: 'ONE', intra: { start: 0, end: 3 } },
        changed: true
      },
      {
        kind: 'row',
        left: { line: 2, text: 'two', intra: { start: 0, end: 3 } },
        right: { line: 2, text: 'TWO', intra: { start: 0, end: 3 } },
        changed: true
      }
    ])
  })

  test('a pure insertion keeps a null left side, a pure deletion a null right side', () => {
    assert.deepEqual(splitRows(parsePatch(insertPatch)), [
      { kind: 'hunk', text: '@@ -1,2 +1,4 @@' },
      {
        kind: 'row',
        left: { line: 1, text: 'ctx', intra: null },
        right: { line: 1, text: 'ctx', intra: null },
        changed: false
      },
      { kind: 'row', left: null, right: { line: 2, text: 'added one', intra: null }, changed: true },
      { kind: 'row', left: null, right: { line: 3, text: 'added two', intra: null }, changed: true },
      {
        kind: 'row',
        left: { line: 2, text: 'tail', intra: null },
        right: { line: 4, text: 'tail', intra: null },
        changed: false
      }
    ])
    assert.deepEqual(splitRows(parsePatch(deletePatch)), [
      { kind: 'hunk', text: '@@ -1,4 +1,2 @@' },
      {
        kind: 'row',
        left: { line: 1, text: 'ctx', intra: null },
        right: { line: 1, text: 'ctx', intra: null },
        changed: false
      },
      { kind: 'row', left: { line: 2, text: 'gone one', intra: null }, right: null, changed: true },
      { kind: 'row', left: { line: 3, text: 'gone two', intra: null }, right: null, changed: true },
      {
        kind: 'row',
        left: { line: 4, text: 'tail', intra: null },
        right: { line: 2, text: 'tail', intra: null },
        changed: false
      }
    ])
  })

  test('a paired line over 1000 characters carries no intra range', () => {
    const long = 'a'.repeat(1001)
    const rows = splitRows(parsePatch(diffOf('--- a/l.txt', '+++ b/l.txt', '@@ -1,1 +1,1 @@', `-${long}x`, `+${long}y`)))
    assert.deepEqual(rows[1], {
      kind: 'row',
      left: { line: 1, text: `${long}x`, intra: null },
      right: { line: 1, text: `${long}y`, intra: null },
      changed: true
    })
  })
})

describe('inlineRows', () => {
  test('one row per patch line, with the hunk header as its own row and paired intra on both sides', () => {
    assert.deepEqual(inlineRows(parsePatch(noNewlinePatch)), [
      { kind: 'hunk', text: '@@ -1,2 +1,2 @@' },
      { kind: 'line', line: 'ctx', oldLine: 1, newLine: 1, text: 'keep', intra: null },
      { kind: 'line', line: 'del', oldLine: 2, newLine: null, text: 'last', intra: { start: 4, end: 4 } },
      { kind: 'line', line: 'add', oldLine: null, newLine: 2, text: 'last!', intra: { start: 4, end: 5 } }
    ])
  })

  test('each hunk keeps its own counters and its own header row', () => {
    const rows = inlineRows(parsePatch(manyPatch))
    assert.deepEqual(rows[4], { kind: 'hunk', text: '@@ -10,2 +10,2 @@' })
    assert.deepEqual(rows[6], { kind: 'line', line: 'del', oldLine: 11, newLine: null, text: 'eleven', intra: { start: 0, end: 6 } })
    assert.deepEqual(rows[7], { kind: 'line', line: 'add', oldLine: null, newLine: 11, text: 'ELEVEN', intra: { start: 0, end: 6 } })
  })

  test('deletes are paired with adds by position, not with the line that follows', () => {
    assert.deepEqual(inlineRows(parsePatch(twoPairsPatch)), [
      { kind: 'hunk', text: '@@ -1,2 +1,2 @@' },
      { kind: 'line', line: 'del', oldLine: 1, newLine: null, text: 'one', intra: { start: 0, end: 3 } },
      { kind: 'line', line: 'del', oldLine: 2, newLine: null, text: 'two', intra: { start: 0, end: 3 } },
      { kind: 'line', line: 'add', oldLine: null, newLine: 1, text: 'ONE', intra: { start: 0, end: 3 } },
      { kind: 'line', line: 'add', oldLine: null, newLine: 2, text: 'TWO', intra: { start: 0, end: 3 } }
    ])
  })
})

describe('changeBlockStarts', () => {
  test('split rows: one index per run of changed rows, never a hunk or context row', () => {
    assert.deepEqual(changeBlockStarts(splitRows(parsePatch(blocksPatch))), [2, 4, 8])
  })

  test('inline rows: one index per run of deletes and adds, across context and hunk boundaries', () => {
    assert.deepEqual(changeBlockStarts(inlineRows(parsePatch(blocksPatch))), [2, 5, 10])
  })

  test('consecutive rows of one run start a block only once', () => {
    assert.deepEqual(changeBlockStarts(splitRows(parsePatch(twoPairsPatch))), [1])
    assert.deepEqual(changeBlockStarts(inlineRows(parsePatch(twoPairsPatch))), [1])
  })

  test('a patch with no change block and an empty row list have no starts', () => {
    assert.deepEqual(changeBlockStarts(inlineRows(parsePatch(renamedPatch))), [])
    assert.deepEqual(changeBlockStarts([]), [])
  })
})
