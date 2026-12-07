import test from 'node:test'
import assert from 'node:assert/strict'
import { LRUCache, TileManager, chooseLevel, planTiles, tileKey, tileRange } from '../js/tiles.js'
import { EXAMPLE_LEVELS as LEVELS } from '../js/example-source.js'

test('chooseLevel picks the coarsest level whose bin fits in a pixel', () => {
  assert.equal(chooseLevel(LEVELS, 0.05), 0)
  assert.equal(chooseLevel(LEVELS, 15.9), 0)
  assert.equal(chooseLevel(LEVELS, 16), 1)
  assert.equal(chooseLevel(LEVELS, 255), 1)
  assert.equal(chooseLevel(LEVELS, 10000), 2)
})

test('tileRange covers the range and clips to the sequence', () => {
  assert.deepEqual(tileRange(LEVELS[0], 60000, 0, 1024), [0, 0])
  assert.deepEqual(tileRange(LEVELS[0], 60000, 1000, 1030), [0, 1])
  assert.deepEqual(tileRange(LEVELS[0], 60000, -5000, 1e9), [0, 58])
  assert.deepEqual(tileRange(LEVELS[2], 60000, 0, 60000), [0, 0])
})

test('LRU evicts oldest first, never pinned or protected keys', () => {
  const c = new LRUCache(3)
  const evicted = []
  c.onEvict = (k) => evicted.push(k)
  c.set('a', 1)
  c.set('b', 1)
  c.set('c', 1)
  c.pin('a')
  c.get('c') // order is now a, b, c
  c.set('d', 1)
  c.set('e', 1)
  c.evict(new Set(['b']))
  assert.deepEqual(evicted, ['c', 'd'])
  assert.ok(c.has('a') && c.has('b') && c.has('e'))
})

const base = { levels: LEVELS, seq: 'chrI', seqLength: 60000, tracks: ['seq'] }

test('planTiles puts visible tiles first', () => {
  const plan = planTiles({ ...base, start: 10000, end: 11000, bpPerPx: 1 })
  assert.equal(plan[0].tier, 0)
  const visible = plan.filter((r) => r.tier === 0).map((r) => r.index)
  assert.deepEqual(visible.sort((a, b) => a - b), [9, 10])
})

test('planTiles extends the margin along the predicted coast', () => {
  const still = planTiles({ ...base, start: 10000, end: 11000, bpPerPx: 1 })
  const coasting = planTiles({ ...base, start: 10000, end: 11000, bpPerPx: 1, coastBp: 8000 })
  const maxIdx = (p) => Math.max(...p.filter((r) => r.li === 0).map((r) => r.index))
  const minIdx = (p) => Math.min(...p.filter((r) => r.li === 0).map((r) => r.index))
  assert.ok(maxIdx(coasting) >= Math.floor(19000 / 1024), 'reaches the stop point')
  assert.equal(minIdx(coasting), minIdx(still), 'does not extend backwards')
})

test('planTiles prefetches the coarser level, and the finer one near the switch', () => {
  const plan = planTiles({ ...base, start: 10000, end: 30000, bpPerPx: 20 })
  assert.ok(plan.some((r) => r.li === 2))
  assert.ok(plan.some((r) => r.li === 0))
  const far = planTiles({ ...base, start: 0, end: 60000, bpPerPx: 200 })
  assert.ok(!far.some((r) => r.li === 0), 'no finest tiles when far from switching to them')
})

test('TileManager drops queued requests that are no longer wanted and falls back to coarser tiles', async () => {
  const calls = []
  const source = {
    tile: async ({ track, seq, level, index }) => {
      calls.push(tileKey(track, seq, level, index))
      return { data: { start: index * LEVELS[level].bin * 1024 }, bytes: 1 }
    },
  }
  const m = new TileManager(source, { concurrency: 1 })
  m.setLevels(LEVELS)
  await m.ensurePinned([{ key: tileKey('seq', 'chrI', 2, 0), track: 'seq', seq: 'chrI', li: 2, index: 0 }])
  const reqs = [3, 4, 5].map((i) => ({ key: tileKey('seq', 'chrI', 0, i), track: 'seq', seq: 'chrI', li: 0, index: i }))
  m.want(reqs) // starts index 3, queues 4 and 5
  m.want([reqs[2]]) // 4 is no longer wanted
  await new Promise((r) => setTimeout(r, 10))
  assert.deepEqual(calls, ['seq|chrI|2|0', 'seq|chrI|0|3', 'seq|chrI|0|5'])
  const fb = m.findCovering('seq', 'chrI', 0, 40)
  assert.equal(fb.li, 2)
})
