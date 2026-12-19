// Tests for the data tools in tools/ (fetch, prepare, catalog). Everything
// here runs offline: network code is exercised through stand-ins.

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { faiText, normalizeFasta } from '../tools/lib/fasta.mjs'
import { gffToBed12, scanGff3, unwrapOrigin } from '../tools/lib/gff3.mjs'
import {
  assemblyParentUrl,
  parseAssemblyReport,
  parseMd5Checksums,
  resolveAssemblyDir,
  sequenceInfo,
} from '../tools/lib/ncbi.mjs'
import { loadRecipe, speciesFolder, validateRecipe } from '../tools/lib/recipe.mjs'
import { prepareRecipe } from '../tools/lib/prepare.mjs'
import { buildCatalog } from '../tools/lib/catalog.mjs'
import { domainOf, parseTaxonomyXml, recipeForAssembly } from '../tools/lib/new-recipe.mjs'

const quiet = { log: () => {}, warn: () => {} }

async function tmp() {
  return mkdtemp(join(tmpdir(), 'nvdata-'))
}

test('assembly accessions map to their NCBI FTP folder', async () => {
  assert.equal(
    assemblyParentUrl('GCF_000005845.2'),
    'https://ftp.ncbi.nlm.nih.gov/genomes/all/GCF/000/005/845',
  )
  assert.throws(() => assemblyParentUrl('NC_012920.1'))
  const listing = '<a href="GCF_000005845.1_ASM584v1/">x</a> <a href="GCF_000005845.2_ASM584v2/">y</a>'
  const asm = await resolveAssemblyDir('GCF_000005845.2', { getText: async () => listing })
  assert.equal(asm.prefix, 'GCF_000005845.2_ASM584v2')
  assert.equal(asm.assemblyName, 'ASM584v2')
  await assert.rejects(resolveAssemblyDir('GCF_000005845.3', { getText: async () => listing }))
})

test('md5checksums.txt and assembly reports parse', () => {
  const md5 = parseMd5Checksums('412317ea727482fc007c07d2d01c09ba  ./GCF_1_x_assembly_report.txt\n')
  assert.equal(md5.get('GCF_1_x_assembly_report.txt'), '412317ea727482fc007c07d2d01c09ba')

  const report = [
    '# Assembly name:  R64',
    '# Organism name:  Saccharomyces cerevisiae S288C (baker\'s yeast)',
    '# Taxid:          559292',
    '#',
    '# Sequence-Name\tSequence-Role\tAssigned-Molecule\tAssigned-Molecule-Location/Type\tGenBank-Accn\tRelationship\tRefSeq-Accn\tAssembly-Unit\tSequence-Length\tUCSC-style-name',
    'I\tassembled-molecule\tI\tChromosome\tBK006935.2\t=\tNC_001133.9\tPrimary Assembly\t230218\tchrI',
    'MT\tassembled-molecule\tMT\tMitochondrion\tAJ011856.1\t<>\tNC_001224.1\tnon-nuclear\t85779\tna',
  ].join('\n')
  const { meta, sequences } = parseAssemblyReport(report)
  assert.equal(meta['Assembly name'], 'R64')
  assert.equal(meta.Taxid, '559292')
  assert.equal(sequences.length, 2)
  assert.deepEqual(sequenceInfo(sequences[1]), {
    refseq: 'NC_001224.1',
    genbank: 'AJ011856.1',
    ucsc: undefined,
    sequenceName: 'MT',
    role: 'mitochondrion',
    molecule: 'MT',
    sequenceRole: 'assembled-molecule',
    length: 85779,
  })
})

