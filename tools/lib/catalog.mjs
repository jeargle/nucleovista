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
  const entries = (await exists(root)) ? await readdir(root, { withFileTypes: true }) : []
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!e.isDirectory() || e.name.endsWith('.preparing')) continue
    const path = join(root, e.name, 'genome.json')
    if (!(await exists(path))) continue
    const g = JSON.parse(await readFile(path, 'utf8'))
    if (g.id !== e.name) warn(`${path}: id "${g.id}" does not match its folder name`)
    genomes.push({
      id: g.id,
      name: g.name,
      ...(g.taxon ? { taxon: g.taxon } : {}),
      ...(g.assembly ? { assembly: g.assembly } : {}),
      manifest: `${e.name}/genome.json`,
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
