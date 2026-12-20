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

## Each server holds only what its user adds

nucleovista is meant to be run by people on their own machines, each with the
genomes they care about. Nothing is downloaded until someone asks for it, and
the catalog, and so the GUI, lists only genomes that person has added. A
brassica researcher might run:

```sh
node tools/nvdata.mjs add GCF_000001735.4     # Arabidopsis thaliana, TAIR10.1
node tools/nvdata.mjs add <accession> ...      # Brassica rapa, B. napus, ...
```

and never see a human or yeast genome.

Each `add` with an NCBI assembly accession writes a **recipe** for that genome
into the user's own `data/recipes/` and then fetches and prepares it. The
recipe is filled in from NCBI: the organism and taxid from the assembly
report, the domain and species from NCBI Taxonomy, and default tracks (genes,
and rRNA plus tRNA). A user edits a recipe only to change tracks, names or
topology, or writes one by hand for their own files.

The repo's `recipes/` folder holds **example recipes** (a fake genome, E.
coli, yeast, human chr21 and mitochondrion) to copy from and to test with.
They are never fetched unless someone names one.

## The three stages

Every genome has a key of the form `<domain>/<genus-species>/<assembly>`,
for example `eukarya/arabidopsis-thaliana/tair10.1`. The same key is its
recipe's path, its raw folder and its genome folder, so the three trees line
up. The whole data folder (recipes, raw downloads and prepared genomes) can be
moved or copied to another machine as one unit.

```
data/recipes/<domain>/<genus-species>/<assembly>.json the user's recipes (repo recipes/ holds examples)
        |
        |  node tools/nvdata.mjs fetch <assembly>
        v
data/raw/<domain>/<genus-species>/<assembly>/         downloads, untouched
  SOURCE.json                                         URLs, dates, sizes, sha256 (+ NCBI md5 check)
  *_genomic.fna.gz, *_genomic.gff.gz, *_assembly_report.txt, ...
        |
        |  node tools/nvdata.mjs prepare <assembly>
        v
data/genomes/                                         what the server serves
  catalog.json                                        generated: every genome, its sequences and tracks
  <domain>/<genus-species>/<assembly>/
    genome.json                                       generated: metadata for one genome
    sequence.fa                                       all chosen sequences, renamed, 60 bases per line
    sequence.fa.fai                                   samtools faidx index (random access by position)
    tracks/<track>.gff3                               one track's features, all sequences
    tracks/<track>.bed                                the same features as BED12
    tiles/...                                         later: written by the tile build (see below)
```

For example:

```
data/genomes/
  catalog.json
  bacteria/
    escherichia-coli/
      k12-mg1655-asm584v2/
  eukarya/
    homo-sapiens/
      grch38-chr21/
      rcrs-mt/
    saccharomyces-cerevisiae/
      s288c-r64/
  other/
    synthetic/
      fakegenome/
```

All of a genome's chromosomes live in its one folder (in `sequence.fa` and in
each track file), so five human assemblies are five folders under
`eukarya/homo-sapiens/`, however many chromosomes they have.

`node tools/nvdata.mjs add <assembly>` runs fetch, prepare and catalog in one go.

- **raw** is kept so prepare can rerun without downloading again, and so
  provenance can be checked. It is never served.
- **Each genome folder** is complete and self-describing: a server, or a
  person, can understand it from `genome.json` alone. Prepare writes it to a
  temporary folder and swaps it in at the end, so a failed run never leaves a
  half-written genome.
- **catalog.json** is regenerated from every `genome.json` after each
  prepare. Never edit it by hand.

Users with their own files skip fetch: a recipe with a `local` source points
at their FASTA, GFF3 and BED files, and prepare reads them in place.

## Names

### Domain

`taxon.domain` in the recipe, one of `bacteria`, `archaea`, `eukarya`,
`viruses`, or `other` for synthetic data, metagenomes and anything else that
doesn't fit. It is required, because no NCBI file the tools download states it
reliably.

### Genus-species

Taken from `taxon.name`: the first two words of the binomial, lowercased and
joined with a hyphen. Strain and subspecies words are dropped, so every E. coli
strain shares `escherichia-coli/`. Virus names aren't binomials, so for viruses
the whole name is used (`Escherichia virus T4` becomes
`escherichia-virus-t4`). `taxon.folder` overrides the rule when it gets one
wrong.

### Assembly

