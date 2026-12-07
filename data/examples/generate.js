#!/usr/bin/env node
// Generate the synthetic example data in this folder.
//
// Everything here is FAKE: random sequence with planted gene models. It is
// meant for developing and testing nucleovista, not for biology.
//
// Usage:
//   node data/examples/generate.js          write the files next to this script
//   node data/examples/generate.js --check  regenerate in memory and fail if the
//                                           committed files differ
//
// No dependencies. Output is fully determined by SEED, so the same script
// always produces byte-identical files.

'use strict';

const fs = require('fs');
const path = require('path');

const SEED = 20261206;
const OUT_DIR = __dirname;
const PREFIX = 'fakegenome';
const FASTA_LINE = 60;

// The fictional assembly: two linear nuclear chromosomes and one circular,
// mitochondrion-like sequence.
const SEQUENCES = [
  { name: 'chrI', length: 60000, circular: false, kind: 'nuclear' },
  { name: 'chrII', length: 40000, circular: false, kind: 'nuclear' },
  { name: 'chrM', length: 16000, circular: true, kind: 'mito' },
];

// ---------------------------------------------------------------- random ---

// mulberry32: small, fast, seedable PRNG. Returns floats in [0, 1).
function makeRng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = makeRng(SEED);
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1)); // inclusive
const pick = (arr) => arr[Math.floor(rng() * arr.length)];

// Random base with a given GC fraction.
function randBase(gc) {
  const r = rng();
  if (r < gc) return r < gc / 2 ? 'G' : 'C';
  return r < gc + (1 - gc) / 2 ? 'A' : 'T';
}

function randSeq(n, gc) {
  let s = '';
  for (let i = 0; i < n; i++) s += randBase(gc);
  return s;
}

// ------------------------------------------------------------- sequence ---

const STOPS = new Set(['TAA', 'TAG', 'TGA']);
const COMPLEMENT = { A: 'T', C: 'G', G: 'C', T: 'A', N: 'N' };

function revcomp(s) {
  let r = '';
  for (let i = s.length - 1; i >= 0; i--) r += COMPLEMENT[s[i]];
  return r;
}

function randSenseCodon(gc) {
  for (;;) {
    const c = randBase(gc) + randBase(gc) + randBase(gc);
    if (!STOPS.has(c)) return c;
  }
}

// ATG + sense codons + stop, using the standard genetic code (table 1).
function randCds(nCodons, gc) {
  let s = 'ATG';
  for (let i = 0; i < nCodons - 2; i++) s += randSenseCodon(gc);
  return s + pick(['TAA', 'TAG', 'TGA']);
}

// Background GC drifts slowly along each chromosome so coarse summary tiles
// have something to show.
function backgroundGc(pos, length) {
  return 0.4 + 0.12 * Math.sin((2 * Math.PI * pos) / Math.max(length / 2, 1));
}

function makeBackground(length) {
  const out = new Array(length);
  for (let i = 0; i < length; i++) out[i] = randBase(backgroundGc(i, length));
  return out;
}

function paste(seqArr, start0, s) {
  for (let i = 0; i < s.length; i++) seqArr[(start0 + i) % seqArr.length] = s[i];
}

// ---------------------------------------------------------- gene models ---
//
// A gene is { id, name, biotype, seqid, strand, transcripts: [ { id, exons,
// cds } ] } with 1-based inclusive coordinates. exons and cds are lists of
// [start, end] in ascending genomic order.

let geneCounter = 0;
const nextGeneNumber = () => ++geneCounter;

