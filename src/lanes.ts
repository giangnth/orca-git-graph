// Lane assignment for the commit graph. Pure: no node: imports, so the editor can import it.
//
// Input is commits in `git log --date-order` order: a child always comes before its parents.
// Each commit gets a lane (a column) and the edges to draw on its row. A row is drawn in two
// halves. Lines come in from the top edge, meet the node at mid-height, and leave through the
// bottom edge. Lanes are compacted after every row (a closed lane leaves no hole), so a lane that
// passes through a row can sit in a different column at the bottom than at the top.
//
// Based on the layout worked out in the plugin prototype, with the state made explicit so that
// pages can be laid out one after the other.

export type LaneCommit = { sha: string; parents: string[] }

/** A line waiting for the commit `sha`, opened by the commit `child`. */
export type OpenLane = { sha: string; child: string; color: number }

/** What one page hands to the next. `lanes` has no holes. */
export type LaneCarry = { lanes: OpenLane[]; nextColor: number }

export type LaneRow = {
  sha: string
  /** The node's column, in the same column space as the top edge. */
  lane: number
  color: number
  /** Lines that end at this node: from a top-edge column, drawn to the node. */
  incoming: { lane: number; color: number; child: string }[]
  /** Lines that pass the row: from a top-edge column to a bottom-edge column. */
  through: { from: number; to: number; color: number; child: string; parent: string }[]
  /** Lines from the node to the bottom edge, one per parent. `to: null` is a stub (see `complete`). */
  outgoing: { to: number | null; color: number; parent: string }[]
  /** Columns this row needs. */
  width: number
}

export type LaneOptions = {
  /**
   * True when no page follows this call. A parent that is not in this call's commits and not
   * already waited for by an open lane then becomes a stub (`to: null`) and opens no lane, instead
   * of a line that runs to the bottom of the graph. When false, such a parent opens a lane and
   * waits for the next page.
   */
  complete?: boolean
}

const START: LaneCarry = { lanes: [], nextColor: 0 }

export function assignLanes(
  commits: readonly LaneCommit[],
  carry: LaneCarry = START,
  options: LaneOptions = {}
): { rows: LaneRow[]; carry: LaneCarry } {
  const indexInPage = new Map(commits.map((c, i) => [c.sha, i]))
  let lanes: (OpenLane | null)[] = [...carry.lanes]
  let nextColor = carry.nextColor
  const rows: LaneRow[] = []

  const freeLane = (): number => {
    const hole = lanes.indexOf(null)
    if (hole !== -1) return hole
    lanes.push(null)
    return lanes.length - 1
  }

  commits.forEach((commit, rowIndex) => {
    const before = lanes as OpenLane[] // compacted after every row, so no holes here
    const waiting = before.findIndex((lane) => lane.sha === commit.sha)
    let col = waiting
    let color: number
    if (waiting === -1) {
      color = nextColor++
      col = before.length
    } else {
      color = before[waiting].color
    }

    const incoming = before.flatMap((lane, j) => (lane.sha === commit.sha ? [{ lane: j, color: lane.color, child: lane.child }] : []))
    lanes = before.map((lane) => (lane.sha === commit.sha ? null : lane))
    if (waiting === -1) lanes.push(null)

    // Where each parent's line goes, as a column before compaction (null: a stub).
    const parentColumns = commit.parents.map((parent, n): { column: number | null; color: number } => {
      const existing = lanes.findIndex((lane) => lane?.sha === parent)
      if (existing !== -1) return { column: existing, color: lanes[existing]!.color }

      const later = (indexInPage.get(parent) ?? -1) > rowIndex
      if (options.complete && !later) return { column: null, color }

      const column = n === 0 && lanes[col] === null ? col : freeLane()
      const laneColor = n === 0 ? color : nextColor++
      lanes[column] = { sha: parent, child: commit.sha, color: laneColor }
      return { column, color: laneColor }
    })

    let next = 0
    const bottom = lanes.map((lane) => (lane ? next++ : -1))
    rows.push({
      sha: commit.sha,
      lane: col,
      color,
      incoming,
      through: before.flatMap((lane, j) =>
        lane.sha === commit.sha ? [] : [{ from: j, to: bottom[j], color: lane.color, child: lane.child, parent: lane.sha }]
      ),
      outgoing: parentColumns.map(({ column, color: edgeColor }, n) => ({
        to: column === null ? null : bottom[column],
        color: edgeColor,
        parent: commit.parents[n]
      })),
      width: Math.max(before.length, col + 1, next)
    })
    lanes = lanes.filter((lane) => lane !== null)
  })

  return { rows, carry: { lanes: lanes as OpenLane[], nextColor } }
}