test('recipes are validated, and every committed recipe is valid', async () => {
  assert.throws(
    () => validateRecipe({ id: 'Bad Id', name: 'x', source: { type: 'ncbi-assembly', accession: 'GCF_1' }, tracks: [{ id: 'seq', from: 'gff3' }] }),
    (err) => /taxon\.domain/.test(err.message) && /id:/.test(err.message) && /accession/.test(err.message) && /reserved/.test(err.message) && /types/.test(err.message),
  )
  assert.throws(() => validateRecipe({ id: 'a', name: 'a', source: { type: 'local', fasta: 'x' }, topology: { c: 'round' } }), /topology\.c/)
  assert.throws(() => validateRecipe({ id: 'a', name: 'a', source: { type: 'local', fasta: 'x' }, taxon: { domain: 'plants', name: 'X y' } }), /taxon\.domain/)
  // Recipes sit at recipes/<domain>/<genus-species>/<id>.json, matching their genome's folder.
  const dir = new URL('../recipes/', import.meta.url).pathname
  const files = (await readdir(dir, { recursive: true })).filter((f) => f.endsWith('.json'))
  assert.ok(files.length >= 5)
  for (const f of files) {
    const r = await loadRecipe(join(dir, f))
    assert.equal(`${r.id}.json`, f, `${f}: should be at recipes/${r.id}.json`)
  }
})

test('genomes are filed by domain and genus-species', () => {
  assert.equal(speciesFolder({ domain: 'eukarya', name: 'Homo sapiens' }), 'homo-sapiens')
  assert.equal(speciesFolder({ domain: 'bacteria', name: 'Escherichia coli str. K-12 substr. MG1655' }), 'escherichia-coli')
  assert.equal(speciesFolder({ domain: 'bacteria', name: '[Clostridium] difficile' }), 'clostridium-difficile')
  assert.equal(speciesFolder({ domain: 'viruses', name: 'Escherichia virus T4' }), 'escherichia-virus-t4')
  assert.equal(speciesFolder({ domain: 'other', name: 'whatever', folder: 'Synthetic' }), 'synthetic')
  const r = { id: 'grch38', name: 'x', taxon: { domain: 'eukarya', name: 'Homo sapiens' }, source: { type: 'local', fasta: 'x' } }
  validateRecipe(r)
  assert.equal(r.id, 'eukarya/homo-sapiens/grch38')
  assert.equal(r.assembly_id, 'grch38')
  validateRecipe(r) // a second call leaves the key alone
  assert.equal(r.id, 'eukarya/homo-sapiens/grch38')
})

test('normalizeFasta renames, subsets, rewraps and indexes in one pass', async () => {
  const dir = await tmp()
  try {
    // One gzipped, unwrapped input and one plain, ragged input.
    await writeFile(join(dir, 'a.fa.gz'), gzipSync('>NC_1.1 first one\n' + 'ACGT'.repeat(40) + '\n>NC_2.1\nacgtn\n'))
    await writeFile(join(dir, 'b.fa'), '>NC_3.1 third\nAC\nGTAC\n\nG\n')
    const rename = { 'NC_1.1': 'chr1', 'NC_3.1': 'chr3' }
    const seqs = await normalizeFasta([join(dir, 'a.fa.gz'), join(dir, 'b.fa')], join(dir, 'out.fa'), {
      mapName: (n) => rename[n] ?? null,
    })
    const out = await readFile(join(dir, 'out.fa'), 'utf8')
    const lines = out.split('\n')
    assert.equal(lines[0], '>chr1 first one')
    assert.equal(lines[1].length, 60)
    assert.equal(lines[3].length, 40)
    assert.equal(lines[4], '>chr3 third')
    assert.equal(lines[5], 'ACGTACG')
    assert.ok(!out.includes('acgtn'), 'NC_2.1 is left out')
    assert.deepEqual(seqs.map((s) => [s.name, s.original, s.length]), [['chr1', 'NC_1.1', 160], ['chr3', 'NC_3.1', 7]])
    // The index must point at the first base of each sequence.
    for (const s of seqs) assert.equal(out.slice(s.offset, s.offset + 4), 'ACGT')
    assert.match(faiText(seqs), /^chr1\t160\t16\t60\t61\nchr3\t7\t\d+\t60\t61\n$/)
    // MD5 of uppercased bases, independent of name and line width.
    assert.equal(seqs[1].md5, createHash('md5').update('ACGTACG').digest('hex'))
    const again = await normalizeFasta([join(dir, 'b.fa')], join(dir, 'out2.fa'), { mapName: () => 'other', width: 3 })
    assert.equal(again[0].md5, seqs[1].md5)
  } finally {
    await rm(dir, { recursive: true })
  }
})