// Build a multi-exon protein-coding gene whose plus-strand footprint starts at
// genomic position `start` (1-based). Returns { gene, seq } where seq is the
// genomic sequence on the plus strand.
function buildCodingGene(seqid, start, strand, opts) {
  const utr5 = randSeq(randInt(20, 80), 0.45);
  const utr3 = randSeq(randInt(40, 160), 0.38);
  const cds = randCds(randInt(opts.minCodons, opts.maxCodons), 0.5);
  const mrna = utr5 + cds + utr3;
  // Keep exons at least ~100 bp so the cut placement below always succeeds.
  const nExons = Math.min(randInt(opts.minExons, opts.maxExons), Math.floor(mrna.length / 150));

  // Cut the mRNA into nExons pieces of reasonable size.
  const cuts = new Set();
  while (cuts.size < nExons - 1) {
    const c = randInt(60, mrna.length - 60);
    if ([...cuts].every((x) => Math.abs(x - c) > 60)) cuts.add(c);
  }
  const bounds = [0, ...[...cuts].sort((a, b) => a - b), mrna.length];
  const pieces = [];
  for (let i = 0; i < bounds.length - 1; i++) pieces.push(mrna.slice(bounds[i], bounds[i + 1]));

  // Transcript-oriented sequence with GT..AG introns.
  let tx = '';
  const txExons = []; // 0-based [start, end) in transcript orientation
  pieces.forEach((p, i) => {
    if (i > 0) tx += 'GT' + randSeq(randInt(80, 600) - 4, 0.33) + 'AG';
    txExons.push([tx.length, tx.length + p.length]);
    tx += p;
  });

  // mRNA coordinate -> transcript-orientation genomic offset.
  const mrnaToTx = (m) => {
    let acc = 0;
    for (const [a, b] of txExons) {
      if (m < acc + (b - a)) return a + (m - acc);
      acc += b - a;
    }
    throw new Error('mRNA offset out of range');
  };
  const cdsStartTx = mrnaToTx(utr5.length);
  const cdsEndTx = mrnaToTx(utr5.length + cds.length - 1) + 1;

  // CDS segments per exon, in transcript orientation.
  const txCds = [];
  for (const [a, b] of txExons) {
    const s = Math.max(a, cdsStartTx);
    const e = Math.min(b, cdsEndTx);
    if (s < e) txCds.push([s, e]);
  }

  // Map transcript-orientation offsets to genomic 1-based coordinates.
  const L = tx.length;
  const toGenomic = ([a, b]) =>
    strand === '+' ? [start + a, start + b - 1] : [start + (L - b), start + (L - a) - 1];
  const exons = txExons.map(toGenomic).sort((x, y) => x[0] - y[0]);
  const cdsSegs = txCds.map(toGenomic).sort((x, y) => x[0] - y[0]);

  const n = nextGeneNumber();
  const id = opts.idPrefix + String(n).padStart(4, '0');
  return {
    seq: strand === '+' ? tx : revcomp(tx),
    gene: {
      id,
      name: opts.namePrefix + String(n).padStart(3, '0'),
      biotype: 'protein_coding',
      seqid,
      strand,
      transcripts: [{ id: id + '.1', type: 'mRNA', exons, cds: cdsSegs }],
    },
  };
}

// Single-exon non-coding RNA gene (tRNA or rRNA).
function buildRnaGene(seqid, start, strand, biotype, length, opts) {
  const s = randSeq(length, biotype === 'tRNA' ? 0.55 : 0.48);
  const n = nextGeneNumber();
  const id = opts.idPrefix + String(n).padStart(4, '0');
  return {
    seq: strand === '+' ? s : revcomp(s),
    gene: {
      id,
      name: opts.namePrefix + String(n).padStart(3, '0'),
      biotype,
      seqid,
      strand,
      transcripts: [{ id: id + '.1', type: biotype, exons: [[start, start + length - 1]], cds: [] }],
    },
  };
}

// Single-exon, intronless coding gene (mitochondrion-like).
function buildMitoCodingGene(seqid, start, strand, nCodons, opts) {
  const cds = randCds(nCodons, 0.44);
  const n = nextGeneNumber();
  const id = opts.idPrefix + String(n).padStart(4, '0');
  const span = [start, start + cds.length - 1];
  return {
    seq: strand === '+' ? cds : revcomp(cds),
    gene: {
      id,
      name: opts.namePrefix + String(n).padStart(3, '0'),
      biotype: 'protein_coding',
      seqid,
      strand,
      transcripts: [{ id: id + '.1', type: 'mRNA', exons: [span], cds: [span] }],
    },
  };
}

function populateNuclear(seq) {
  const bases = makeBackground(seq.length);
  const genes = [];
  const opts = {
    idPrefix: 'FAKEG',
    namePrefix: 'fkg',
    minExons: 1,
    maxExons: 6,
    minCodons: 80,
    maxCodons: 500,
  };
  let pos = randInt(500, 2000);
  while (true) {
    const strand = rng() < 0.5 ? '+' : '-';
    const r = rng();
    let built;
    if (r < 0.1) built = buildRnaGene(seq.name, pos, strand, 'tRNA', randInt(71, 90), opts);
    else if (r < 0.13) built = buildRnaGene(seq.name, pos, strand, 'rRNA', randInt(1500, 2000), opts);
    else built = buildCodingGene(seq.name, pos, strand, opts);
    if (pos + built.seq.length + 500 > seq.length) break;
    paste(bases, pos - 1, built.seq);
    genes.push(built.gene);
    pos += built.seq.length + randInt(300, 3000);
  }
  return { bases: bases.join(''), genes };
}

