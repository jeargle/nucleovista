/**
 * Client-side tile source over the synthetic example data in data/examples/.
 *
 * It stands in for the backend: it reads the FASTA and BED files (and the
 * GFF3, for sequence topology only) once, then cuts tiles on request with the
 * same interface a backend client will have (see js/tiles.js), after a
 * simulated network delay so the no-flicker behavior is actually exercised.
 *
 * Tracks:
 *   'seq'    level 0: { bases } (one letter per bp)
 *            coarser: { gc: [...] } (GC fraction per bin, null where all N)
 *   'genes'  { features: [...] } overlapping the tile; each feature carries a
 *            `row` so overlapping genes stack the same way in every tile.
 */
import { resolveTopology, topologyFromGff3 } from './topology.js'

export const EXAMPLE_LEVELS = [
  { bin: 1, tile_bins: 1024 },
  { bin: 16, tile_bins: 1024 },
  { bin: 256, tile_bins: 1024 },
]

export class ExampleTileSource {
  /**
   * @param {object} opts
   * @param {string} opts.baseUrl     folder holding the example files
   * @param {{min:number,max:number}} opts.latency  simulated delay range, ms
   * @param {(url:string)=>Promise<string>} opts.fetchText  override for tests
   */
  constructor({
    baseUrl = 'data/examples/',
    fasta = 'fakegenome.fa',
    bed = 'fakegenome.genes.bed',
    gff3 = 'fakegenome.genes.gff3',
    latency = { min: 80, max: 400 },
    levels = EXAMPLE_LEVELS,
    fetchText = defaultFetchText,
  } = {}) {
    // The GFF3 is read only for sequence topology (Is_circular=true); BED has
    // no way to say a sequence is circular. Pass gff3: null to skip it.
    this.urls = { fasta: baseUrl + fasta, bed: baseUrl + bed, gff3: gff3 ? baseUrl + gff3 : null }
    this.latency = latency
    this.levels = levels
    this.fetchText = fetchText
    this._ready = null
  }

  async manifest() {
    await this._load()
    return this._manifest
  }

  async tile({ track, seq, level, index }, { signal } = {}) {
    await this._load()
    await delay(this._latency(), signal)
    const s = this.seqs.get(seq)
    if (!s) throw new Error(`unknown sequence ${seq}`)
    const lv = this.levels[level]
    if (!lv) throw new Error(`unknown level ${level}`)
    const start = index * lv.bin * lv.tile_bins
    const end = Math.min(s.length, start + lv.bin * lv.tile_bins)
    if (start >= s.length || start < 0) throw new Error(`tile ${index} out of range`)
    if (track === 'seq') return sequenceTile(s, lv, start, end)
    if (track === 'genes') return featureTile(this.features.get(seq) || [], start, end)
    throw new Error(`unknown track ${track}`)
  }

  _latency() {
    const { min, max } = this.latency
    return min + Math.random() * Math.max(0, max - min)
  }

  _load() {
    if (!this._ready) this._ready = this._parse()
    return this._ready
  }

  async _parse() {
    const [fa, bed, gff3] = await Promise.all([
      this.fetchText(this.urls.fasta),
      this.fetchText(this.urls.bed),
      this.urls.gff3 ? this.fetchText(this.urls.gff3) : '',
    ])
    const topology = topologyFromGff3(gff3)
    this.seqs = new Map()
    for (const [name, bases] of parseFasta(fa)) this.seqs.set(name, prepareSequence(bases))
    this.features = new Map()
    let rows = 1
    for (const f of parseBed12(bed)) {
      if (!this.features.has(f.seq)) this.features.set(f.seq, [])
      this.features.get(f.seq).push(f)
    }
    for (const list of this.features.values()) {
      list.sort((a, b) => a.start - b.start)
      rows = Math.max(rows, packRows(list))
    }
    this._manifest = {
      id: 'fakegenome',
      name: 'Synthetic example genome (not real data)',
      format_version: 1,
      levels: this.levels,
      sequences: [...this.seqs].map(([name, s]) => ({
        name,
        length: s.length,
        topology: resolveTopology(name, topology),
      })),
      tracks: [
        { id: 'seq', kind: 'sequence', label: 'Sequence' },
        { id: 'genes', kind: 'features', label: 'Genes', rows },
      ],
    }
  }
}