// GFF3 lines -> features as scanGff3 returns them, via a temporary file.
async function featuresFrom(gff, track, mapName) {
  const dir = await tmp()
  try {
    await writeFile(join(dir, 'a.gff3'), gff.map((r) => r.join('\t')).join('\n') + '\n')
    const res = await scanGff3([join(dir, 'a.gff3')], { tracks: [track], mapName })
    return { ...res, features: res.tracks.get(track.id).features, counts: res.tracks.get(track.id).counts }
  } finally {
    await rm(dir, { recursive: true })
  }
}

test('gene models become BED12: exons as blocks, CDS as the thick part', async () => {
  const gff = [
    ['s1', 'x', 'region', '1', '10000', '.', '+', '.', 'ID=s1;Is_circular=true;genome=chromosome'],
    // bacterial gene: gene -> CDS
    ['s1', 'x', 'gene', '101', '400', '.', '+', '.', 'ID=g1;gene=rplB'],
    ['s1', 'x', 'CDS', '101', '400', '.', '+', '0', 'ID=c1;Parent=g1;product=50S ribosomal protein L2'],
    // eukaryotic gene: gene -> mRNA -> exon, CDS
    ['s1', 'x', 'gene', '1001', '2000', '.', '-', '.', 'ID=g2;Name=FOO'],
    ['s1', 'x', 'mRNA', '1001', '2000', '.', '-', '.', 'ID=m2;Parent=g2'],
    ['s1', 'x', 'exon', '1001', '1200', '.', '-', '.', 'ID=e1;Parent=m2'],
    ['s1', 'x', 'exon', '1801', '2000', '.', '-', '.', 'ID=e2;Parent=m2'],
    ['s1', 'x', 'CDS', '1101', '1200', '.', '-', '0', 'ID=cds2;Parent=m2'],
    ['s1', 'x', 'CDS', '1801', '1900', '.', '-', '0', 'ID=cds2;Parent=m2'],
    // not selected, and its child isn't either
    ['s1', 'x', 'repeat_region', '3001', '3100', '.', '+', '.', 'ID=r1'],
    ['s2', 'x', 'gene', '1', '50', '.', '+', '.', 'ID=g3'],
  ]
  const { features, counts, regions } = await featuresFrom(gff, { id: 'genes', from: 'gff3', types: ['gene'] }, (n) =>
    n === 's2' ? null : 'chrA',
  )
  assert.deepEqual(regions.get('s1'), { circular: true, genome: 'chromosome' })
  assert.deepEqual([...counts], [['chrA', 2]])
  assert.deepEqual(gffToBed12(features), [
    'chrA\t100\t400\trplB\t0\t+\t100\t400\t0\t1\t300,\t0,',
    'chrA\t1000\t2000\tFOO\t0\t-\t1100\t1900\t0\t2\t200,200,\t0,800,',
  ])
})

test('a track filter can pick features by attribute', async () => {
  const gff = [
    ['s1', 'x', 'CDS', '1', '30', '.', '+', '0', 'ID=c1;product=50S ribosomal protein L2'],
    ['s1', 'x', 'CDS', '41', '70', '.', '+', '0', 'ID=c2;product=DNA polymerase'],
    ['s1', 'x', 'tRNA', '81', '150', '.', '+', '.', 'ID=t1;product=tRNA-Leu'],
  ]
  const track = { id: 't', from: 'gff3', types: ['CDS', 'tRNA'], match: { product: 'ribosom|^tRNA-' } }
  const { features } = await featuresFrom(gff, track)
  assert.deepEqual(features.map((f) => f.key), ['0:c1', '0:t1'])
})