// A compact mitochondrion-like layout: 13 coding genes, 2 rRNAs and 22 tRNAs
// on both strands with short spacers, plus a non-coding control region that
// crosses the origin (position 1) to exercise circular-coordinate handling.
function populateMito(seq) {
  const bases = makeBackground(seq.length);
  const genes = [];
  const opts = { idPrefix: 'FAKEMT', namePrefix: 'fmt' };

  const CONTROL_LEN = 900;
  const controlStart = seq.length - 500 + 1; // runs 500 bp before the origin, 400 after
  const layout = [];
  for (let i = 0; i < 13; i++) layout.push({ kind: 'cds', codons: randInt(70, 600) });
  layout.splice(1, 0, { kind: 'rRNA', len: randInt(900, 1000) });
  layout.splice(3, 0, { kind: 'rRNA', len: randInt(1500, 1650) });
  // Sprinkle 22 tRNAs between the other genes.
  for (let i = 0; i < 22; i++) layout.splice(randInt(0, layout.length), 0, { kind: 'tRNA', len: randInt(66, 74) });

  // Scale spacers so everything fits between the end of the control region
  // and its start on the next lap.
  const usable = seq.length - CONTROL_LEN;
  const geneLen = (g) => (g.kind === 'cds' ? g.codons * 3 : g.len);
  let total = layout.reduce((a, g) => a + geneLen(g), 0);
  while (total > usable - layout.length * 2) {
    const big = layout.filter((g) => g.kind === 'cds').sort((a, b) => b.codons - a.codons)[0];
    big.codons -= 10;
    total -= 30;
  }
  const spare = usable - total;
  const gaps = layout.map(() => rng() + 0.2);
  const gapSum = gaps.reduce((a, b) => a + b, 0);
  const gapLens = gaps.map((g) => Math.floor((g / gapSum) * spare));

  let pos = CONTROL_LEN - 500 + 1; // first base after the control region
  layout.forEach((g, i) => {
    pos += gapLens[i];
    const strand = rng() < 0.75 ? '+' : '-';
    const built =
      g.kind === 'cds'
        ? buildMitoCodingGene(seq.name, pos, strand, g.codons, opts)
        : buildRnaGene(seq.name, pos, strand, g.kind, g.len, opts);
    paste(bases, pos - 1, built.seq);
    genes.push(built.gene);
    pos += built.seq.length;
  });
  if (pos > controlStart) throw new Error('mito layout overflowed into control region');

  const region = {
    id: 'FAKEMT_CTRL',
    seqid: seq.name,
    start: controlStart,
    end: controlStart + CONTROL_LEN - 1, // > sequence length: wraps past the origin
  };
  return { bases: bases.join(''), genes, region };
}

// --------------------------------------------------------------- writers ---

function fasta(records) {
  let out = '';
  for (const r of records) {
    out += `>${r.name} ${r.description}\n`;
    for (let i = 0; i < r.bases.length; i += FASTA_LINE) out += r.bases.slice(i, i + FASTA_LINE) + '\n';
  }
  return out;
}

// samtools faidx format: name, length, offset, linebases, linewidth.
function fai(records) {
  let out = '';
  let offset = 0;
  for (const r of records) {
    offset += `>${r.name} ${r.description}\n`.length;
    out += [r.name, r.bases.length, offset, FASTA_LINE, FASTA_LINE + 1].join('\t') + '\n';
    offset += r.bases.length + Math.ceil(r.bases.length / FASTA_LINE);
  }
  return out;
}

function gff3(records, genes, regions) {
  const lines = ['##gff-version 3'];
  for (const r of records) lines.push(`##sequence-region ${r.name} 1 ${r.bases.length}`);
  lines.push('# Synthetic annotation for nucleovista development. Not real data.');
  const row = (seqid, type, start, end, strand, phase, attrs) =>
    [seqid, 'nucleovista-fake', type, start, end, '.', strand, phase, attrs].join('\t');

  for (const r of records) {
    const circ = r.circular ? ';Is_circular=true' : '';
    lines.push(row(r.name, 'region', 1, r.bases.length, '.', '.', `ID=${r.name}${circ}`));
    for (const reg of regions.filter((x) => x.seqid === r.name)) {
      lines.push(row(r.name, 'D_loop', reg.start, reg.end, '+', '.', `ID=${reg.id};Name=control_region;Note=crosses the origin`));
    }
    for (const g of genes.filter((x) => x.seqid === r.name)) {
      const t = g.transcripts[0];
      const gStart = t.exons[0][0];
      const gEnd = t.exons[t.exons.length - 1][1];
      lines.push(row(r.name, g.biotype === 'protein_coding' ? 'gene' : 'ncRNA_gene', gStart, gEnd, g.strand, '.',
        `ID=${g.id};Name=${g.name};biotype=${g.biotype}`));
      lines.push(row(r.name, t.type, gStart, gEnd, g.strand, '.', `ID=${t.id};Parent=${g.id};Name=${g.name}`));
      t.exons.forEach(([a, b], i) => {
        lines.push(row(r.name, 'exon', a, b, g.strand, '.', `ID=${t.id}.exon${i + 1};Parent=${t.id}`));
      });
      if (t.cds.length) {
        // Phase is counted in transcript order.
        const ordered = g.strand === '+' ? t.cds : [...t.cds].reverse();
        let done = 0;
        const phases = new Map();
        for (const seg of ordered) {
          phases.set(seg, (3 - (done % 3)) % 3);
          done += seg[1] - seg[0] + 1;
        }
        for (const seg of t.cds) {
          lines.push(row(r.name, 'CDS', seg[0], seg[1], g.strand, phases.get(seg), `ID=${t.id}.cds;Parent=${t.id}`));
        }
      }
    }
  }
  return lines.join('\n') + '\n';
}

