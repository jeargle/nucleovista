import test from 'node:test'
import assert from 'node:assert/strict'
import { angleOf, arcMarker, polar, ringTicks, wedgePath } from '../js/circular-panel.js'
import { MIN_SPAN_PX } from '../js/chromosome-panel.js'

const TAU = 2 * Math.PI
const close = (a, b) => Math.abs(a - b) < 1e-9

test('position 0 is at the top and the ring runs clockwise', () => {
  assert.equal(angleOf(0, 16000), 0)
  assert.ok(close(angleOf(4000, 16000), Math.PI / 2))
  const [x0, y0] = polar(10, 0)
  assert.ok(close(x0, 0) && close(y0, -10)) // up
  const [x1, y1] = polar(10, Math.PI / 2)
  assert.ok(close(x1, 10) && close(y1, 0)) // right
})

test('whole sequence visible: the wedge is the full turn', () => {
  assert.deepEqual(arcMarker(0, 16000, 16000), { kind: 'span', a0: 0, a1: TAU })
  assert.match(wedgePath(80, 0, TAU), /^M0,-80A80,80 0 1 1 0,80A80,80 0 1 1 0,-80Z$/)
})

test('part of the sequence maps to a proportional wedge', () => {
  const m = arcMarker(4000, 8000, 16000)
  assert.equal(m.kind, 'span')
  assert.ok(close(m.a0, TAU / 4) && close(m.a1, TAU / 2))
  // A quarter turn from 3 o'clock to 6 o'clock, small-arc, clockwise.
  assert.equal(wedgePath(80, m.a0, m.a1), 'M0,0L80,0A80,80 0 0 1 0,80Z')
  // More than half a turn takes the large arc.
  assert.match(wedgePath(80, 0, 0.75 * TAU), /A80,80 0 1 1 /)
})

test('a range shorter than the minimum along the ring collapses to one mark at its centre', () => {
  const r = 78
  const m = arcMarker(8000, 8010, 16000, r)
  assert.equal(m.kind, 'point')
  assert.ok(close(m.a, angleOf(8005, 16000)))
  // Exactly at the threshold it is still a wedge.
  const bp = (MIN_SPAN_PX / (TAU * r)) * 16000
  assert.equal(arcMarker(0, bp + 1e-9, 16000, r).kind, 'span')
})

test('ring ticks start at 0 and leave out one that would crowd the origin', () => {
  const ticks = ringTicks(16000)
  assert.equal(ticks[0].pos, 0)
  assert.equal(ticks[0].anchor, 'middle')
  const step = ticks[1].pos - ticks[0].pos
  assert.equal(step, 2000)
  assert.equal(ticks.at(-1).pos, 14000)
  assert.equal(ticks[2].label, '4 kb')
  assert.equal(ticks[2].anchor, 'start') // right side
  assert.equal(ticks[6].anchor, 'end') // left side
  // 16,000 on a 16,569 bp ring would sit almost on top of 0.
  assert.ok(ringTicks(16569).every((t) => t.pos < 16569 - 1000))
  for (const t of ringTicks(16569)) assert.ok(t.angle >= 0 && t.angle < TAU)
})
