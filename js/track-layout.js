/**
 * Track layout for the detail view: which tracks are shown, in what order,
 * and where each one sits vertically.
 *
 * Kept free of the DOM so it can be tested and reused. Enabling and disabling
 * tracks (#13) changes `hidden`; reordering (#14) changes `order` (see
 * moveTrack). Either way the detail view calls layoutTracks again and moves
 * the track groups.
 */

export const RULER_H = 30
export const SEQ_H = 44
export const TRACK_GAP = 14
export const ROW_H = 22

/** Drawn height of one track, in px. */
export function trackHeight(track) {
  return track.kind === 'sequence' ? SEQ_H : (track.rows || 1) * ROW_H + 4
}

/**
 * Stack the shown tracks under the ruler.
 *
 * @param {Array<{id:string, kind:string, rows?:number}>} tracks  every track
 * @param {string[]} order   track ids, top to bottom; ids not in `tracks` are
 *                           ignored and tracks missing from it go at the end
 * @param {Set<string>|string[]} [hidden]  ids of disabled tracks
 * @returns {{ shown: Array<{id:string, y:number, height:number}>, height:number }}
 *          `height` is the total including the ruler (just the ruler if no
 *          track is shown)
 */
export function layoutTracks(tracks, order, hidden = new Set()) {
  const hide = hidden instanceof Set ? hidden : new Set(hidden)
  const byId = new Map(tracks.map((t) => [t.id, t]))
  const ids = [...new Set(order)].filter((id) => byId.has(id))
  for (const t of tracks) if (!ids.includes(t.id)) ids.push(t.id)

  const shown = []
  let y = RULER_H
  for (const id of ids) {
    if (hide.has(id)) continue
    const height = trackHeight(byId.get(id))
    shown.push({ id, y, height })
    y += height + TRACK_GAP
  }
  return { shown, height: y }
}

/**
 * Move track `id` so it becomes the `index`th shown track (0 = top).
 *
 * Only shown tracks are counted, because those are the ones the user sees and
 * drags between. Hidden tracks keep their place relative to the shown tracks
 * around them, so one that is shown again comes back where it was. An index
 * past the last shown track puts `id` right after it.
 *
 * @param {string[]} order   track ids, top to bottom (hidden ones included)
 * @param {string} id        the track to move; must be in `order`
 * @param {number} index     target position among the shown tracks
 * @param {Set<string>|string[]} [hidden]  ids of disabled tracks
 * @returns {string[]} the new order (a new array; `order` is not changed)
 */
export function moveTrack(order, id, index, hidden = new Set()) {
  const hide = hidden instanceof Set ? hidden : new Set(hidden)
  if (!order.includes(id)) throw new Error(`unknown track ${id}`)
  const rest = order.filter((x) => x !== id)
  const shown = rest.filter((x) => !hide.has(x))
  const i = Math.max(0, Math.min(shown.length, Math.round(index)))
  if (i < shown.length) rest.splice(rest.indexOf(shown[i]), 0, id)
  else if (shown.length) rest.splice(rest.indexOf(shown[shown.length - 1]) + 1, 0, id)
  else rest.unshift(id)
  return rest
}

/**
 * Where a track being dragged would land: its index among the other shown
 * tracks.
 *
 * A track below the dragged one is passed once the dragged track's bottom
 * edge goes past its middle; a track above, once the top edge does. So the
 * drop follows the edge leading the move, and a drag held inside the view
 * can always reach the top and the bottom place.
 *
 * @param {Array<{id:string, y:number, height:number}>} shown  the layout from
 *        before the drag started (layoutTracks().shown)
 * @param {string} id   the dragged track
 * @param {number} top  the dragged track's current top, in the same
 *        coordinates as `shown`
 * @returns {number} how many of the other tracks end up above it
 */
export function dropIndex(shown, id, top) {
  const self = shown.find((s) => s.id === id)
  if (!self) throw new Error(`track ${id} is not shown`)
  let n = 0
  for (const s of shown) {
    if (s === self) continue
    const mid = s.y + s.height / 2
    if (s.y < self.y ? top >= mid : top + self.height > mid) n++
  }
  return n
}
