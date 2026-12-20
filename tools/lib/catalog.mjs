// catalog: data/genomes/catalog.json, the one file a server or the genome
// selector (#10) reads to learn what is available. Generated from every
// data/genomes/*/genome.json; never edit it by hand.

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { exists } from './io.mjs'

export const CATALOG_FORMAT_VERSION = 1

export async function buildCatalog(dataDir, { log = console.log, warn = console.warn } = {}) {
  const root = join(dataDir, 'genomes')
  const genomes = []
  for (const key of await genomeKeys(root)) {
    const path = join(root, key, 'genome.json')
    const g = JSON.parse(await readFile(path, 'utf8'))
    if (g.id !== key) warn(`${path}: id "${g.id}" does not match its folder ${key}`)
    genomes.push({
      id: g.id,
      domain: g.domain,
      species: g.species,
      assembly_id: g.assembly_id,
      name: g.name,
      ...(g.taxon ? { taxon: g.taxon } : {}),
      ...(g.assembly ? { assembly: g.assembly } : {}),
      manifest: `${key}/genome.json`,
      sequences: g.sequences.map((s) => ({
        name: s.name,
        length: s.length,
        topology: s.topology,
        ...(s.role ? { role: s.role } : {}),
        ...(s.aliases ? { aliases: s.aliases } : {}),
      })),
      tracks: g.tracks.map((t) => ({
        id: t.id,
        label: t.label,
        kind: t.kind,
        ...(t.sequences ? { sequences: Object.keys(t.sequences) } : {}),
      })),
    })
  }
  const catalog = { format_version: CATALOG_FORMAT_VERSION, generated: new Date().toISOString(), genomes }
  await mkdir(root, { recursive: true })
  await writeFile(join(root, 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n')
  log(`catalog: ${genomes.length} genome(s) in ${join(root, 'catalog.json')}`)
  return catalog
}

/** Every domain/species/assembly folder under `root` that holds a genome.json. */
async function genomeKeys(root) {
  const dirs = async (p) =>
    (await exists(p))
      ? (await readdir(p, { withFileTypes: true }))
          .filter((e) => e.isDirectory() && !e.name.endsWith('.preparing'))
          .map((e) => e.name)
          .sort()
      : []
  const keys = []
  for (const domain of await dirs(root))
    for (const species of await dirs(join(root, domain)))
      for (const asm of await dirs(join(root, domain, species)))
        if (await exists(join(root, domain, species, asm, 'genome.json'))) keys.push(`${domain}/${species}/${asm}`)
  return keys
}