The recipe's `id`: a lowercase slug, unique within its species folder. A
recipe written from an accession uses the assembly name (`tair10.1`,
`asm584v2`) unless `--id` gives another.
Different assemblies of the same organism are different genomes, each with its
own sequences and tracks, which is what #27 asks for. A strain plus assembly
name works well, for example `k12-mg1655-asm584v2` or `s288c-r64`.
`genome.json` also records the assembly accession and name.

On the command line, a genome can be named by an NCBI assembly accession, a
recipe path, a full key, or just its assembly id when that is unique (`node
tools/nvdata.mjs add rcrs-mt`). Names are looked up in `data/recipes/` first,
then in the example recipes.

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

Real example, trimmed (`eukarya/saccharomyces-cerevisiae/s288c-r64`):

```json
{
  "format_version": 1,
  "id": "eukarya/saccharomyces-cerevisiae/s288c-r64",
  "domain": "eukarya",
  "species": "saccharomyces-cerevisiae",
  "assembly_id": "s288c-r64",
  "name": "Saccharomyces cerevisiae S288C (R64)",
  "taxon": { "name": "Saccharomyces cerevisiae S288C", "ncbi_taxid": 559292, "domain": "eukarya" },
  "assembly": { "accession": "GCF_000146045.2", "name": "R64" },
  "attribution": "NCBI RefSeq/GenBank. See https://www.ncbi.nlm.nih.gov/home/about/policies/",
  "provenance": {
    "recipe": "recipes/eukarya/saccharomyces-cerevisiae/s288c-r64.json",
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
| `id`, `domain`, `species`, `assembly_id` | The genome's key and its three parts; `id` is also its folder. |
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
      "id": "bacteria/escherichia-coli/k12-mg1655-asm584v2",
      "domain": "bacteria",
      "species": "escherichia-coli",
      "assembly_id": "k12-mg1655-asm584v2",
      "name": "Escherichia coli K-12 MG1655 (ASM584v2)",
      "taxon": { "name": "Escherichia coli str. K-12 substr. MG1655", "ncbi_taxid": 511145 },
      "assembly": { "accession": "GCF_000005845.2", "name": "ASM584v2" },
      "manifest": "bacteria/escherichia-coli/k12-mg1655-asm584v2/genome.json",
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
`genomes[]`, which a picker can group by `domain` and then `species`; choosing a genome lists its `sequences`; choosing a sequence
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
node tools/nvdata.mjs add GCF_000001735.4        # write a recipe from NCBI, fetch, prepare, catalog
node tools/nvdata.mjs recipes                    # your recipes, then the examples
node tools/nvdata.mjs add k12-mg1655-asm584v2    # an example recipe
node tools/nvdata.mjs fetch eukarya/homo-sapiens/rcrs-mt   # download only
node tools/nvdata.mjs prepare rcrs-mt            # (re)organise from data/raw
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
| `tools/lib/new-recipe.mjs` | A recipe from an NCBI assembly accession (assembly report + NCBI Taxonomy) |
| `tools/lib/fetch.mjs` | Downloads into the genome's raw folder and writes `SOURCE.json` |
| `tools/lib/ncbi.mjs` | NCBI FTP and E-utilities URLs, assembly report and checksum parsing |
| `tools/lib/fasta.mjs` | Streaming FASTA rename, subset, rewrap and `.fai` |
| `tools/lib/gff3.mjs` | GFF3 track extraction, renaming, topology, GFF3 to BED12 |
| `tools/lib/prepare.mjs` | Raw files to the genome folder and `genome.json` |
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
- E. coli (`k12-mg1655-asm584v2`) and yeast (`s288c-r64`) fetched from NCBI and prepared:
  md5 checks pass, E. coli's chromosome and yeast's `chrM` come out circular
  from the GFF3, yeast's nuclear chromosomes come out linear, and the E. coli
  sequence md5 matches the downloaded FASTA.
- `add GCF_000001735.4` wrote `eukarya/arabidopsis-thaliana/tair10.1` and
  prepared it: 5 linear chromosomes, with the mitochondrion and chloroplast
  circular from the GFF3. `add GCF_000005845.2` filed the E. coli strain under
  `bacteria/escherichia-coli/`.
- Human mitochondrion (`rcrs-mt`) FASTA and GenBank fetched: topology `circular` from GenBank, and
  the sequence md5 is the known rCRS checksum. The GFF3 download through
  NCBI's sequence viewer could not be tried from the sandbox, so
  `rcrs-mt` and `grch38-chr21` are untested end to end.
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
