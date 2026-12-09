// Each topology is drawn by hand, newest commit first (the order `git log --date-order` gives:
// a child always comes before its parents). The expected lane of every commit is worked out
// below the drawing, not read back from the function.
import { assert, describe, test } from 'orca/testing'
import { assignLanes } from './lanes.ts'

const commit = (sha: string, ...parents: string[]) => ({ sha, parents })
const laneOf = (rows: { sha: string; lane: number }[]) => rows.map((r) => `${r.sha}:${r.lane}`)

describe('assignLanes', () => {
  test('a straight line stays in lane 0 and the root has no outgoing edge', () => {
    // c3 -> c2 -> c1
    const { rows } = assignLanes([commit('c3', 'c2'), commit('c2', 'c1'), commit('c1')])
    assert.deepEqual(laneOf(rows), ['c3:0', 'c2:0', 'c1:0'])
    assert.deepEqual(rows[0].incoming, [])
    assert.deepEqual(rows[0].outgoing, [{ to: 0, color: 0, parent: 'c2' }])
    assert.deepEqual(rows[1].incoming, [{ lane: 0, color: 0, child: 'c3' }])
    assert.deepEqual(rows[2].outgoing, [])
    assert.deepEqual(rows.map((r) => r.width), [1, 1, 1])
  })

  test('a merge opens a second lane for its second parent and both lanes meet at the fork point', () => {
    //  M      parents A, B
    //  |\
    //  A |    parent R
    //  | B    parent R
    //  |/
    //  R
    // M is a tip: lane 0, colour 0. First parent A takes lane 0; second parent B opens lane 1 (colour 1).
    // A: lane 0, parent R takes lane 0. B: lane 1, lane 0 passes through; its parent R is already
    // expected in lane 0, so B's edge goes to lane 0. R: lane 0, fed by the one lane that A opened (B's edge joined it).
    const { rows } = assignLanes([commit('M', 'A', 'B'), commit('A', 'R'), commit('B', 'R'), commit('R')])
    assert.deepEqual(laneOf(rows), ['M:0', 'A:0', 'B:1', 'R:0'])
    assert.deepEqual(rows[0].outgoing, [
      { to: 0, color: 0, parent: 'A' },
      { to: 1, color: 1, parent: 'B' }
    ])
    assert.deepEqual(rows[1].through, [{ from: 1, to: 1, color: 1, child: 'M', parent: 'B' }])
    assert.deepEqual(rows[2].through, [{ from: 0, to: 0, color: 0, child: 'A', parent: 'R' }])
    assert.deepEqual(rows[2].outgoing, [{ to: 0, color: 0, parent: 'R' }])
    assert.deepEqual(rows[3].incoming, [{ lane: 0, color: 0, child: 'A' }]) // the lane A opened; B's edge joined it
    assert.deepEqual(rows.map((r) => r.width), [2, 2, 2, 1])
  })

  test('two tips that share a parent: the second tip sits in lane 1 and points back to lane 0', () => {
    // T1 -> R, T2 -> R, R. T1: lane 0. T2 is a tip with no lane waiting: lane 1, colour 1.
    const { rows } = assignLanes([commit('T1', 'R'), commit('T2', 'R'), commit('R')])
    assert.deepEqual(laneOf(rows), ['T1:0', 'T2:1', 'R:0'])
    assert.equal(rows[1].color, 1)
    assert.deepEqual(rows[1].outgoing, [{ to: 0, color: 0, parent: 'R' }])
  })

  test('lanes to the right of a finished lane shift left on the rows below it', () => {
    // Tips X, Y, Z open lanes 0, 1, 2 for parents A, B, C. B is a root: its lane closes, so on
    // B's row lane 2 (C) passes through to lane 1. A then sits in lane 0 and closes, so C passes
    // from lane 1 to lane 0, and finally C sits in lane 0.
    const { rows } = assignLanes([
      commit('X', 'A'),
      commit('Y', 'B'),
      commit('Z', 'C'),
      commit('B'),
      commit('A'),
      commit('C')
    ])
    assert.deepEqual(laneOf(rows), ['X:0', 'Y:1', 'Z:2', 'B:1', 'A:0', 'C:0'])
    assert.deepEqual(rows[3].through, [
      { from: 0, to: 0, color: 0, child: 'X', parent: 'A' },
      { from: 2, to: 1, color: 2, child: 'Z', parent: 'C' }
    ])
    assert.deepEqual(rows[4].through, [{ from: 1, to: 0, color: 2, child: 'Z', parent: 'C' }])
    assert.deepEqual(rows.map((r) => r.width), [1, 2, 3, 3, 2, 1])
  })

  test('with complete: true a parent that is not loaded becomes a stub and takes no lane', () => {
    // X's parent P is not in the list. Y is a tip and gets lane 0 again, because X left no lane open.
    const { rows, carry } = assignLanes([commit('X', 'P'), commit('Y', 'Q'), commit('Q')], undefined, { complete: true })
    assert.deepEqual(rows[0].outgoing, [{ to: null, color: 0, parent: 'P' }])
    assert.deepEqual(laneOf(rows), ['X:0', 'Y:0', 'Q:0'])
    assert.deepEqual(carry.lanes, [])
  })

  test('without complete a parent that is not loaded yet keeps its lane open for the next page', () => {
    const { rows, carry } = assignLanes([commit('X', 'P')])
    assert.deepEqual(rows[0].outgoing, [{ to: 0, color: 0, parent: 'P' }])
    assert.deepEqual(carry.lanes, [{ sha: 'P', child: 'X', color: 0 }])
  })

  test('two pages with carried state give the same rows as one call', () => {
    const all = [
      commit('M', 'A', 'B'),
      commit('A', 'R'),
      commit('B', 'R'),
      commit('R', 'S'),
      commit('S')
    ]
    const whole = assignLanes(all, undefined, { complete: true })
    const first = assignLanes(all.slice(0, 2))
    const second = assignLanes(all.slice(2), first.carry, { complete: true })
    assert.deepEqual([...first.rows, ...second.rows], whole.rows)
    assert.deepEqual(second.carry, whole.carry)
  })

  test('a lane carried from an earlier page still joins a parent on the final page', () => {
    // Page 1 ends with the merge M open on lanes for A and B. Page 2 holds A, B and R and is complete.
    const first = assignLanes([commit('M', 'A', 'B')])
    const second = assignLanes([commit('A', 'R'), commit('B', 'R'), commit('R')], first.carry, { complete: true })
    assert.deepEqual(laneOf(second.rows), ['A:0', 'B:1', 'R:0'])
  })

  test('does not change the carry it was given', () => {
    const first = assignLanes([commit('X', 'P')])
    const snapshot = JSON.stringify(first.carry)
    assignLanes([commit('P')], first.carry)
    assert.equal(JSON.stringify(first.carry), snapshot)
  })
})
