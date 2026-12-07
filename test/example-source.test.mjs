import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { ExampleTileSource, packRows } from '../js/example-source.js'

const root = new URL('../data/examples/', import.meta.url)
const source = () =>
  new ExampleTileSource({
    baseUrl: '',
    latency: { min: 0, max: 0 },
    fetchText: (name) => readFile(new URL(name, root), 'utf8'),
  })

test('manifest lists sequences, levels and tracks', async () => {
  const m = await source().manifest()
  assert.deepEqual(
    m.sequences.map((s) => [s.name, s.length, s.topology]),
    [['chrI', 60000, 'linear'], ['chrII', 40000, 'linear'], ['chrM', 16000, 'circular']],
  )
  assert.deepEqual(m.tracks.map((t) => t.id), ['seq', 'genes'])
  assert.ok(m.tracks[1].rows >= 1)
})

test('sequence tiles: bases at level 0, GC fractions above', async () => {
  const s = source()
  const t0 = (await s.tile({ track: 'seq', seq: 'chrI', level: 0, index: 58 })).data
  assert.equal(t0.start, 58 * 1024)
  assert.equal(t0.bases.length, 60000 - 58 * 1024)
  assert.match(t0.bases, /^[ACGTN]+$/)
  const t2 = (await s.tile({ track: 'seq', seq: 'chrI', level: 2, index: 0 })).data
  assert.equal(t2.gc.length, Math.ceil(60000 / 256))
  assert.ok(t2.gc.every((g) => g > 0.1 && g < 0.9))
})

test('feature tiles hold every feature overlapping them', async () => {
  const s = source()
  const { data } = await s.tile({ track: 'genes', seq: 'chrI', level: 0, index: 2 })
  assert.ok(data.features.length > 0)
  for (const f of data.features) assert.ok(f.start < data.end && f.end > data.start)
})

test('packRows never puts overlapping features in one row', () => {
  const fs = [
    { start: 0, end: 10 },
    { start: 5, end: 15 },
    { start: 12, end: 20 },
  ]
  assert.equal(packRows(fs), 2)
  assert.deepEqual(fs.map((f) => f.row), [0, 1, 0])
})
