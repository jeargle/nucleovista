// NCBI helpers: the genomes FTP site (served over HTTPS) for whole
// assemblies, and E-utilities for single nucleotide records.
//
// Rate limits: E-utilities allows 3 requests per second without an API key
// and 10 with one. Set NCBI_API_KEY in the environment to use a key; it is
// never written to any file.

import { fetchText } from './io.mjs'

export const FTP = 'https://ftp.ncbi.nlm.nih.gov/genomes/all'
export const EUTILS = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils'
// E-utilities can't produce GFF3; the sequence viewer's GFF3 report is what
// NCBI's own "Send to > File > GFF3" uses.
export const SVIEWER = 'https://www.ncbi.nlm.nih.gov/sviewer/viewer.fcgi'

export const NCBI_ATTRIBUTION =
  'NCBI RefSeq/GenBank. See https://www.ncbi.nlm.nih.gov/home/about/policies/'

/** GCF_000005845.2 -> https://.../genomes/all/GCF/000/005/845 */
export function assemblyParentUrl(accession) {
  const m = /^(GC[AF])_(\d{3})(\d{3})(\d{3})\.\d+$/.exec(accession)
  if (!m) throw new Error(`not an assembly accession: ${accession}`)
  return `${FTP}/${m[1]}/${m[2]}/${m[3]}/${m[4]}`
}

/**
 * Find the assembly's folder (named <accession>_<assembly name>) in the FTP
 * directory listing. Returns { url, prefix, assemblyName }.
 */
export async function resolveAssemblyDir(accession, { getText = fetchText } = {}) {
  const parent = assemblyParentUrl(accession)
  const listing = await getText(parent + '/')
  const re = new RegExp(`href="(${accession.replace('.', '\\.')}_[^"/]+)/?"`)
  const m = re.exec(listing)
  if (!m) throw new Error(`${accession}: no folder under ${parent}/ (suppressed or wrong version?)`)
  const prefix = m[1]
  return { url: `${parent}/${prefix}`, prefix, assemblyName: prefix.slice(accession.length + 1) }
}

/** The standard files of an assembly folder, by role. */
export function assemblyFiles(prefix, { genbank = false } = {}) {
  const files = [
    { role: 'assembly_report', name: `${prefix}_assembly_report.txt` },
    { role: 'fasta', name: `${prefix}_genomic.fna.gz` },
    { role: 'gff3', name: `${prefix}_genomic.gff.gz` },
  ]
  if (genbank) files.push({ role: 'genbank', name: `${prefix}_genomic.gbff.gz` })
  return files
}

/** md5checksums.txt -> Map of file name -> md5 hex. */
export function parseMd5Checksums(text) {
  const out = new Map()
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-f]{32})\s+\.?\/?(.+)$/.exec(line.trim())
    if (m) out.set(m[2], m[1])
  }
  return out
}

/**
 * *_assembly_report.txt -> { meta, sequences }.
 *   meta: the "# Key: value" header lines (Assembly name, Organism name, Taxid, ...)
 *   sequences: one object per row, keys from the "# Sequence-Name ..." header.
 */
export function parseAssemblyReport(text) {
  const meta = {}
  let columns = null
  const sequences = []
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue
    if (line.startsWith('#')) {
      const body = line.replace(/^#\s*/, '')
      if (body.startsWith('Sequence-Name\t')) columns = body.split('\t')
      else {
        const m = /^([^:]+):\s+(.*)$/.exec(body)
        if (m && !columns) meta[m[1].trim()] = m[2].trim()
      }
      continue
    }
    if (!columns) continue
    const c = line.split('\t')
    const row = {}
    columns.forEach((k, i) => (row[k] = c[i]))
    sequences.push(row)
  }
  return { meta, sequences }
}

/**
 * Normalised sequence info from one assembly report row.
 * 'na' values are dropped.
 */
export function sequenceInfo(row) {
  const v = (k) => (row[k] && row[k] !== 'na' ? row[k] : undefined)
  return {
    refseq: v('RefSeq-Accn'),
    genbank: v('GenBank-Accn'),
    ucsc: v('UCSC-style-name'),
    sequenceName: v('Sequence-Name'),
    role: v('Assigned-Molecule-Location/Type')?.toLowerCase(),
    molecule: v('Assigned-Molecule'),
    sequenceRole: v('Sequence-Role'),
    length: row['Sequence-Length'] ? +row['Sequence-Length'] : undefined,
  }
}

function keyParam() {
  return process.env.NCBI_API_KEY ? `&api_key=${encodeURIComponent(process.env.NCBI_API_KEY)}` : ''
}

/** URLs for one nucleotide record (FASTA, GenBank flat file, GFF3). */
export function nuccoreUrls(accession) {
  const id = encodeURIComponent(accession)
  return {
    fasta: `${EUTILS}/efetch.fcgi?db=nuccore&id=${id}&rettype=fasta&retmode=text`,
    genbank: `${EUTILS}/efetch.fcgi?db=nuccore&id=${id}&rettype=gb&retmode=text`,
    gff3: `${SVIEWER}?db=nuccore&report=gff3&retmode=text&id=${id}`,
  }
}

/** URL with the API key appended (for requests only, never recorded). */
export function withKey(url) {
  return url.startsWith(EUTILS) ? url + keyParam() : url
}
