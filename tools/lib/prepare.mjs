// prepare: turn a recipe's raw files into data/genomes/<id>/, the organised
// form the server reads:
//
//   genome.json           metadata: sequences (names, aliases, lengths,
//                         topology and where it came from), tracks, provenance
//   sequence.fa(.fai)     every chosen sequence, renamed, 60 bases per line
//   tracks/<track>.gff3   features for one track, sequence IDs renamed
//   tracks/<track>.bed    the same features as BED12
//
// The directory is written next to the old one and swapped in at the end, so
// a failed prepare never leaves a half-written genome behind.

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveTopology, topologyFromGenbank } from '../../js/topology.js'
import { faiText, normalizeFasta } from './fasta.mjs'
import { fetchRecipe, filesWithRole, readSource } from './fetch.mjs'
import { copyBed, gffToBed12, scanGff3 } from './gff3.mjs'
import { readLines } from './io.mjs'
import { parseAssemblyReport, sequenceInfo } from './ncbi.mjs'

export const GENOME_FORMAT_VERSION = 1
// Paths in provenance are written relative to the repo, whatever the cwd.
const REPO = resolve(fileURLToPath(import.meta.url), '../../..')
// Molecule types that are usually, but not always, circular. Used only to
// warn when no input states a topology: some mitochondria and plasmids are
// linear, so this never sets a topology by itself.
const OFTEN_CIRCULAR = /mitochondri|plastid|chloroplast|apicoplast|plasmid|chromatophore|kinetoplast/i

export function genomeDir(dataDir, id) {
  return join(dataDir, 'genomes', id)
}

