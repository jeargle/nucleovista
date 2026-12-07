import test from 'node:test'
import assert from 'node:assert/strict'
import { Momentum, VelocityTracker, coastDistance, velocityForDistance } from '../js/motion.js'

for (const opts of [{ model: 'constant', friction: 1500 }, { model: 'exponential', friction: 3 }]) {
  test(`${opts.model} momentum stops where predicted`, () => {
    const m = new Momentum(opts)
    m.start(-2400)
    const predicted = m.remaining()
    let travelled = 0
    for (let i = 0; i < 10000 && m.active; i++) travelled += m.step(1 / 60)
    assert.ok(!m.active)
    assert.ok(Math.abs(travelled - predicted) < 2, `${travelled} vs ${predicted}`)
    assert.equal(predicted, coastDistance(-2400, opts))
  })

  test(`${opts.model} velocityForDistance inverts coastDistance`, () => {
    assert.ok(Math.abs(coastDistance(velocityForDistance(-300, opts), opts) + 300) < 1e-9)
  })
}

test('constant friction coast is v²/2a', () => {
  assert.equal(coastDistance(3000, { model: 'constant', friction: 1500 }), 3000)
})

test('VelocityTracker ignores a drag that stopped before release', () => {
  const t = new VelocityTracker(80)
  for (let i = 0; i <= 10; i++) t.add(i * 10, i * 20) // 2000 px/s
  assert.ok(Math.abs(t.velocity(100) - 2000) < 1)
  assert.equal(t.velocity(300), 0)
})
