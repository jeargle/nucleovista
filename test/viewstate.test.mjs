import test from 'node:test'
import assert from 'node:assert/strict'
import { ViewState } from '../js/viewstate.js'

function make() {
  const s = new ViewState({ minBpPerPx: 1 / 20 })
  s.setWidth(1000)
  s.setSequence('chrI', 60000)
  return s
}

test('starts showing the whole sequence', () => {
  const s = make()
  assert.equal(s.start, 0)
  assert.equal(s.end, 60000)
})

test('zoom keeps the anchor fixed and respects limits', () => {
  const s = make()
  s.zoomAt(10, 250)
  const anchorBp = 250 * 60
  assert.ok(Math.abs(s.start + 250 * s.bpPerPx - anchorBp) < 1e-6)
  s.zoomAt(1e9, 0)
  assert.equal(s.bpPerPx, 1 / 20)
  s.zoomAt(1e-9, 0)
  assert.equal(s.end, 60000)
})

test('pan clamps at the ends and reports the distance moved', () => {
  const s = make()
  s.setRange(1000, 2000)
  assert.equal(s.panBy(-100), -100)
  assert.ok(Math.abs(s.start - 1100) < 1e-9)
  const moved = s.panBy(1e6)
  assert.equal(s.start, 0)
  assert.ok(moved < 1e6)
})

test('subscribers hear each change once', () => {
  const s = make()
  const seen = []
  s.subscribe((r) => seen.push(r.start))
  s.panBy(-10)
  s.panBy(0)
  assert.equal(seen.length, 1, 'whole sequence visible: panning is a no-op')
  s.zoomAt(4, 0)
  s.panBy(-10)
  assert.equal(seen.length, 3)
})
