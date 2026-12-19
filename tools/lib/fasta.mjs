// FASTA: rewrite one or more input FASTA files into a single normalised
// FASTA (renamed headers, fixed line width, chosen subset) and its samtools
// faidx index, in one streaming pass. Works on gzipped input and on
// chromosome-sized sequences without holding them in memory.

import { createHash } from 'node:crypto'
import { lineWriter, readLines } from './io.mjs'

export const LINE_WIDTH = 60

/**
 * @param {string[]} inputs           FASTA paths (.gz ok)
 * @param {string} outPath            normalised FASTA to write
 * @param {object} opts
 * @param {(name:string)=>string|null} opts.mapName  original name -> new
 *        name, or null to leave the sequence out
 * @returns {Promise<Array<{name, original, description, length, offset, md5}>>}
 *        one entry per written sequence, in file order. `md5` is the MD5 of
 *        the uppercased bases (the SAM @SQ M5 convention), so the same
 *        sequence gets the same checksum whatever its name or line width.
 */
export async function normalizeFasta(inputs, outPath, { mapName = (n) => n, width = LINE_WIDTH } = {}) {
  const out = lineWriter(outPath)
  const seqs = []
  const seen = new Set()
  let cur = null // { entry, hash, pending }

  const flush = async (final) => {
    // Walk an index rather than re-slicing, so an unwrapped (single-line)
    // chromosome stays linear time.
    const p = cur.pending
    let i = 0
    while (p.length - i >= width || (final && i < p.length)) {
      await out.write(p.slice(i, i + width) + '\n')
      i += width
    }
    cur.pending = p.slice(i)
  }
  const finish = async () => {
    if (!cur) return
    await flush(true)
    cur.entry.md5 = cur.hash.digest('hex')
    cur = null
  }

  for (const input of inputs) {
    let skipping = false
    for await (const raw of readLines(input)) {
      if (raw.startsWith('>')) {
        await finish()
        const header = raw.slice(1).trim()
        const sp = header.search(/\s/)
        const original = sp < 0 ? header : header.slice(0, sp)
        const description = sp < 0 ? '' : header.slice(sp + 1).trim()
        const name = mapName(original)
        skipping = name == null
        if (skipping) continue
        if (seen.has(name)) throw new Error(`${input}: sequence name ${name} appears twice`)
        seen.add(name)
        await out.write(`>${name}${description ? ' ' + description : ''}\n`)
        const entry = { name, original, description, length: 0, offset: out.bytes }
        seqs.push(entry)
        cur = { entry, hash: createHash('md5'), pending: '' }
        continue
      }
      if (skipping || !cur) continue
      const bases = raw.replace(/\s+/g, '')
      if (!bases) continue
      cur.entry.length += bases.length
      cur.hash.update(bases.toUpperCase())
      cur.pending += bases
      if (cur.pending.length >= width) await flush(false)
    }
    await finish()
  }
  await out.close()
  return seqs.map((s) => ({ ...s, lineBases: width, lineWidth: width + 1 }))
}

/** samtools faidx .fai text for the entries `normalizeFasta` returns. */
export function faiText(seqs) {
  return seqs.map((s) => `${s.name}\t${s.length}\t${s.offset}\t${s.lineBases}\t${s.lineWidth}\n`).join('')
}
