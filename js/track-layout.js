/**
 * Track layout for the detail view: which tracks are shown, in what order,
 * and where each one sits vertically.
 *
 * Kept free of the DOM so it can be tested and reused. Enabling and disabling
 * tracks (#13) changes `hidden`; reordering (#14) will change `order`. Either
 * way the detail view calls layoutTracks again and moves the track groups.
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
