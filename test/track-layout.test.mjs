import test from 'node:test'
import assert from 'node:assert/strict'
import { layoutTracks, RULER_H, SEQ_H, TRACK_GAP, ROW_H } from '../js/track-layout.js'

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