test('features across the origin of a circular sequence split into two BED lines', async () => {
  const info = new Map([['m', { length: 1000, circular: true }]])
  // GFF3 style: end past the sequence length.
  const past = await featuresFrom([['m', 'x', 'D_loop', '901', '1100', '.', '+', '.', 'ID=d;Name=ctl']], {
    id: 'c',
    from: 'gff3',
    types: ['D_loop'],
  })
  const expected = [
    'm\t0\t100\tctl_part2\t0\t+\t0\t0\t0\t1\t100,\t0,',
    'm\t900\t1000\tctl_part1\t0\t+\t900\t900\t0\t1\t100,\t0,',
  ]
  assert.deepEqual(gffToBed12(past.features, info), expected)
  // NCBI style: the same feature as two lines with one ID, at both ends.
  const wrapped = await featuresFrom(
    [
      ['m', 'x', 'D_loop', '901', '1000', '.', '+', '.', 'ID=d;Name=ctl'],
      ['m', 'x', 'D_loop', '1', '100', '.', '+', '.', 'ID=d;Name=ctl'],
    ],
    { id: 'c', from: 'gff3', types: ['D_loop'] },
  )
  assert.deepEqual([...wrapped.counts], [['m', 1]], 'one feature, though it has two lines')
  assert.deepEqual(gffToBed12(wrapped.features, info), expected)
  assert.deepEqual(unwrapOrigin([[0, 100], [900, 1000]], 1000), [[900, 1000], [1000, 1100]])
  assert.deepEqual(unwrapOrigin([[0, 100], [500, 600]], 1000), [[0, 100], [500, 600]])
})

test('prepare turns the example data into the organised layout', async () => {
  const dataDir = await tmp()
  try {
    const recipe = await loadRecipe(new URL('../recipes/other/synthetic/fakegenome.json', import.meta.url).pathname)
    const genome = await prepareRecipe(recipe, { dataDir, ...quiet })
    const dir = join(dataDir, 'genomes', 'other', 'synthetic', 'fakegenome')
    assert.equal(genome.id, 'other/synthetic/fakegenome')
    const ex = new URL('../data/examples/', import.meta.url).pathname

    // The example FASTA is already normalised, so it comes through unchanged.
    assert.equal(await readFile(join(dir, 'sequence.fa'), 'utf8'), await readFile(join(ex, 'fakegenome.fa'), 'utf8'))
    assert.equal(await readFile(join(dir, 'sequence.fa.fai'), 'utf8'), await readFile(join(ex, 'fakegenome.fa.fai'), 'utf8'))

    assert.deepEqual(
      genome.sequences.map((s) => [s.name, s.length, s.topology, s.topology_source]),
      [
        ['chrI', 60000, 'linear', 'default'],
        ['chrII', 40000, 'linear', 'default'],
        ['chrM', 16000, 'circular', 'gff3'],
      ],
    )
    assert.deepEqual(genome.sequences[2].aliases, ['MT'])
    assert.deepEqual(genome.tracks.map((t) => t.id), ['seq', 'genes', 'rna', 'control', 'genes-bed'])

    // genes + rna + control from the GFF3 are the transcripts generate.js
    // wrote to the example BED (which has '.' for the control region strand).
    const ours = []
    for (const t of ['genes', 'rna', 'control']) ours.push(...(await readFile(join(dir, 'tracks', `${t}.bed`), 'utf8')).trim().split('\n'))
    const theirs = (await readFile(join(ex, 'fakegenome.genes.bed'), 'utf8'))
      .trim()
      .split('\n')
      .filter((l) => !l.startsWith('track'))
      .map((l) => (l.includes('control_region') ? l.replace('\t.\t', '\t+\t') : l))
    assert.deepEqual(ours.sort(), theirs.sort())

    const genes = genome.tracks.find((t) => t.id === 'genes')
    assert.deepEqual(genes.files, { gff3: 'tracks/genes.gff3', bed: 'tracks/genes.bed' })
    assert.equal(genes.feature_count, 36)
    assert.deepEqual(Object.keys(genes.sequences), ['chrI', 'chrII', 'chrM'])
    assert.deepEqual(Object.keys(genome.tracks.find((t) => t.id === 'control').sequences), ['chrM'])

    const catalog = await buildCatalog(dataDir, quiet)
    assert.equal(catalog.genomes.length, 1)
    assert.equal(catalog.genomes[0].manifest, 'other/synthetic/fakegenome/genome.json')
    assert.equal(catalog.genomes[0].domain, 'other')
    assert.deepEqual(catalog.genomes[0].tracks.find((t) => t.id === 'control').sequences, ['chrM'])
  } finally {
    await rm(dataDir, { recursive: true })
  }
})

