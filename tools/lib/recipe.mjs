// Recipes: small committed JSON files that say how to get and organise one
// genome. See recipes/README.md for the format.

import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

export const SOURCE_TYPES = ['ncbi-assembly', 'ncbi-nuccore', 'url', 'local']
export const NAMINGS = ['source', 'refseq', 'genbank', 'ucsc', 'sequence-name']
const ID_RE = /^[a-z0-9][a-z0-9._-]*$/

export async function loadRecipe(path) {
  const recipe = JSON.parse(await readFile(path, 'utf8'))
  recipe._path = resolve(path)
  recipe._dir = dirname(recipe._path)
  validateRecipe(recipe)
  return recipe
}

/** Throws with every problem found, so a recipe can be fixed in one go. */
export function validateRecipe(r) {
  const errs = []
  if (!r.id || !ID_RE.test(r.id)) errs.push('id: lowercase letters, digits, ".", "_" or "-", starting with a letter or digit')
  if (!r.name) errs.push('name is required')
  const s = r.source
  if (!s || !SOURCE_TYPES.includes(s.type)) errs.push(`source.type must be one of ${SOURCE_TYPES.join(', ')}`)
  else if (s.type === 'ncbi-assembly' && !/^GC[AF]_\d{9}\.\d+$/.test(s.accession || ''))
    errs.push('source.accession must be a versioned assembly accession like GCF_000005845.2')
  else if (s.type === 'ncbi-nuccore' && !(Array.isArray(s.accessions) && s.accessions.length))
    errs.push('source.accessions must list nucleotide accessions like NC_012920.1')
  else if (s.type === 'url' && !(Array.isArray(s.files) && s.files.every((f) => f.url && f.role)))
    errs.push('source.files must be [{ "url": ..., "role": "fasta" | "gff3" | "bed" | "genbank" | "assembly_report" }]')
  else if (s.type === 'local' && !s.fasta) errs.push('source.fasta is required for a local source')
  if (r.naming && !NAMINGS.includes(r.naming)) errs.push(`naming must be one of ${NAMINGS.join(', ')}`)
  for (const [k, v] of Object.entries(r.topology || {}))
    if (v !== 'circular' && v !== 'linear') errs.push(`topology.${k} must be "circular" or "linear"`)
  const ids = new Set()
  for (const [i, t] of (r.tracks || []).entries()) {
    if (!t.id || !ID_RE.test(t.id)) errs.push(`tracks[${i}].id is missing or not a valid id`)
    if (t.id === 'seq') errs.push(`tracks[${i}].id "seq" is reserved for the sequence itself`)
    if (ids.has(t.id)) errs.push(`tracks[${i}].id "${t.id}" is used twice`)
    ids.add(t.id)
    if (!['gff3', 'bed'].includes(t.from)) errs.push(`tracks[${i}].from must be "gff3" or "bed"`)
    if (t.from === 'gff3' && !(Array.isArray(t.types) && t.types.length))
      errs.push(`tracks[${i}].types must list GFF3 feature types`)
  }
  if (errs.length) throw new Error(`recipe ${r._path || r.id}:\n  - ${errs.join('\n  - ')}`)
}

/** Resolve a path in a local recipe relative to the recipe file. */
export function recipePath(recipe, p) {
  return resolve(recipe._dir, p)
}
