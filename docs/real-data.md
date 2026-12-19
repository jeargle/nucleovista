# Real genome data: fetching, storing and hosting

Status: draft plan (#19). Items marked **Open** are not decided. The fetch
step and an organised intermediate layout (before tiles) are now in place:
see [data-layout.md](data-layout.md) (#26, #27), which settles the recipe
format and location (JSON in `recipes/`) and uses Node for fetch and prepare. This note builds on the tiled data model in
[design.md](design.md#data-model) and feeds genome selection (#10) and the
cross-genome views (#11, #12).

## Principles

- **No real data in the repo.** Real genomes are large and come with their
  own terms of use. The repo holds code, small synthetic examples (#18) and
  *recipes* that say where to fetch real data, never the data itself.
  Downloaded and generated files live under a git-ignored `data/` directory.
- **Any genome is pluggable.** The browser knows nothing about humans,
  mitochondria or any specific organism. Everything it needs comes from a
  per-genome manifest plus tiles. The examples below are John's own interests,
  used as worked cases, and are not defaults that users must take.
- **Standard inputs, one internal format.** Whatever the source, the pipeline
  takes plain FASTA plus annotation files (GFF3, BED to start) and turns them
  into the same tile layout. A user with their own files skips the fetch step
  entirely. The synthetic data from #18 goes through the same build path.
- **Static output by default.** The built tiles are plain files that any static
  file host can serve, so a "backend" can be as small as a folder.

## Pipeline overview

```
recipe (in repo)  ->  fetch  ->  data/raw/<genome>/     (original downloads + checksums)
                                     |
user's own FASTA/GFF3/BED -----------+
                                     v
                                   build  ->  data/genomes/<genome>/   (manifest + tiles)
                                                      |
                                                      v
                                     serve (local, static host or object storage)
```

Three steps, each runnable on its own:

1. **fetch**: read a recipe, download source files, record checksums and
   provenance. Skipped when the user already has files.
2. **build**: validate inputs, write the genome manifest and all tiles.
3. **serve**: any static HTTP server pointed at `data/genomes/`.

## Sources

All three major sources can supply FASTA and GFF3 for the examples. The
recommendation is to treat **NCBI Datasets** as the primary source because it
covers the whole tree of life under one accession scheme, and to keep Ensembl
and UCSC as alternatives a recipe can name.

### NCBI (RefSeq / GenBank)

- Access through the `datasets` command-line tool or the Datasets v2 REST API.
  Download a genome package by assembly accession with
  `datasets download genome accession <GCF_...> --include genome,gff3,seq-report`.
  For bulk pulls, `--dehydrated` fetches a small package plus a URL list, and
  `datasets rehydrate` fetches the files later.
- Rate limits: 5 requests per second without an API key, 10 with one. The key
  goes in the `NCBI_API_KEY` environment variable, never in a committed file.
- Terms: NCBI "places no restrictions on the use or distribution of the data",
  but notes that original submitters (or countries of origin) may claim rights
  in some records. So: fine to fetch and use locally; republishing publicly
  needs a per-genome check.
- RefSeq prokaryotic annotation (PGAP) already includes rRNA and tRNA features,
  which matters for the translation-machinery focus below.

### Ensembl

- Ensembl moved to its new platform in 2026. The legacy FTP sites
  (`ftp.ensembl.org`, `ftp.ensemblgenomes.ebi.ac.uk`) and Perl/MySQL APIs are
  frozen at Ensembl 116 / Ensembl Genomes 63. New releases are published only
  under `https://ftp.ebi.ac.uk/pub/ensemblorganisms/`, which has a README and a
  JSON manifest, and the old species-named layout there was announced for
  removal in August 2026. Recipes that use Ensembl should target the new FTP
  layout and should expect it to keep changing for a while.
- Terms: "Ensembl imposes no restrictions on access to, or use of, the data",
  with the caveat that some third-party data may carry its own constraints.
- Useful mainly for vertebrate gene models with stable gene IDs, and for
  cross-checking NCBI annotation.

### UCSC

- Download server (`hgdownload`) for FASTA, 2bit and annotation dumps, and a
  JSON REST API (`api.genome.ucsc.edu`) with `/getData/sequence` and
  `/getData/track`. The API recommends at most about one request per second and
  caps output at 1,000,000 items per call. GenArk assembly hubs expose many
  non-model genomes by `GCF_`/`GCA_` accession.
- Terms: data are "freely available for any use" with conditions: credit the
  data contributor, research use, and check per-assembly and per-track
  restrictions on the Credits and track description pages.
- **Avoid depending on UCSC's binaries** (`faToTwoBit`, `bedToBigBed`, etc.) in
  the pipeline. Most require a commercial licence for commercial download and
  install, which would leak licence terms into nucleovista's own tooling.

### Specialised sources (later)

- **GtRNAdb**: tRNAscan-SE predictions for thousands of genomes; a good
  cross-check for tRNA tracks.
- **Rfam**: RNA families including rRNAs; can annotate RNA genes on genomes
  that lack them.
- **GTDB**: bacterial and archaeal taxonomy and species representatives
  (release R11-RS232, April 2026, about 200,000 species clusters). Useful for
  picking a phylogenetically spread sample. GTDB data is CC BY-SA 4.0, so any
  derived GTDB data we republish must carry attribution and the same licence.
- **Open:** whether to support these as recipe sources from the start, or only
  NCBI and user files at first.

## Recipes

A recipe is a small committed file that says how to obtain one genome. It is
metadata, not data, so it can live in the repo.

```json
{
  "id": "human-mt",
  "name": "Homo sapiens mitochondrion (rCRS)",
  "taxon": { "name": "Homo sapiens", "ncbi_taxid": 9606 },
  "source": {
    "type": "ncbi-datasets",
    "assembly": "GCF_000001405.40",
    "sequences": ["NC_012920.1"],
    "include": ["genome", "gff3", "seq-report"]
  },
  "topology": { "NC_012920.1": "circular" },
  "tracks": [
    { "id": "genes", "from": "gff3", "types": ["gene"] },
    { "id": "rna", "from": "gff3", "types": ["rRNA", "tRNA"] }
  ]
}
```

- `sequences` lets a recipe take a subset of an assembly (one chromosome, or
  only the mitochondrion) so a user doesn't have to build all of GRCh38.
- `topology` matters for the circular view. Where the source sequence report
  marks a sequence as circular, the build should read it from there instead.
- **Open:** recipe format (JSON vs YAML vs TOML). JSON needs no parser
  dependency in either the browser or a Node script.
- **Open:** where recipes live: `recipes/` at the top level, or alongside the
  build tool.

## Worked examples

These are candidates for the first recipes. Accessions marked *(verify)*
should be checked against NCBI before a recipe is committed.

| Genome | Accession | Size | Why |
| --- | --- | --- | --- |
| Human mitochondrion (rCRS) | NC_012920.1 in GRCh38.p14, GCF_000001405.40 | 16.6 kb, circular | First target. 2 rRNAs, 22 tRNAs, 13 protein genes; exercises the circular view. |
| Human chromosome 21 | NC_000021.9 in GCF_000001405.40 | ~46.7 Mb | Smallest human autosome; a realistic linear test. |
| Human chromosome 1 | NC_000001.11 in GCF_000001405.40 | ~249 Mb | Optional stress test for tile counts and build time. |
| *E. coli* K-12 MG1655 | GCF_000005845.2 | ~4.6 Mb | Reference bacterium; 7 rRNA operons. |
| *Thermus thermophilus* HB8 | GCF_000091545.1 *(verify)* | ~2.1 Mb + plasmids | Source of many ribosome structures. |
| *Methanocaldococcus jannaschii* DSM 2661 | GCF_000091665.1 *(verify)* | ~1.7 Mb + plasmids | Archaeon; archaeal translation factors. |
| *Saccharomyces cerevisiae* S288C | GCF_000146045.2 | ~12 Mb, 16 chromosomes + mito | Eukaryote with a separate mitochondrial genome. |

- **Open:** a wider tree-of-life sample. One approach is one representative
  per phylum from GTDB for bacteria and archaea, plus a handful of eukaryotes
  across the main supergroups. The recipe format doesn't change; it is just
  more recipes.

### Translation-machinery tracks

Translation genes are present in essentially every genome, which makes them a
natural common thread across the tree of life and a natural seed for the
cross-genome view in #11.

- **rRNAs and tRNAs** come straight from GFF3 feature types (`rRNA`, `tRNA`)
  in RefSeq and Ensembl annotation. GtRNAdb and Rfam can fill gaps.
- **Ribosomal proteins and translation factors** are harder. They are ordinary
  `CDS`/`gene` features, so they need to be picked out by some identifier:
  - product-name or gene-name matching (`ribosomal protein L2`, `rplB`,
    `tufA`, `fusA`, `infB`, `EEF1A1`, ...): cheap, works today, but brittle
    across naming conventions;
  - protein family IDs (Pfam / InterPro, COG, KEGG Orthology): robust, but
    needs either annotations that already carry them or a run of a tool such
    as InterProScan or eggNOG-mapper at build time. KEGG's licence is more
    restrictive than the others and should be checked before use.
- A build-time **track filter** would derive a `translation` track from the
  full annotation, tagging each feature with a category (rRNA, tRNA,
  ribosomal protein LSU/SSU, initiation, elongation, termination factor).
- The same family IDs double as the gene-to-gene map that #12 needs.
- **Open:** name matching first and family IDs later, or family IDs from the
  start.
- **Open:** whether the category list is fixed in the tool or supplied as a
  user-editable mapping file (so users can define their own gene sets for
  their own systems).

## Build: from FASTA/GFF3 to tiles

The build tool writes everything the browser reads. It follows the tile model
in design.md: fixed-size tiles keyed by `(level, index)` at a small set of
resolution levels.

### Sequence tiles

- **Finest level:** raw bases. Two-bit packing (A/C/G/T) plus a separate list
  of runs of `N` and other IUPAC codes keeps chr1 at about 62 MB instead of
  about 250 MB, and keeps tiles small on the wire. Soft-masking (lowercase)
  could be kept as another run list.
- **Coarser levels:** per-bin summaries rather than bases, for example GC
  fraction and N fraction per bin. Each level's bin is a fixed multiple of the
  one below.
- Rough sizes for the coarse levels are tiny. With a 16x step between levels,
  chr1 at a 65,536 bp bin is about 3,800 bins, which fits in a single tile and
  is the "always resident" level design.md asks for.

### Feature tiles

- Features are assigned to every tile they overlap at the finest feature level.
- At coarse levels, features are either kept (if few) or replaced by density
  counts per bin, so a zoomed-out view of a dense chromosome stays cheap.
- Each feature keeps a stable ID so the info panel (#6) can fetch details and
  the navigation panel (#7) can jump to it.
- A small per-genome **search index** (gene name and ID to sequence and
  coordinates) supports #7 without loading tiles.

### Manifest

`data/genomes/<genome>/genome.json` describes everything the browser needs to
start:

```json
{
  "id": "human-mt",
  "name": "Homo sapiens mitochondrion (rCRS)",
  "taxon": { "name": "Homo sapiens", "ncbi_taxid": 9606 },
  "provenance": {
    "source": "NCBI Datasets",
    "assembly": "GCF_000001405.40",
    "fetched": "2026-12-06",
    "checksums": { "raw/genome.fna": "sha256:..." }
  },
  "attribution": "NCBI RefSeq. See https://www.ncbi.nlm.nih.gov/home/about/policies/",
  "format_version": 1,
  "levels": [ { "bin": 1, "tile_bins": 4096 }, { "bin": 16, "tile_bins": 4096 } ],
  "sequences": [
    { "name": "NC_012920.1", "alias": "chrM", "length": 16569, "topology": "circular" }
  ],
  "tracks": [
    { "id": "genes", "kind": "features", "label": "Genes" },
    { "id": "translation", "kind": "features", "label": "Translation machinery" }
  ]
}
```

- `attribution` is shown in the UI so credit travels with the data.
- `format_version` lets old tile sets fail loudly instead of rendering wrong.
- A top-level `data/genomes/catalog.json` lists available genomes for genome
  selection (#10). It is generated by the build, not edited by hand.

### Tool language

- **Open:** Python or Node for fetch and build. Python has the mature
  bioinformatics ecosystem (and the old BAM code from #2 was Python). Node
  would let the build share tile encoding code with the browser, which removes
  a whole class of encode/decode mismatches. A middle path is Node for the
  tile encoder and Python only where a bioinformatics library is clearly
  needed.
- Either way, keep the dependency list short, and avoid tools with
  restrictive licences (see UCSC above).

## Storage layout

```
data/                         git-ignored
  raw/<genome>/               original downloads, untouched
    genome.fna.gz
    genomic.gff.gz
    sequence_report.jsonl
    SOURCE.json               URL, accession, date, checksums, terms link
  genomes/
    catalog.json
    <genome>/
      genome.json
      search.json
      seq/<sequence>/<level>/<index>.bin
      tracks/<track>/<sequence>/<level>/<index>.json
```

- Keeping `raw/` lets a rebuild run without refetching, and makes provenance
  checkable. It is never served.
- **Open: one file per tile vs packed files.** One file per tile is the
  simplest and works on any static host, but chr1 at 1 bp resolution with
  4,096-base tiles is about 60,000 files for one track, and many genomes
  multiply that. The alternative is one packed file per `(sequence, track,
  level)` plus a small offset index, fetched with HTTP `Range` requests. That
  scales better on object storage and keeps uploads fast, but needs a host that
  honours `Range` (most do; GitHub Pages and simple dev servers should be
  checked).
- **Open:** binary vs JSON for feature tiles (design.md already lists this as
  open). Gzip on the wire narrows the gap a lot for JSON.

## Hosting options

All of these serve the same `data/genomes/` tree. The browser takes a base
URL, so moving between them is a config change.

| Option | Cost and limits | Fits |
| --- | --- | --- |
| Local static server (`python3 -m http.server`, or a tiny Node server) | Free | Development, and users browsing their own data privately. Should be the documented default (#9). |
| GitHub Pages | Free; published site ≤ 1 GB, soft 100 GB/month bandwidth | Public demo with synthetic data and a few small genomes. Not for bulk data. |
| Cloudflare R2 | Free tier: 10 GB storage, 1M writes and 10M reads per month, no egress fees | Public demo with a handful of real genomes, including a human chromosome or two. |
| S3 / GCS / Azure Blob | Pay per GB stored and per GB egress | Larger collections; egress cost is the thing to watch. |
| Small VPS | Fixed monthly cost | Only if a dynamic server is needed later (see below). |

- Any remote host must send CORS headers for the site's origin, and should
  send long cache lifetimes, since tiles for a given build never change.
  Putting the build ID in the path (`genomes/<genome>/<build>/...`) makes
  that safe.
- **Licensing before publishing.** Building locally from public sources is
  fine for every source above. Publishing tiles on a public URL is
  redistribution: it needs the attribution from the manifest to be visible,
  must respect GTDB's share-alike terms, and needs a per-genome check of the
  UCSC/NCBI caveats about third-party rights. A public demo should stick to
  sources with clear terms (RefSeq references, Ensembl).
- Human reference assemblies are fine to host. Individual human genomes or
  variants from people must not be hosted.
- **Open:** whether there is a public demo deployment at all, and if so which
  genomes it carries.

### Static tiles vs a dynamic tile server

- **Static (recommended start):** the build writes every tile up front. No
  server process, cheap hosting, trivially cacheable. Cost: build time and
  storage scale with genome size and number of levels.
- **Dynamic:** a small server reads indexed source files (bgzipped FASTA with
  a `.fai` index, tabix-indexed GFF3) and makes tiles on request, with a cache.
  No pre-build, and any genome is available as soon as its files are indexed.
  Cost: a running process, so no free static hosting.
- The tile URL scheme should be the same for both, so the browser doesn't care
  which one is behind it.
- **Open:** whether a dynamic mode is wanted at all, or only if static builds
  become too slow or too large.

## Users bringing their own data

The main path for most users, since they care about their own organisms.

1. Put a FASTA and one or more GFF3 or BED files somewhere local.
2. Run the build with a minimal recipe, or with flags only, for example
   `nucleovista-build --id my-phage --fasta phage.fna --gff3 phage.gff3 --circular contig_1`.
3. Serve `data/genomes/` locally and open the browser, or upload it to any
   static host and point the browser at it.

Pointing the browser at data:

- A `config.json` next to `index.html` lists one or more data base URLs.
- A URL parameter such as `?data=https://example.org/genomes/` adds one at
  runtime, so a user can share a link to their own hosted data without
  touching nucleovista's deployment.
- Each base URL has its own `catalog.json`; the genome selector (#10) merges
  them.
- **Open:** whether a user can also drop files straight into the page (build
  in the browser, no server). Feasible for a mitochondrion or a bacterium, not
  for a human chromosome; it would push the tile encoder toward JavaScript.
- **Open:** further input formats. The build's input side is a list of
  readers (FASTA, GFF3, BED first); adding GTF, GenBank flat files, bigWig or
  BAM coverage (#2) means adding a reader, not changing the tile format.

## Suggested order of work

1. Manifest and tile format, built from the synthetic data in #18.
2. Build tool over local FASTA/GFF3/BED (this is also the "own data" path).
3. Fetch for NCBI recipes, with the human mitochondrion as the first recipe.
4. Human chr21 and *E. coli* recipes, then the translation-machinery filter.
5. Catalog and genome selection (#10).
6. Hosting: local server docs (#9), then a public demo if wanted.
7. Wider tree-of-life sample and family IDs for #11 and #12.

## Open questions (summary)

- Recipe format and location.
- Python vs Node for fetch and build.
- One file per tile vs packed files with `Range` requests.
- Binary vs JSON feature tiles; resolution levels and tile size (from
  design.md).
- Name matching vs protein family IDs for translation-machinery genes, and
  whether gene sets are user-editable.
- Which specialised sources (GtRNAdb, Rfam, GTDB) to support early.
- Whether to have a dynamic tile server mode.
- Whether to run a public demo, and which genomes it may carry.
- In-browser builds for small user genomes.

## References

- NCBI Datasets: [REST API](https://www.ncbi.nlm.nih.gov/datasets/docs/v2/api/rest-api/),
  [API keys](https://www.ncbi.nlm.nih.gov/datasets/docs/v2/api/api-keys/),
  [data usage policies](https://www.ncbi.nlm.nih.gov/home/about/policies/)
- Ensembl: [legal disclaimer](https://www.ensembl.org/info/about/legal/disclaimer.html),
  [API and FTP freeze notice (Sept 2025)](https://lists.ensembl.org/pipermail/dev_ensembl.org/2025-September/009205.html),
  [new FTP layout (June 2026)](https://lists.ensembl.org/pipermail/dev_ensembl.org/2026-June/009225.html)
- UCSC: [conditions of use](https://genome.ucsc.edu/conditions.html),
  [REST API](https://genome.ucsc.edu/goldenPath/help/api.html),
  [software licence](https://genome.ucsc.edu/license/)
- GTDB: [licences](https://gtdb.ecogenomic.org/licenses),
  [R11-RS232 announcement](https://forum.gtdb.ecogenomic.org/t/announcing-gtdb-r11-rs232/826)
- Hosting: [GitHub Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits),
  [Cloudflare R2 pricing](https://developers.cloudflare.com/r2/pricing/)
