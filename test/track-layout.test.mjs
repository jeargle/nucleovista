import test from 'node:test'
import assert from 'node:assert/strict'
import { layoutTracks, moveTrack, dropIndex, RULER_H, SEQ_H, TRACK_GAP, ROW_H } from '../js/track-layout.js'

const TRACKS = [
  { id: 'seq', kind: 'sequence' },
  { id: 'genes', kind: 'features', rows: 3 },
  { id: 'peaks', kind: 'features' },
]
const GENES_H = 3 * ROW_H + 4
const PEAKS_H = ROW_H + 4

test('all tracks stack under the ruler in order', () => {
  const { shown, height } = layoutTracks(TRACKS, ['seq', 'genes', 'peaks'])
  assert.deepEqual(shown, [
    { id: 'seq', y: RULER_H, height: SEQ_H },
    { id: 'genes', y: RULER_H + SEQ_H + TRACK_GAP, height: GENES_H },
    { id: 'peaks', y: RULER_H + SEQ_H + GENES_H + 2 * TRACK_GAP, height: PEAKS_H },
  ])
  assert.equal(height, RULER_H + SEQ_H + GENES_H + PEAKS_H + 3 * TRACK_GAP)
})

test('a hidden track leaves no gap: the ones below move up', () => {
  const { shown, height } = layoutTracks(TRACKS, ['seq', 'genes', 'peaks'], new Set(['genes']))
  assert.deepEqual(shown, [
    { id: 'seq', y: RULER_H, height: SEQ_H },
    { id: 'peaks', y: RULER_H + SEQ_H + TRACK_GAP, height: PEAKS_H },
  ])
  assert.equal(height, RULER_H + SEQ_H + PEAKS_H + 2 * TRACK_GAP)
})

test('hiding every track leaves just the ruler', () => {
  assert.deepEqual(layoutTracks(TRACKS, ['seq', 'genes', 'peaks'], ['seq', 'genes', 'peaks']), {
    shown: [],
    height: RULER_H,
  })
})

test('order is followed, so reordering reuses the same layout', () => {
  const { shown } = layoutTracks(TRACKS, ['peaks', 'seq', 'genes'])
  assert.deepEqual(
    shown.map((s) => [s.id, s.y]),
    [
      ['peaks', RULER_H],
      ['seq', RULER_H + PEAKS_H + TRACK_GAP],
      ['genes', RULER_H + PEAKS_H + SEQ_H + 2 * TRACK_GAP],
    ],
  )
})

test('unknown and duplicate ids are ignored; missing tracks go last', () => {
  const { shown } = layoutTracks(TRACKS, ['genes', 'nope', 'genes'])
  assert.deepEqual(
    shown.map((s) => s.id),
    ['genes', 'seq', 'peaks'],
  )
})

const ORDER = ['a', 'b', 'c', 'd']

test('moveTrack moves a track to a new place among the shown tracks', () => {
  assert.deepEqual(moveTrack(ORDER, 'c', 0), ['c', 'a', 'b', 'd'])
  assert.deepEqual(moveTrack(ORDER, 'a', 2), ['b', 'c', 'a', 'd'])
  assert.deepEqual(moveTrack(ORDER, 'a', 3), ['b', 'c', 'd', 'a'])
  assert.deepEqual(moveTrack(ORDER, 'b', 1), ORDER)
  assert.deepEqual(ORDER, ['a', 'b', 'c', 'd'], 'input is not changed')
})

test('moveTrack clamps the index', () => {
  assert.deepEqual(moveTrack(ORDER, 'b', -5), ['b', 'a', 'c', 'd'])
  assert.deepEqual(moveTrack(ORDER, 'b', 99), ['a', 'c', 'd', 'b'])
})

test('moveTrack counts only shown tracks; hidden ones keep their place', () => {
  // Shown: a, c, d (b hidden). Moving d to the top puts it before a.
  assert.deepEqual(moveTrack(ORDER, 'd', 0, ['b']), ['d', 'a', 'b', 'c'])
  // Moving a below c (shown index 1 of [c, d]) lands it before d, and b stays
  // right after where a was relative to c.
  assert.deepEqual(moveTrack(ORDER, 'a', 1, ['b']), ['b', 'c', 'a', 'd'])
  // Past the last shown track: right after it, ahead of a trailing hidden one.
  assert.deepEqual(moveTrack(ORDER, 'a', 9, ['d']), ['b', 'c', 'a', 'd'])
})

test('a hidden track shown again after a move returns between its old neighbours', () => {
  const order = moveTrack(ORDER, 'd', 0, new Set(['b']))
  const { shown } = layoutTracks(
    ORDER.map((id) => ({ id, kind: 'features' })),
    order,
  )
  assert.deepEqual(
    shown.map((s) => s.id),
    ['d', 'a', 'b', 'c'],
  )
})

test('moveTrack rejects unknown ids', () => {
  assert.throws(() => moveTrack(ORDER, 'z', 0), /unknown track z/)
})

test('dropIndex follows the leading edge of the dragged track', () => {
  const { shown } = layoutTracks(TRACKS, ['seq', 'genes', 'peaks'])
  const at = (id) => shown.find((s) => s.id === id)
  const mid = (id) => at(id).y + at(id).height / 2
  // Not moved: stays where it was.
  assert.equal(dropIndex(shown, 'seq', at('seq').y), 0)
  assert.equal(dropIndex(shown, 'genes', at('genes').y), 1)
  assert.equal(dropIndex(shown, 'peaks', at('peaks').y), 2)
  // Moving down: the bottom edge has to pass the middle of the track below.
  assert.equal(dropIndex(shown, 'seq', mid('genes') - SEQ_H - 1), 0)
  assert.equal(dropIndex(shown, 'seq', mid('genes') - SEQ_H + 1), 1)
  assert.equal(dropIndex(shown, 'seq', mid('peaks') - SEQ_H + 1), 2)
  // Moving up: the top edge has to pass the middle of the track above.
  assert.equal(dropIndex(shown, 'peaks', mid('genes') + 1), 2)
  assert.equal(dropIndex(shown, 'peaks', mid('genes') - 1), 1)
  assert.equal(dropIndex(shown, 'peaks', RULER_H), 0)
})

test('dropIndex reaches the bottom place from inside the view', () => {
  // A tall track dragged under a short one, its bottom at the last track's.
  const { shown, height } = layoutTracks(TRACKS, ['genes', 'peaks'], ['seq'])
  const bottom = height - TRACK_GAP
  assert.equal(dropIndex(shown, 'genes', bottom - GENES_H), 1)
  assert.equal(dropIndex(shown, 'peaks', RULER_H), 0)
})