test('prepare: recipe topology wins, organelles without one are flagged, typos are reported', async () => {
  const dataDir = await tmp()
  try {
    await writeFile(join(dataDir, 'x.fa'), '>NC_9.1 plasmid pX\nACGT\n>NC_8.1 mitochondrion\nACGT\n')
    await writeFile(
      join(dataDir, 'x.gff3'),
      'NC_9.1\tx\tregion\t1\t4\t.\t+\t.\tID=a;genome=plasmid\nNC_8.1\tx\tregion\t1\t4\t.\t+\t.\tID=b;genome=mitochondrion\n',
    )
    const recipe = {
      id: 'x',
      name: 'x',
      taxon: { domain: 'bacteria', name: 'Testus example' },
      source: { type: 'local', fasta: 'x.fa', gff3: 'x.gff3' },
      topology: { 'NC_9.1': 'circular', chrQ: 'linear' },
      _path: join(dataDir, 'x.json'),
      _dir: dataDir,
    }
    validateRecipe(recipe)
    const warnings = []
    const g = await prepareRecipe(recipe, { dataDir, log: () => {}, warn: (m) => warnings.push(m) })
    assert.deepEqual(g.sequences.map((s) => [s.name, s.topology, s.topology_source, s.role]), [
      ['NC_9.1', 'circular', 'recipe', 'plasmid'],
      ['NC_8.1', 'linear', 'default', 'mitochondrion'],
    ])
    assert.equal(warnings.length, 2)
    assert.match(warnings[0], /NC_8\.1 is a mitochondrion but no input says whether it is circular/)
    assert.match(warnings[1], /"topology" names chrQ/)
  } finally {
    await rm(dataDir, { recursive: true })
  }
})

test('a recipe can be written from an assembly accession', async () => {
  const taxXml = (id, name, rank, lineage, ex = '') =>
    `<TaxaSet><Taxon><TaxId>${id}</TaxId><ScientificName>${name}</ScientificName><Rank>${rank}</Rank>` +
    `<Lineage>${lineage}</Lineage><LineageEx>${ex}</LineageEx></Taxon></TaxaSet>`
  const ecoliTax = taxXml(
    511145,
    'Escherichia coli str. K-12 substr. MG1655',
    'strain',
    'cellular organisms; Bacteria; Pseudomonadati; Pseudomonadota; Gammaproteobacteria; Enterobacterales; Enterobacteriaceae; Escherichia',
    '<Taxon>\n <TaxId>562</TaxId>\n <ScientificName>Escherichia coli</ScientificName>\n <Rank>species</Rank>\n</Taxon>',
  )
  const t = parseTaxonomyXml(ecoliTax)
  assert.equal(t.domain, 'bacteria')
  assert.equal(t.species, 'Escherichia coli')
  assert.equal(domainOf(['Viruses', 'Duplodnaviria']), 'viruses')
  assert.equal(domainOf(['cellular organisms', 'Archaea']), 'archaea')
  assert.equal(domainOf(['other entries']), 'other')

  const pages = {
    'https://ftp.ncbi.nlm.nih.gov/genomes/all/GCF/000/001/735/': '<a href="GCF_000001735.4_TAIR10.1/">',
    'https://ftp.ncbi.nlm.nih.gov/genomes/all/GCF/000/001/735/GCF_000001735.4_TAIR10.1/GCF_000001735.4_TAIR10.1_assembly_report.txt':
      '# Assembly name:  TAIR10.1\n# Organism name:  Arabidopsis thaliana (thale cress)\n# Taxid:          3702\n',
  }
  const getText = async (url) => {
    if (url.includes('db=taxonomy&id=3702'))
      return taxXml(3702, 'Arabidopsis thaliana', 'species', 'cellular organisms; Eukaryota; Viridiplantae; Brassicales; Arabidopsis')
    if (!(url in pages)) throw new Error(`unexpected ${url}`)
    return pages[url]
  }
  const r = await recipeForAssembly('GCF_000001735.4', { getText })
  assert.equal(r.id, 'tair10.1')
  assert.equal(r.name, 'Arabidopsis thaliana (TAIR10.1)')
  assert.deepEqual(r.taxon, { domain: 'eukarya', name: 'Arabidopsis thaliana', ncbi_taxid: 3702 })
  assert.deepEqual(r.tracks.map((x) => x.id), ['genes', 'rna'])
  validateRecipe(r)
  assert.equal(r.id, 'eukarya/arabidopsis-thaliana/tair10.1')
})
