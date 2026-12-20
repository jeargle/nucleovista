// Write a recipe from an NCBI assembly accession, so a user can add a genome
// with one command:  node tools/nvdata.mjs add GCF_000001735.4
//
// The assembly report gives the organism, taxid and assembly name; NCBI
// Taxonomy gives the lineage, from which the domain and the species-level
// name (for the genus-species folder) are read.

import { EUTILS, parseAssemblyReport, resolveAssemblyDir, withKey } from './ncbi.mjs'
import { fetchText } from './io.mjs'

export const ASSEMBLY_RE = /^GC[AF]_\d{9}\.\d+$/

export const DEFAULT_TRACKS = [
  { id: 'genes', label: 'Genes', from: 'gff3', types: ['gene', 'pseudogene'] },
  { id: 'rna', label: 'rRNA and tRNA', from: 'gff3', types: ['rRNA', 'tRNA'] },
]

/**
 * NCBI Taxonomy efetch XML (one taxon) -> { taxid, name, rank, lineage,
 * domain, species }. `species` is the species-rank name, from the taxon
 * itself or its lineage, so strains file under their species.
 */
export function parseTaxonomyXml(xml) {
  const top = xml.slice(0, xml.search(/<LineageEx>|$/))
  const tag = (s, t) => (new RegExp(`<${t}>([^<]*)</${t}>`).exec(s) || [])[1]
  const lineage = (tag(top, 'Lineage') || '').split(/;\s*/).filter(Boolean)
  const name = tag(top, 'ScientificName')
  const rank = tag(top, 'Rank')
  let species = rank === 'species' ? name : undefined
  for (const m of xml.matchAll(/<Taxon>\s*<TaxId>\d+<\/TaxId>\s*<ScientificName>([^<]*)<\/ScientificName>\s*<Rank>species<\/Rank>/g))
    species = species || m[1]
  return { taxid: +tag(top, 'TaxId'), name, rank, lineage, domain: domainOf(lineage), species }
}

export function domainOf(lineage) {
  if (lineage.includes('Bacteria')) return 'bacteria'
  if (lineage.includes('Archaea')) return 'archaea'
  if (lineage.includes('Eukaryota')) return 'eukarya'
  if (lineage[0] === 'Viruses') return 'viruses'
  return 'other'
}

export function slug(s) {
  return s.toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-+|-+$/g, '')
}

/**
 * Build (but don't write) a recipe for an assembly accession.
 * @param {string} accession  e.g. GCF_000001735.4
 * @param {object} opts
 * @param {string} [opts.id]  assembly id; default: the assembly name, slugged
 */
export async function recipeForAssembly(accession, { id, getText = fetchText } = {}) {
  const asm = await resolveAssemblyDir(accession, { getText })
  const report = parseAssemblyReport(await getText(`${asm.url}/${asm.prefix}_assembly_report.txt`))
  const meta = report.meta
  const taxid = meta.Taxid
  if (!taxid) throw new Error(`${accession}: the assembly report has no taxid`)
  const tax = parseTaxonomyXml(await getText(withKey(`${EUTILS}/efetch.fcgi?db=taxonomy&id=${taxid}&retmode=xml`)))
  const organism = (meta['Organism name'] || tax.name).replace(/\s*\([^)]*\)\s*$/, '')
  const taxon = {
    domain: tax.domain,
    name: organism,
    ncbi_taxid: +taxid,
    // Strains and isolates file under their species.
    ...(tax.species && tax.species !== organism ? { folder: slug(tax.species) } : {}),
  }
  return {
    id: id || slug(asm.assemblyName),
    name: `${organism} (${asm.assemblyName})`,
    taxon,
    source: { type: 'ncbi-assembly', accession },
    tracks: DEFAULT_TRACKS,
  }
}
