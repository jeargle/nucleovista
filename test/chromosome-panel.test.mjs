import test from 'node:test'
import assert from 'node:assert/strict'
import { rangeMarker, rulerTicks, MIN_SPAN_PX } from '../js/chromosome-panel.js'

test('whole sequence visible: span covers the full panel', () => {
  assert.deepEqual(rangeMarker(0, 60000, 60000, 1000), { kind: 'span', x0: 0, x1: 1000 })
})

test('part of the sequence maps proportionally', () => {
  assert.deepEqual(rangeMarker(15000, 30000, 60000, 1000), { kind: 'span', x0: 250, x1: 500 })
})

test('a range narrower than the minimum collapses to a single marker at its centre', () => {
  // 30 bp on a 60 kb / 1000 px panel is half a pixel.
  const m = rangeMarker(30000, 30030, 60000, 1000)
  assert.equal(m.kind, 'point')
  assert.ok(Math.abs(m.x - 500.25) < 1e-9)
  // Exactly at the threshold it is still a span.
  const bp = (MIN_SPAN_PX * 60000) / 1000
  assert.equal(rangeMarker(0, bp, 60000, 1000).kind, 'span')
})

test('ruler covers the whole sequence from 0 with nice steps', () => {
  const ticks = rulerTicks(60000, 1000)
  assert.equal(ticks[0].pos, 0)
  assert.equal(ticks[0].anchor, 'start')
  const step = ticks[1].pos - ticks[0].pos
  assert.equal(step, 10000)
  assert.equal(ticks.at(-1).pos, 60000)
  assert.equal(ticks.at(-1).anchor, 'end')
  assert.equal(ticks.at(-1).x, 1000)
  assert.equal(ticks[3].label, '30 kb')
})

test('ruler ticks stay inside the panel', () => {
  for (const t of rulerTicks(16569, 800)) assert.ok(t.x >= 0 && t.x <= 800)
})
