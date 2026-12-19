# Genome data layout and helper scripts

Status: first version (#26, #27). This note fixes how genome and track files
are organised on a server, what metadata travels with them, and the scripts
that produce that layout. It narrows the broader plan in
[real-data.md](real-data.md) and settles two of its open questions: recipes are
JSON files in `recipes/`, and the fetch and prepare tools are written in Node
with no dependencies, so they share code (such as `js/topology.js`) with the
browser.

Real data never goes in the repo. Everything below lives under a data folder
(`data/` in the repo by default, which git ignores apart from
`data/examples/`).

## The three stages

```
recipes/<id>.json                       committed: where a genome comes from and how to organise it
        |
        |  node tools/nvdata.mjs fetch <id>
        v
data/raw/<id>/                          downloads, untouched
  SOURCE.json                           URLs, dates, sizes, sha256 (+ NCBI md5 check)
  *_genomic.fna.gz, *_genomic.gff.gz, *_assembly_report.txt, ...
        |
        |  node tools/nvdata.mjs prepare <id>
        v
data/genomes/                           what the server serves
  catalog.json                          generated: every genome, its sequences and tracks
  <id>/
    genome.json                         generated: metadata for one genome
    sequence.fa                         chosen sequences, renamed, 60 bases per line
    sequence.fa.fai                     samtools faidx index (random access by position)
    tracks/<track>.gff3                 one track's features, sequence IDs renamed
    tracks/<track>.bed                  the same features as BED12
    tiles/...                           later: written by the tile build (see below)
```

`node tools/nvdata.mjs add <id>` runs fetch, prepare and catalog in one go.

- **raw** is kept so prepare can rerun without downloading again, and so
  provenance can be checked. It is never served.
- **genomes/<id>/** is complete and self-describing: a server, or a person,
  can understand it from `genome.json` alone. Prepare writes it to a temporary
  folder and swaps it in at the end, so a failed run never leaves a
  half-written genome.
- **catalog.json** is regenerated from every `genome.json` after each
  prepare. Never edit it by hand.

Users with their own files skip fetch: a recipe with a `local` source points
at their FASTA, GFF3 and BED files, and prepare reads them in place.

## Names

### Genomes

A genome ID is a lowercase slug, and the recipe file is named after it
(`recipes/ecoli-k12-mg1655.json`). Different assemblies of the same organism
are different genomes with different IDs, each with its own sequences and
tracks, which is what #27 asks for. The suggested pattern is
`<organism>-<strain>[-<assembly>]`, for example `yeast-s288c-r64` or
`human-grch38-chr21`. `genome.json` also records the assembly accession and
name, so a UI can group versions of one organism without parsing IDs.

### Sequences

Sources disagree on what a chromosome is called: the human mitochondrion is
`NC_012920.1` (RefSeq), `J01415.2` (GenBank), `chrM` (UCSC) and `MT`
(Ensembl). Prepare picks one name and keeps the rest as aliases:

1. `rename` in the recipe, if it names the sequence (by any of its names);
2. otherwise `naming`: `source` (default: the name in the FASTA header),
   `refseq`, `genbank`, `ucsc` or `sequence-name`, using the NCBI assembly
   report to translate;
3. every other known name, plus anything listed under `aliases` in the
   recipe, goes into the sequence's `aliases`.

The chosen name is written into the FASTA headers, the `.fai`, and column 1 of
every GFF3 and BED file, so the files always agree with each other. Recipe
fields that name sequences (`sequences`, `rename`, `topology`, `aliases`)
accept any alias, and prepare warns about any name that matches nothing.

Each sequence also gets an `md5` of its uppercased bases (the same checksum
SAM headers use). Two genomes that share a sequence, such as two annotation
releases of one assembly, have the same `md5` whatever the sequence is called.

## Topology: linear or circular

FASTA and BED have no way to say a sequence is circular, but the circular view
(#24) and features that cross the origin need to know. So topology is worked
out once, at prepare time, and stored in `genome.json` with a note of where it
came from. The first of these that says anything wins:

| `topology_source` | Where it comes from |
| --- | --- |
| `recipe` | `"topology": { "<sequence>": "circular" }` in the recipe |
| `gff3` | `Is_circular=true` on a feature (NCBI puts it on each sequence's `region` line) |
| `genbank` | `circular` / `linear` on the GenBank `LOCUS` line, when a `.gb`/`.gbff` file was fetched |
| `default` | nothing said anything, so `linear` |

GFF3 can only say "circular", never "linear", so a linear sequence with a GFF3
normally shows `default`. That is expected for nuclear chromosomes.

Prepare never guesses from the molecule type, because some mitochondria and
plasmids are linear. It does warn when a sequence whose role is mitochondrion,
plastid, plasmid and so on ends up `default`, so a missing
`Is_circular` doesn't go unnoticed. The browser can still override topology
per sequence at runtime; the stored value is only the starting point.

## genome.json

Real example, trimmed (`yeast-s288c-r64`):

```json
{
  "format_version": 1,
  "id": "yeast-s288c-r64",
  "name": "Saccharomyces cerevisiae S288C (R64)",
  "taxon": { "name": "Saccharomyces cerevisiae S288C", "ncbi_taxid": 559292 },
  "assembly": { "accession": "GCF_000146045.2", "name": "R64" },
  "attribution": "NCBI RefSeq/GenBank. See https://www.ncbi.nlm.nih.gov/home/about/policies/",
  "provenance": {
    "recipe": "recipes/yeast-s288c-r64.json",
    "source": "ncbi-assembly",
    "fetched": "2026-12-19T22:36:39.651Z",
    "prepared": "2026-12-19T22:38:15.206Z",
    "files": [
      { "role": "fasta", "url": "https://ftp.ncbi.nlm.nih.gov/genomes/all/GCF/000/146/045/GCF_000146045.2_R64/GCF_000146045.2_R64_genomic.fna.gz", "sha256": "..." }
    ]
  },
  "sequences": [
    { "name": "chrI", "length": 230218, "topology": "linear", "topology_source": "default",
      "role": "chromosome", "aliases": ["NC_001133.9", "BK006935.2", "I"],
      "description": "Saccharomyces cerevisiae S288C chromosome I, complete sequence",
      "md5": "6681ac2f62509cfc220d78751b8dc524" },,
    { "name": "chrM", "length": 85779, "topology": "circular", "topology_source": "gff3",
      "role": "mitochondrion", "aliases": ["NC_001224.1", "MT"], "md5": "71c39cf065b8d574f636b654c274cf1b" }
  ],
  "tracks": [
    { "id": "seq", "kind": "sequence", "label": "Sequence",
      "files": { "fasta": "sequence.fa", "fai": "sequence.fa.fai" } },
    { "id": "genes", "kind": "features", "label": "Genes",
      "files": { "gff3": "tracks/genes.gff3", "bed": "tracks/genes.bed" },
      "feature_count": 6477,
      "sequences": { "chrI": 101, "chrII": 435, "chrM": 46 } }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `format_version` | Bumped when the layout changes incompatibly, so old data fails loudly. |
| `taxon`, `assembly` | What the genome is. From the recipe, else from the NCBI assembly report. |
| `attribution` | Credit and terms; the UI should show it wherever the data is shown. |
| `provenance` | Recipe, source type, dates, and sha256 of every input file. |
| `sequences[]` | Name, length, topology (+ source), role, aliases, description, md5. |
| `tracks[]` | `seq` first, then one entry per recipe track. Paths are relative to the genome folder. |
| `tracks[].sequences` | Feature count per sequence. A sequence a track has no features on is absent. |

The manifest the browser already reads (`js/example-source.js`) is a subset
of this: `id`, `name`, `format_version`, `sequences[{name, length,
topology}]`, `tracks[{id, kind, label}]`. The tile build will add `levels`
and tile paths to the same file.

## catalog.json

One small file listing everything on the server, for genome and chromosome
selection (#10) and the track picker (#26):

```json
{
  "format_version": 1,
  "generated": "2026-12-19T22:41:03.200Z",
  "genomes": [
    {
      "id": "ecoli-k12-mg1655",
      "name": "Escherichia coli K-12 MG1655 (ASM584v2)",
      "taxon": { "name": "Escherichia coli str. K-12 substr. MG1655", "ncbi_taxid": 511145 },
      "assembly": { "accession": "GCF_000005845.2", "name": "ASM584v2" },
      "manifest": "ecoli-k12-mg1655/genome.json",
      "sequences": [
        { "name": "NC_000913.3", "length": 4641652, "topology": "circular", "role": "chromosome", "aliases": ["U00096.3"] }
      ],
      "tracks": [
        { "id": "seq", "label": "Sequence", "kind": "sequence" },
        { "id": "genes", "label": "Genes", "kind": "features", "sequences": ["NC_000913.3"] }
      ]
    }
  ]
}
```

How the browser and server use it, following #27: the genome list comes from
`genomes[]`; choosing a genome lists its `sequences`; choosing a sequence
offers the tracks whose `sequences` include it (the `seq` track always
applies). Details for one genome are in its `manifest`.

## Tracks

A recipe track picks features out of the GFF3, or takes a BED file as it is:

```json
{ "id": "rna", "label": "rRNA and tRNA", "from": "gff3", "types": ["rRNA", "tRNA"] }
```

- `types`: GFF3 feature types to take. Their descendants (mRNA, exons, CDS)
  come along unless `"children": false`.
- `match`: optional regular expressions on attributes, all of which must
  match, for example `{ "product": "ribosom|elongation factor" }`. In NCBI
  annotation, `product` is on CDS and RNA features, not on genes, so a
  product filter should select `CDS`, `rRNA` or `tRNA`. This is the cheap,
  name-matching form of the translation-machinery track from real-data.md.
- `from: "bed"` with `file`: copy a BED file, renaming column 1.

Each GFF3 track is written as GFF3 (lossless, for the info panel later) and
as BED12, one line per transcript: exons are blocks and the CDS span is the
thick part. A feature without exons (a bacterial gene, a bare CDS) is one
block. Features that cross the origin of a circular sequence, whether written
as `end > length` or as two pieces with one ID at both ends of the sequence
(NCBI's way), become `_part1` and `_part2` lines, as in the example data.

## Helper scripts

```sh
node tools/nvdata.mjs recipes                    # list recipes in recipes/
node tools/nvdata.mjs add ecoli-k12-mg1655       # fetch + prepare + catalog
node tools/nvdata.mjs fetch human-mt             # download only
node tools/nvdata.mjs prepare human-mt           # (re)organise from data/raw
node tools/nvdata.mjs catalog                    # rebuild catalog.json
node tools/nvdata.mjs list                       # what's in the catalog
node tools/nvdata.mjs add fakegenome --data /tmp/nv   # offline, from data/examples
```

`--data DIR` or `NUCLEOVISTA_DATA` puts the data folder somewhere else (a
bigger disk, a shared server path). `--force` downloads again.

| File | Contents |
| --- | --- |
| `tools/nvdata.mjs` | Command-line entry point |
| `tools/lib/recipe.mjs` | Recipe loading and validation |
| `tools/lib/fetch.mjs` | Downloads into `raw/<id>/` and writes `SOURCE.json` |
| `tools/lib/ncbi.mjs` | NCBI FTP and E-utilities URLs, assembly report and checksum parsing |
| `tools/lib/fasta.mjs` | Streaming FASTA rename, subset, rewrap and `.fai` |
| `tools/lib/gff3.mjs` | GFF3 track extraction, renaming, topology, GFF3 to BED12 |
| `tools/lib/prepare.mjs` | Raw files to `genomes/<id>/` and `genome.json` |
| `tools/lib/catalog.mjs` | `catalog.json` |

### Sources

| `source.type` | Fields | Gets |
| --- | --- | --- |
| `ncbi-assembly` | `accession` (`GCF_`/`GCA_`, versioned); `genbank: true` to add the `.gbff` | Assembly report, genomic FASTA and GFF3 from the NCBI genomes FTP site (over HTTPS), checked against NCBI's `md5checksums.txt` |
| `ncbi-nuccore` | `accessions`; optional `include` (`fasta`, `genbank`, `gff3`) | One record at a time: FASTA and GenBank from E-utilities, GFF3 from NCBI's sequence viewer. For one chromosome or organelle out of a large assembly |
| `url` | `files: [{ url, role, name?, track? }]` | Any HTTPS files, for Ensembl, UCSC or your own server |
| `local` | `fasta`, `gff3`, `genbank`, `assembly_report` (paths relative to the recipe) | Nothing to download; files are read in place |

All inputs may be gzipped. `sequences: [...]` in a recipe keeps only those
sequences. `NCBI_API_KEY` in the environment raises the E-utilities rate limit
and is never written to any file.

### Tested so far

- `fakegenome` (local): the output FASTA and `.fai` are byte-identical to
  `data/examples/`, and the GFF3-derived BED matches the example BED.
- `ecoli-k12-mg1655` and `yeast-s288c-r64` fetched from NCBI and prepared:
  md5 checks pass, E. coli's chromosome and yeast's `chrM` come out circular
  from the GFF3, yeast's nuclear chromosomes come out linear, and the E. coli
  sequence md5 matches the downloaded FASTA.
- `human-mt` FASTA and GenBank fetched: topology `circular` from GenBank, and
  the sequence md5 is the known rCRS checksum. The GFF3 download through
  NCBI's sequence viewer could not be tried from the sandbox, so
  `human-mt` and `human-grch38-chr21` are untested end to end.
- A 100 Mb unwrapped FASTA rewraps and indexes in about 1.3 s.

Behind an HTTPS proxy, Node's built-in `fetch` needs `NODE_USE_ENV_PROXY=1`
(Node 22.21 or later), and that support is still experimental in Node 22.

## Not done yet

- **Tile build.** Turning `sequence.fa` and `tracks/*.bed` into the
  multi-resolution tiles from design.md, and adding `levels` to
  `genome.json`. The prepared layout is also what a dynamic tile server would
  read directly (FASTA plus `.fai` gives random access by position).
- **Server and browser side.** A tile source that reads `catalog.json` and
  `genome.json` instead of the example files, and the genome, sequence and
  track pickers (#10, #26).
- **Open:** whether BED tracks should also be indexed (sorted plus a small
  offset index) for large genomes, or whether tiles make that unnecessary.
- **Open:** a `--fasta/--gff3` flag form of `add` for one-off user files,
  so a recipe isn't needed at all.
- **Open:** family-ID based translation tracks (Pfam, COG) instead of product
  name matching.