// BED12, one line per transcript. BED cannot express a feature that wraps a
// circular origin, so such regions are split into two lines.
function bed(records, genes, regions) {
  const lines = ['track name=fake_genes description="Synthetic genes (not real data)" useScore=0'];
  for (const r of records) {
    const rows = [];
    for (const g of genes.filter((x) => x.seqid === r.name)) {
      const t = g.transcripts[0];
      const start = t.exons[0][0] - 1;
      const end = t.exons[t.exons.length - 1][1];
      const thickStart = t.cds.length ? t.cds[0][0] - 1 : start;
      const thickEnd = t.cds.length ? t.cds[t.cds.length - 1][1] : start;
      rows.push([r.name, start, end, g.name, 0, g.strand, thickStart, thickEnd, 0, t.exons.length,
        t.exons.map(([a, b]) => b - a + 1).join(',') + ',',
        t.exons.map(([a]) => a - 1 - start).join(',') + ','].join('\t'));
    }
    for (const reg of regions.filter((x) => x.seqid === r.name)) {
      const len = r.bases.length;
      const parts = reg.end > len ? [[reg.start - 1, len], [0, reg.end - len]] : [[reg.start - 1, reg.end]];
      parts.forEach(([a, b], i) => {
        const name = parts.length > 1 ? `control_region_part${i + 1}` : 'control_region';
        rows.push([r.name, a, b, name, 0, '.', a, a, 0, 1, `${b - a},`, '0,'].join('\t'));
      });
    }
    rows.sort((x, y) => Number(x.split('\t')[1]) - Number(y.split('\t')[1]));
    lines.push(...rows);
  }
  return lines.join('\n') + '\n';
}

// ----------------------------------------------------------------- check ---

// Sanity check: every planted CDS starts with ATG, ends with a stop, and has
// no internal in-frame stop.
function verifyCds(records, genes) {
  const bySeq = new Map(records.map((r) => [r.name, r.bases]));
  for (const g of genes) {
    const t = g.transcripts[0];
    if (!t.cds.length) continue;
    const bases = bySeq.get(g.seqid);
    let cds = t.cds.map(([a, b]) => bases.slice(a - 1, b)).join('');
    if (g.strand === '-') cds = revcomp(cds);
    if (cds.length % 3 !== 0) throw new Error(`${g.id}: CDS length not a multiple of 3`);
    if (!cds.startsWith('ATG')) throw new Error(`${g.id}: CDS does not start with ATG`);
    for (let i = 0; i < cds.length - 3; i += 3) {
      if (STOPS.has(cds.slice(i, i + 3))) throw new Error(`${g.id}: internal stop at codon ${i / 3}`);
    }
    if (!STOPS.has(cds.slice(-3))) throw new Error(`${g.id}: CDS does not end with a stop`);
  }
}

// ------------------------------------------------------------------ main ---

function generate() {
  const records = [];
  const genes = [];
  const regions = [];
  for (const s of SEQUENCES) {
    const res = s.kind === 'mito' ? populateMito(s) : populateNuclear(s);
    const topo = s.circular ? 'circular' : 'linear';
    records.push({ ...s, bases: res.bases, description: `synthetic ${topo} sequence, not real data` });
    genes.push(...res.genes);
    if (res.region) regions.push(res.region);
  }
  verifyCds(records, genes);
  return {
    [`${PREFIX}.fa`]: fasta(records),
    [`${PREFIX}.fa.fai`]: fai(records),
    [`${PREFIX}.genes.gff3`]: gff3(records, genes, regions),
    [`${PREFIX}.genes.bed`]: bed(records, genes, regions),
  };
}

function main() {
  const files = generate();
  const check = process.argv.includes('--check');
  let stale = 0;
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(OUT_DIR, name);
    if (check) {
      const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
      if (current !== content) {
        console.error(`stale: ${name}`);
        stale++;
      }
    } else {
      fs.writeFileSync(file, content);
      console.log(`wrote ${name} (${content.length} bytes)`);
    }
  }
  if (check) {
    if (stale) process.exit(1);
    console.log('example data is up to date');
  }
}

main();
