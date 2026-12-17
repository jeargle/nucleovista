/**
 * Sequence topology (#24): whether each sequence is circular or linear.
 *
 * Some input formats say so and some don't:
 *   - GenBank flat files: the LOCUS line of each record has "circular" or
 *     "linear" after the molecule type.
 *   - GFF3: a feature (normally the `region` covering the whole sequence)
 *     carries the attribute `Is_circular=true`.
 *   - FASTA and BED: no topology field at all.
 *
 * Readers return only what the file states; anything missing defaults to
 * linear in `resolveTopology`. The browser lets the user override it.
 */

export const CIRCULAR = 'circular'
export const LINEAR = 'linear'

/**
 * GFF3 text -> Map of sequence name -> 'circular' for every sequence with an
 * `Is_circular=true` feature. GFF3 has no way to state "linear" explicitly,
 * so linear sequences are simply absent.
 */
export function topologyFromGff3(text) {
  const out = new Map()
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('##FASTA')) break
    if (!line || line.startsWith('#')) continue
    const c = line.split('\t')
    if (c.length < 9) continue
    for (const attr of c[8].split(';')) {
      const eq = attr.indexOf('=')
      if (eq < 0) continue
      if (attr.slice(0, eq).trim() === 'Is_circular' && attr.slice(eq + 1).trim().toLowerCase() === 'true') {
        out.set(decodeURIComponent(c[0]), CIRCULAR)
      }
    }
  }
  return out
}

/**
 * GenBank flat file text -> Map of LOCUS name -> 'circular' | 'linear', for
 * every record whose LOCUS line states a topology. Records whose LOCUS line
 * omits it (allowed in older files) are absent.
 *
 *   LOCUS       NC_012920              16569 bp    DNA     circular MAM 17-APR-2024
 */
export function topologyFromGenbank(text) {
  const out = new Map()
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('LOCUS ')) continue
    const words = line.slice(5).trim().split(/\s+/)
    const name = words[0]
    if (!name) continue
    const topo = words.slice(1).find((w) => /^(circular|linear)$/i.test(w))
    if (topo) out.set(name, topo.toLowerCase())
  }
  return out
}

/**
 * Topology for `name`: the first source (Maps, in priority order) that
 * states one wins; otherwise linear.
 */
export function resolveTopology(name, ...sources) {
  for (const src of sources) {
    const t = src?.get(name)
    if (t === CIRCULAR || t === LINEAR) return t
  }
  return LINEAR
}
