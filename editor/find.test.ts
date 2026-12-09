import { assert, test } from 'orca/testing'
import { matchOffsets } from './find.ts'

test('substring matches are case-insensitive', () => {
  assert.deepEqual(matchOffsets('orca orca ORCA orcas', 'orca', false), [
    { start: 0, end: 4 },
    { start: 5, end: 9 },
    { start: 10, end: 14 },
    { start: 15, end: 19 }
  ])
})

test('whole-word matches skip a longer word', () => {
  assert.deepEqual(matchOffsets('orca orca ORCA orcas', 'orca', true), [
    { start: 0, end: 4 },
    { start: 5, end: 9 },
    { start: 10, end: 14 }
  ])
})

test('a hyphen ends a word and an underscore keeps it whole', () => {
  assert.deepEqual(matchOffsets('orca-graph', 'orca', true), [{ start: 0, end: 4 }])
  assert.deepEqual(matchOffsets('my_orca', 'orca', true), [])
  assert.deepEqual(matchOffsets('my_orca', 'my_orca', true), [{ start: 0, end: 7 }])
})

test('accented letters are word characters', () => {
  assert.deepEqual(matchOffsets('cà càng', 'cà', true), [{ start: 0, end: 2 }])
  assert.deepEqual(matchOffsets('cà càng', 'cà', false), [
    { start: 0, end: 2 },
    { start: 3, end: 5 }
  ])
})

test('a term with regex characters is literal', () => {
  assert.deepEqual(matchOffsets('a+b (c)', 'a+b (c)', true), [{ start: 0, end: 7 }])
})

test('an empty term finds nothing', () => {
  assert.deepEqual(matchOffsets('orca', '', false), [])
})
