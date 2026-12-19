// Recipes: small committed JSON files that say how to get and organise one
// genome. See recipes/README.md for the format.

import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

export const SOURCE_TYPES = ['ncbi-assembly', 'ncbi-nuccore', 'url', 'local']
// Top level of the data tree. `other` is for synthetic data, metagenomes and
// anything else that doesn't sit in one of the four.
export const DOMAINS = ['bacteria', 'archaea', 'eukarya', 'viruses', 'other']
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
  if (r._key) return // already validated; id now holds the full key
  const t = r.taxon || {}
  if (!DOMAINS.includes(t.domain)) errs.push(`taxon.domain must be one of ${DOMAINS.join(', ')}`)
  if (!t.name && !t.folder) errs.push('taxon.name (for example "Homo sapiens") is required')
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
  // From here on `id` is the genome's full key, domain/genus-species/assembly,
  // which is also its folder under data/genomes/ and data/raw/.
  r.assembly_id = r.id
  r.domain = t.domain
  r.species = speciesFolder(t)
  r.id = r._key = `${r.domain}/${r.species}/${r.assembly_id}`
}

/**
 * Folder name for a taxon: `taxon.folder` if given, else genus and species
 * from the binomial ("Homo sapiens" -> "homo-sapiens"; strain and subspecies
 * words are dropped). Virus names aren't binomials, so for viruses the whole
 * name is used ("Escherichia virus T4" -> "escherichia-virus-t4").
 */
export function speciesFolder(taxon) {
  if (taxon.folder) return slug(taxon.folder)
  const words = taxon.name.replace(/[[\]'"]/g, '').trim().split(/\s+/)
  return slug(taxon.domain === 'viruses' ? words.join(' ') : words.slice(0, 2).join(' '))
}

function slug(s) {
  return s.toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-+|-+$/g, '')
}

/** Resolve a path in a local recipe relative to the recipe file. */
export function recipePath(recipe, p) {
  return resolve(recipe._dir, p)
}
