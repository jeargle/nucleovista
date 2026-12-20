// GFF3: split one annotation into tracks, rename sequence IDs, read
// topology and molecule type from `region` features, and convert gene
// models to BED12 (what the browser's example tile source reads today).
//
// Coordinates: GFF3 is 1-based inclusive, BED is 0-based half-open. Inside
// this module features carry 0-based half-open `[start, end)`.

import { lineWriter, readLines } from './io.mjs'

/** Column 9 -> plain object. Values are percent-decoded; lists stay comma-joined. */
export function parseAttributes(col9) {
  const out = {}
  if (!col9 || col9 === '.') return out
  for (const part of col9.split(';')) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    const k = part.slice(0, eq).trim()
    if (!k) continue
    out[k] = safeDecode(part.slice(eq + 1).trim())
  }
  return out
}

function safeDecode(s) {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** Does a feature pass a track's `match` filter ({ attr: regex-source })? */
export function matchesFilter(attrs, match) {
  if (!match) return true
  return Object.entries(match).every(([k, re]) => attrs[k] !== undefined && new RegExp(re, 'i').test(attrs[k]))
}

/**
 * One pass over GFF3 files that does everything prepare needs.
 *
 * @param {string[]} paths
 * @param {object} opts
 * @param {(name:string)=>string|null} opts.mapName   original seqid -> new name, or null to drop
 * @param {Array} opts.tracks   recipe tracks with from: 'gff3'
 * @param {(trackId:string)=>string} opts.outPath  where to write each track's GFF3
 * @param {Map<string,number>} opts.lengths        new name -> length, for ##sequence-region
 * @returns {Promise<{ regions: Map, tracks: Map }>}
 *   regions: original seqid -> { circular: true?, genome?: 'chromosome' | 'mitochondrion' | ... }
 *   tracks:  track id -> { counts: Map(new name -> features), features: [...] }
 *            where features are the selected lines, for BED conversion.
 */
export async function scanGff3(paths, { mapName = (n) => n, tracks = [], outPath, lengths = new Map() }) {
  const regions = new Map()
  const state = new Map()
  for (const t of tracks) {
    const w = outPath ? lineWriter(outPath(t.id)) : null
    if (w) {
      await w.write('##gff-version 3\n')
      for (const [name, len] of lengths) await w.write(`##sequence-region ${name} 1 ${len}\n`)
    }
    state.set(t.id, { track: t, writer: w, selected: new Set(), counted: new Set(), counts: new Map(), features: [] })
  }

  for (const [fileIndex, path] of paths.entries()) {
    for await (const line of readLines(path)) {
      if (line.startsWith('##FASTA')) break
      if (!line || line.startsWith('#')) continue
      const c = line.split('\t')
      if (c.length < 9) continue
      const original = safeDecode(c[0])
      const name = mapName(original)
      if (name == null) continue
      const type = c[2]
      const attrs = parseAttributes(c[8])
      if (type === 'region' || attrs.Is_circular !== undefined) {
        const r = regions.get(original) || {}
        if (String(attrs.Is_circular).toLowerCase() === 'true') r.circular = true
        if (type === 'region' && attrs.genome) r.genome = attrs.genome.toLowerCase()
        regions.set(original, r)
      }
      if (type === 'region') continue
      const parents = attrs.Parent ? attrs.Parent.split(',').map((p) => `${fileIndex}:${p}`) : []
      for (const st of state.values()) {
        const t = st.track
        const top = t.types.includes(type) && matchesFilter(attrs, t.match)
        const child = t.children !== false && parents.some((p) => st.selected.has(p))
        if (!top && !child) continue
        const key = attrs.ID ? `${fileIndex}:${attrs.ID}` : null
        if (key) st.selected.add(key)
        if (st.writer) {
          c[0] = encodeURIComponent(name)
          await st.writer.write(c.join('\t') + '\n')
        }
        // Count top-level features once, even when split over several lines.
        if (!child && !(key && st.counted.has(key))) {
          if (key) st.counted.add(key)
          st.counts.set(name, (st.counts.get(name) || 0) + 1)
        }
        st.features.push({
          key,
          parents,
          seq: name,
          type,
          start: +c[3] - 1,
          end: +c[4],
          strand: c[6],
          // A transcript with no name of its own takes its gene's (in gffToBed12).
          label: attrs.gene || attrs.Name || null,
          id: attrs.ID || null,
        })
      }
    }
  }
  for (const st of state.values()) if (st.writer) await st.writer.close()
  return {
    regions,
    tracks: new Map([...state].map(([id, st]) => [id, { counts: st.counts, features: st.features }])),
  }
}

const PART_TYPES = new Set([
  'exon', 'CDS', 'five_prime_UTR', 'three_prime_UTR', 'start_codon', 'stop_codon', 'intron',
])

/**
 * Selected GFF3 features -> BED12 lines.
 *
 * One line per transcript-like feature (anything with exon children, so
 * mRNA, tRNA, rRNA, ...), with exons as blocks and the CDS span as the thick
 * region. A feature with no exons and no such descendant (a bacterial gene
 * whose only child is its CDS, or a bare CDS) becomes one line covering its
 * own segments. Features on circular sequences that cross the origin are
 * split into `_part1` and `_part2` lines, since BED can't express them.
 *
 * @param {Array} features   from scanGff3
 * @param {Map<string,{length:number, circular:boolean}>} seqInfo  by new name
 */
export function gffToBed12(features, seqInfo = new Map()) {
  const nodes = new Map()
  let anon = 0
  for (const f of features) {
    const key = f.key || `anon:${anon++}`
    let n = nodes.get(key)
    if (!n) {
      n = { key, id: f.id, type: f.type, seq: f.seq, strand: f.strand, label: f.label, parents: f.parents, segs: [], children: [] }
      nodes.set(key, n)
    }
    n.segs.push([f.start, f.end])
  }
  const roots = []
  for (const n of nodes.values()) {
    const ps = n.parents.map((p) => nodes.get(p)).filter(Boolean)
    if (ps.length) for (const p of ps) p.children.push(n)
    else roots.push(n)
  }
  const name = (n, inherited) => n.label || inherited || n.id || n.type
  const labelTree = (n, inherited) => {
    n.label = name(n, inherited)
    for (const ch of n.children) labelTree(ch, n.label)
  }
  for (const r of roots) labelTree(r)

  const out = []
  const cdsOf = (n) => {
    const segs = n.type === 'CDS' ? [...n.segs] : []
    for (const ch of n.children) segs.push(...cdsOf(ch))
    return segs
  }
  const emit = (n) => {
    const exons = n.children.filter((ch) => ch.type === 'exon')
    if (exons.length) {
      out.push(...bedLines(n, exons.flatMap((e) => e.segs), cdsOf(n), seqInfo.get(n.seq)))
      return true
    }
    let any = false
    for (const ch of n.children) if (!PART_TYPES.has(ch.type)) any = emit(ch) || any
    if (any) return true
    out.push(...bedLines(n, n.segs, cdsOf(n), seqInfo.get(n.seq)))
    return true
  }
  for (const r of roots) emit(r)
  out.sort((a, b) => (a.seq < b.seq ? -1 : a.seq > b.seq ? 1 : a.start - b.start))
  return out.map((b) => b.text)
}

function bedLines(n, blocks, cds, info) {
  blocks = blocks.map(([s, e]) => [s, e]).sort((a, b) => a[0] - b[0])
  const len = info?.length
  if (len && info.circular) blocks = unwrapOrigin(blocks, len)
  const thick = cds.length
    ? unwrapOrigin(cds.map(([s, e]) => [s, e]).sort((a, b) => a[0] - b[0]), info?.circular ? len : 0)
    : null
  const thickSpan = thick ? [Math.min(...thick.map((b) => b[0])), Math.max(...thick.map((b) => b[1]))] : null
  if (!len || blocks[blocks.length - 1][1] <= len) return [bedLine(n, n.label, blocks, thickSpan)]
  // Crosses the origin: split at position `len`.
  const clip = (lo, hi, shift) =>
    blocks.filter(([s, e]) => e > lo && s < hi).map(([s, e]) => [Math.max(s, lo) - shift, Math.min(e, hi) - shift])
  const clipThick = (lo, hi, shift) => {
    if (!thickSpan || thickSpan[1] <= lo || thickSpan[0] >= hi) return 'none'
    return [Math.max(thickSpan[0], lo) - shift, Math.min(thickSpan[1], hi) - shift]
  }
  return [
    bedLine(n, n.label + '_part1', clip(0, len, 0), clipThick(0, len, 0)),
    bedLine(n, n.label + '_part2', clip(len, 2 * len, len), clipThick(len, 2 * len, len)),
  ]
}

/**
 * A feature written as segments at both ends of a circular sequence
 * ([0, a) and [b, len)) is rewritten with the leading group shifted by +len,
 * so it reads as one run that ends past `len`.
 */
export function unwrapOrigin(blocks, len) {
  if (!len || blocks.length < 2) return blocks
  if (blocks[0][0] !== 0 || blocks[blocks.length - 1][1] !== len) return blocks
  let gap = -1
  let at = 0
  for (let i = 1; i < blocks.length; i++) {
    const g = blocks[i][0] - blocks[i - 1][1]
    if (g > gap) (gap = g), (at = i)
  }
  return [...blocks.slice(at), ...blocks.slice(0, at).map(([s, e]) => [s + len, e + len])]
}

function bedLine(n, name, blocks, thickSpan) {
  const start = blocks[0][0]
  const end = Math.max(...blocks.map((b) => b[1]))
  const [ts, te] = thickSpan && thickSpan !== 'none' ? thickSpan : [start, start]
  const strand = n.strand === '+' || n.strand === '-' ? n.strand : '.'
  const text = [
    n.seq, start, end, name.replace(/\s+/g, '_'), 0, strand, ts, te, 0,
    blocks.length,
    blocks.map(([s, e]) => e - s).join(',') + ',',
    blocks.map(([s]) => s - start).join(',') + ',',
  ].join('\t')
  return { seq: n.seq, start, text }
}

/**
 * Copy a BED file, renaming column 1 and dropping sequences mapName rejects.
 * Returns Map(new name -> feature count).
 */
export async function copyBed(path, outPath, mapName = (n) => n) {
  const w = lineWriter(outPath)
  const counts = new Map()
  for await (const line of readLines(path)) {
    if (!line || line.startsWith('#') || line.startsWith('track') || line.startsWith('browser')) {
      if (line) await w.write(line + '\n')
      continue
    }
    const c = line.split('\t')
    const name = mapName(c[0])
    if (name == null) continue
    c[0] = name
    counts.set(name, (counts.get(name) || 0) + 1)
    await w.write(c.join('\t') + '\n')
  }
  await w.close()
  return counts
}