export async function prepareRecipe(recipe, { dataDir, log = console.log, warn = console.warn } = {}) {
  let source = await readSource(dataDir, recipe.id)
  if (!source && recipe.source.type === 'local') source = await fetchRecipe(recipe, { dataDir, log })
  if (!source) throw new Error(`${recipe.id}: nothing fetched yet; run "fetch ${recipe.id}" first`)

  const files = (role) => filesWithRole(source, dataDir, role)
  const fastas = files('fasta')
  if (!fastas.length) throw new Error(`${recipe.id}: the source has no FASTA file`)

  // --- names: assembly report rows give every alias of each sequence
  const reportRows = []
  let reportMeta = {}
  for (const f of files('assembly_report')) {
    const { meta, sequences } = parseAssemblyReport(await readFile(f.abs, 'utf8'))
    reportMeta = { ...reportMeta, ...meta }
    reportRows.push(...sequences.map(sequenceInfo))
  }
  const byAlias = new Map()
  for (const info of reportRows)
    for (const k of [info.refseq, info.genbank, info.ucsc, info.sequenceName]) if (k) byAlias.set(k, info)

  const keyed = (obj) => new Map(Object.entries(obj || {}))
  const renames = keyed(recipe.rename)
  const extraAliases = keyed(recipe.aliases)
  const topoOverrides = keyed(recipe.topology)
  const subset = recipe.sequences ? new Set(recipe.sequences) : null
  const usedKeys = new Set()
  const names = new Map() // original -> { name, aliases, info } | null

  const pickFrom = (lookup, keys) => {
    for (const k of keys) {
      if (lookup.has(k)) {
        usedKeys.add(k)
        return lookup.get(k)
      }
    }
  }
  const mapName = (original) => {
    if (names.has(original)) return names.get(original)?.name ?? null
    const info = byAlias.get(original) || byAlias.get(original.replace(/\.\d+$/, '')) || {}
    const naming = recipe.naming || 'source'
    const picked =
      (naming === 'refseq' && info.refseq) ||
      (naming === 'genbank' && info.genbank) ||
      (naming === 'ucsc' && info.ucsc) ||
      (naming === 'sequence-name' && info.sequenceName) ||
      original
    const keys = unique([original, picked, info.refseq, info.genbank, info.ucsc, info.sequenceName])
    if (subset && !keys.some((k) => subset.has(k) && usedKeys.add(k))) {
      names.set(original, null)
      return null
    }
    const name = pickFrom(renames, keys) || picked
    const aliases = unique([...keys, ...(pickFrom(extraAliases, [...keys, name]) || [])]).filter((a) => a !== name)
    names.set(original, { name, aliases, info, keys: [...keys, name] })
    return name
  }

  const final = genomeDir(dataDir, recipe.id)
  const work = final + '.preparing'
  await rm(work, { recursive: true, force: true })
  await mkdir(join(work, 'tracks'), { recursive: true })

  // --- sequences
  log(`${recipe.id}: writing sequences`)
  const seqs = await normalizeFasta(fastas.map((f) => f.abs), join(work, 'sequence.fa'), { mapName })
  if (!seqs.length) throw new Error(`${recipe.id}: no sequences left after applying "sequences"`)
  await writeFile(join(work, 'sequence.fa.fai'), faiText(seqs))
  const lengths = new Map(seqs.map((s) => [s.name, s.length]))
  const originalOf = new Map(seqs.map((s) => [s.name, s.original]))

  // --- annotation: one pass over the GFF3 for every gff3 track, plus topology
  const gffTracks = (recipe.tracks || []).filter((t) => t.from === 'gff3')
  const gffFiles = files('gff3').map((f) => f.abs)
  if (gffTracks.length && !gffFiles.length) throw new Error(`${recipe.id}: tracks need GFF3 but the source has none`)
  log(`${recipe.id}: reading annotation`)
  const scan = gffFiles.length
    ? await scanGff3(gffFiles, {
        mapName,
        tracks: gffTracks,
        outPath: (id) => join(work, 'tracks', `${id}.gff3`),
        lengths,
      })
    : { regions: new Map(), tracks: new Map() }

  const gbTopology = new Map()
  for (const f of files('genbank')) {
    const locus = []
    for await (const line of readLines(f.abs)) if (line.startsWith('LOCUS ')) locus.push(line)
    for (const [k, v] of topologyFromGenbank(locus.join('\n'))) gbTopology.set(k, v)
  }

  // --- per-sequence metadata, topology first
  const sequences = seqs.map((s) => {
    const n = names.get(s.original)
    const region = scan.regions.get(s.original) || {}
    const fromRecipe = pickFrom(topoOverrides, n.keys)
    const fromGff = region.circular ? 'circular' : undefined
    const fromGb = gbTopology.get(s.original) || gbTopology.get(s.original.replace(/\.\d+$/, ''))
    const sources = [
      ['recipe', fromRecipe],
      ['gff3', fromGff],
      ['genbank', fromGb],
    ]
    const topology = resolveTopology(s.name, ...sources.map(([, v]) => new Map(v ? [[s.name, v]] : [])))
    const topologySource = sources.find(([, v]) => v)?.[0] || 'default'
    const role = n.info.role || region.genome
    if (topologySource === 'default' && role && OFTEN_CIRCULAR.test(role))
      warn(`${recipe.id}: ${s.name} is a ${role} but no input says whether it is circular; ` +
        `using linear. Set "topology": { "${s.name}": "circular" } in the recipe if it is.`)
    if (fromRecipe && fromGb && fromRecipe !== fromGb)
      warn(`${recipe.id}: recipe says ${s.name} is ${fromRecipe}, GenBank says ${fromGb}; using the recipe`)
    return {
      name: s.name,
      length: s.length,
      topology,
      topology_source: topologySource,
      ...(role ? { role } : {}),
      ...(n.aliases.length ? { aliases: n.aliases } : {}),
      ...(s.description ? { description: s.description } : {}),
      md5: s.md5,
    }
  })
  const seqInfo = new Map(sequences.map((s) => [s.name, { length: s.length, circular: s.topology === 'circular' }]))

  // --- tracks
  const tracks = [
    { id: 'seq', kind: 'sequence', label: 'Sequence', files: { fasta: 'sequence.fa', fai: 'sequence.fa.fai' } },
  ]
  for (const t of recipe.tracks || []) {
    let counts
    const trackFiles = {}
    if (t.from === 'gff3') {
      const r = scan.tracks.get(t.id)
      counts = r.counts
      const bed = gffToBed12(r.features, seqInfo)
      await writeFile(join(work, 'tracks', `${t.id}.bed`), bed.join('\n') + (bed.length ? '\n' : ''))
      trackFiles.gff3 = `tracks/${t.id}.gff3`
      trackFiles.bed = `tracks/${t.id}.bed`
    } else {
      const f = bedFileFor(source, dataDir, t.id)
      counts = await copyBed(f, join(work, 'tracks', `${t.id}.bed`), mapName)
      trackFiles.bed = `tracks/${t.id}.bed`
    }
    const total = [...counts.values()].reduce((a, b) => a + b, 0)
    if (!total) warn(`${recipe.id}: track ${t.id} has no features`)
    tracks.push({
      id: t.id,
      kind: 'features',
      label: t.label || t.id,
      ...(t.description ? { description: t.description } : {}),
      files: trackFiles,
      feature_count: total,
      // Which sequences this track has data on, so a UI can offer only the
      // tracks that apply to the chosen chromosome.
      sequences: Object.fromEntries([...lengths.keys()].filter((n) => counts.has(n)).map((n) => [n, counts.get(n)])),
    })
  }

  // --- leftovers in the recipe that matched nothing are almost always typos
  for (const [label, keys] of [
    ['sequences', recipe.sequences || []],
    ['rename', [...renames.keys()]],
    ['topology', [...topoOverrides.keys()]],
    ['aliases', [...extraAliases.keys()]],
  ])
    for (const k of keys) if (!usedKeys.has(k)) warn(`${recipe.id}: "${label}" names ${k}, which matches no sequence`)

  const genome = {
    format_version: GENOME_FORMAT_VERSION,
    id: recipe.id,
    domain: recipe.domain,
    species: recipe.species,
    assembly_id: recipe.assembly_id,
    name: recipe.name,
    ...(recipe.description ? { description: recipe.description } : {}),
    taxon: { ...taxonFromReport(reportMeta), ...recipe.taxon },
    ...(source.accession || reportMeta['Assembly name']
      ? { assembly: { accession: source.accession, name: source.assembly_name || reportMeta['Assembly name'] } }
      : {}),
    attribution: recipe.attribution || source.attribution,
    provenance: {
      recipe: relative(REPO, recipe._path),
      source: source.type,
      ...(source.accessions ? { accessions: source.accessions } : {}),
      fetched: source.fetched,
      prepared: new Date().toISOString(),
      files: source.files.map((f) => ({ role: f.role, ...(f.url ? { url: f.url } : { path: relative(REPO, f.path) }), sha256: f.sha256 })),
    },
    sequences,
    tracks,
  }
  await writeFile(join(work, 'genome.json'), JSON.stringify(genome, null, 2) + '\n')

  await rm(final, { recursive: true, force: true })
  await rename(work, final)
  log(`${recipe.id}: ${sequences.length} sequences, ${tracks.length - 1} tracks in ${final}`)
  return genome
}

function bedFileFor(source, dataDir, trackId) {
  const f = filesWithRole(source, dataDir, 'bed').find((x) => x.track === trackId)
  if (!f) throw new Error(`${source.recipe}: no BED file recorded for track ${trackId}`)
  return f.abs
}

function taxonFromReport(meta) {
  if (!meta['Organism name']) return undefined
  return {
    name: meta['Organism name'],
    ...(meta.Taxid ? { ncbi_taxid: +meta.Taxid } : {}),
    ...(meta['Infraspecific name'] ? { strain: meta['Infraspecific name'] } : {}),
  }
}

function unique(xs) {
  return [...new Set(xs.filter(Boolean))]
}
