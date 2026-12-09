import { assert, describe, test } from 'orca/testing'
import { discardEffect, isConflictCode } from './protocol.ts'

describe('isConflictCode', () => {
  test('every merge conflict code is a conflict', () => {
    for (const code of ['UU', 'AA', 'DD', 'AU', 'UA', 'DU', 'UD']) assert.equal(isConflictCode(code), true, code)
  })

  test('ordinary status codes are not conflicts', () => {
    for (const code of [' M', 'M ', 'A ', 'R ', 'D ', '??', ' A']) assert.equal(isConflictCode(code), false, code)
  })
})

describe('discardEffect', () => {
  test('a tracked change returns to HEAD, staged or not', () => {
    for (const code of [' M', 'M ', 'MM', 'D ', ' D', 'MD']) assert.equal(discardEffect(code, null), 'restore', code)
  })

  test('a file new since HEAD is removed from the index and the disk', () => {
    assert.equal(discardEffect('A ', null), 'delete-new')
    assert.equal(discardEffect('C ', null), 'delete-new')
    assert.equal(discardEffect(' A', null), 'delete-new')
  })

  test('an untracked file is deleted from the disk only', () => {
    assert.equal(discardEffect('??', null), 'delete-untracked')
  })

  test('a rename restores the old path and deletes the new one', () => {
    assert.equal(discardEffect('R ', 'old.txt'), 'restore-rename')
  })

  test('a rename with no old path is restored in place', () => {
    assert.equal(discardEffect('R ', null), 'restore')
  })
})