async function defaultFetchText(url) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url}: ${res.status} ${res.statusText}`)
  return res.text()
}

export function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(t)
      reject(signal.reason)
    })
  })
}

/** Map of sequence name -> uppercase bases. */
export function parseFasta(text) {
  const out = new Map()
  let name = null
  let parts = []
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('>')) {
      if (name !== null) out.set(name, parts.join(''))
      name = line.slice(1).trim().split(/\s+/)[0]
      parts = []
    } else if (name !== null) {
      parts.push(line.trim().toUpperCase())
    }
  }
  if (name !== null) out.set(name, parts.join(''))
  return out
}

/** BED12 lines -> features (0-based, half-open, like BED). */
export function parseBed12(text) {
  const out = []
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('#') || line.startsWith('track') || line.startsWith('browser')) continue
    const c = line.split('\t')
    const start = +c[1]
    const f = {
      id: `${c[0]}:${c[3]}:${start}`,
      seq: c[0],
      start,
      end: +c[2],
      name: c[3] || '',
      strand: c[5] || '.',
      thickStart: c[6] !== undefined ? +c[6] : start,
      thickEnd: c[7] !== undefined ? +c[7] : +c[2],
      blocks: [[start, +c[2]]],
    }
    if (c.length >= 12) {
      const sizes = c[10].split(',').filter(Boolean).map(Number)
      const starts = c[11].split(',').filter(Boolean).map(Number)
      f.blocks = sizes.map((sz, i) => [start + starts[i], start + starts[i] + sz])
    }
    out.push(f)
  }
  return out
}

/**
 * Greedy interval packing: assign each feature (sorted by start) the first
 * row where it doesn't overlap the previous one. Returns the row count.
 */
export function packRows(features, gap = 0) {
  const rowEnds = []
  for (const f of features) {
    let r = rowEnds.findIndex((e) => e + gap <= f.start)
    if (r < 0) r = rowEnds.length
    rowEnds[r] = f.end
    f.row = r
  }
  return rowEnds.length
}

/** Prefix sums so GC per bin at any level is O(1). */
function prepareSequence(bases) {
  const n = bases.length
  const gc = new Uint32Array(n + 1)
  const acgt = new Uint32Array(n + 1)
  for (let i = 0; i < n; i++) {
    const b = bases.charCodeAt(i)
    const isGC = b === 67 || b === 71 // C, G
    const isACGT = isGC || b === 65 || b === 84 // A, T
    gc[i + 1] = gc[i] + (isGC ? 1 : 0)
    acgt[i + 1] = acgt[i] + (isACGT ? 1 : 0)
  }
  return { bases, length: n, gc, acgt }
}

function sequenceTile(s, lv, start, end) {
  if (lv.bin === 1) {
    const bases = s.bases.slice(start, end)
    return { data: { start, end, bases }, bytes: bases.length + 64 }
  }
  const gc = []
  for (let a = start; a < end; a += lv.bin) {
    const b = Math.min(end, a + lv.bin)
    const known = s.acgt[b] - s.acgt[a]
    gc.push(known ? (s.gc[b] - s.gc[a]) / known : null)
  }
  return { data: { start, end, bin: lv.bin, gc }, bytes: gc.length * 8 + 64 }
}

function featureTile(features, start, end) {
  const hits = features.filter((f) => f.start < end && f.end > start)
  return {
    data: { start, end, features: hits.map((f) => ({ ...f, blocks: f.blocks.map((b) => [...b]) })) },
    bytes: hits.length * 200 + 64,
  }
}
