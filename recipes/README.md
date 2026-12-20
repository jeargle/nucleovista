Example recipes
===============

A recipe is a small JSON file that says where one genome comes from and how
to organise it. Your own recipes live in `data/recipes/`, and the easiest way
to get one is to let the tools write it from an NCBI assembly accession:

```sh
node tools/nvdata.mjs add GCF_000001735.4   # writes data/recipes/eukarya/arabidopsis-thaliana/tair10.1.json
```

This folder holds **examples**: recipes to copy from, test with, or add as
they are. None of them is fetched unless you name it. A recipe lives at
`<domain>/<genus-species>/<id>.json`, the same path its genome gets under
`data/genomes/` (a test checks this for the examples).

```sh
node tools/nvdata.mjs recipes                  # your recipes, then these
node tools/nvdata.mjs add k12-mg1655-asm584v2  # fetch, prepare, update the catalog
```

See [docs/data-layout.md](../docs/data-layout.md) for the folder layout, the
generated `genome.json` and `catalog.json`, and how names and topology are
worked out.


Fields
------

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | Lowercase slug for the assembly, unique within its species folder. |
| `taxon` | yes | `{ "domain", "name", "ncbi_taxid", "folder" }`. `domain` is `bacteria`, `archaea`, `eukarya`, `viruses` or `other`; the genus-species folder comes from `name` unless `folder` is given. |
| `name` | yes | Human-readable name shown in the UI. |
| `description` | | Longer text. |
| `attribution` | | Credit and terms. Defaults to NCBI's for NCBI sources. |
| `source` | yes | Where the files come from; see below. |
| `sequences` | | Keep only these sequences (any of their names). Default: all. |
| `naming` | | `source` (default), `refseq`, `genbank`, `ucsc` or `sequence-name`. |
| `rename` | | `{ "<any name>": "<new name>" }`, applied after `naming`. |
| `aliases` | | `{ "<any name>": ["extra", "names"] }` to record alongside the source's own. |
| `topology` | | `{ "<any name>": "circular" \| "linear" }`. Overrides what the files say. |
| `tracks` | | Feature tracks to extract; see below. The sequence track is always there. |


Sources
-------

```json
{ "type": "ncbi-assembly", "accession": "GCF_000005845.2" }
{ "type": "ncbi-nuccore", "accessions": ["NC_012920.1"] }
{ "type": "url", "files": [{ "url": "https://.../genome.fa.gz", "role": "fasta" },
                           { "url": "https://.../genes.gff3.gz", "role": "gff3" }] }
{ "type": "local", "fasta": "../../my-data/phage.fna", "gff3": "../../my-data/phage.gff3" }
```

File roles are `fasta`, `gff3`, `genbank`, `assembly_report` and `bed` (a BED
file for one track: add `"track": "<track id>"`). Local paths are relative to
the recipe file.


Tracks
------

```json
{ "id": "genes", "label": "Genes", "from": "gff3", "types": ["gene", "pseudogene"] }
{ "id": "translation", "label": "Translation machinery", "from": "gff3",
  "types": ["CDS", "rRNA", "tRNA"], "match": { "product": "ribosom|elongation factor" } }
{ "id": "peaks", "label": "My peaks", "from": "bed", "file": "../../my-data/peaks.bed" }
```

- `types`: GFF3 feature types; their child features come along unless
  `"children": false`.
- `match`: attribute regular expressions (case-insensitive) that must all
  match.
- The id `seq` is reserved for the sequence itself.


Your own data
-------------

Copy `other/synthetic/fakegenome.json` into
`data/recipes/<domain>/<genus-species>/`, point `source` at your files (paths
are relative to the recipe), and set `topology` for any circular sequence
your GFF3 doesn't mark with `Is_circular=true` (FASTA can't say). A recipe
anywhere else works too: `node tools/nvdata.mjs add ~/genomes/my-phage.json`.


Included recipes
----------------

| Recipe | Source | Notes |
| --- | --- | --- |
| `other/synthetic/fakegenome` | local | The synthetic data in `data/examples/`. Works offline. |
| `bacteria/escherichia-coli/k12-mg1655-asm584v2` | NCBI assembly | 4.6 Mb circular chromosome; includes a translation-machinery track. |
| `eukarya/saccharomyces-cerevisiae/s288c-r64` | NCBI assembly | 16 linear chromosomes and a circular mitochondrion, renamed to UCSC style (`chrI`, ..., `chrM`). |
| `eukarya/homo-sapiens/rcrs-mt` | NCBI nucleotide | 16.6 kb circular mitochondrion (rCRS). |
| `eukarya/homo-sapiens/grch38-chr21` | NCBI nucleotide | One 46.7 Mb chromosome, without downloading all of GRCh38. |
