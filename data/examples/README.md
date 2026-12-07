Example data (fake)
===================

**Everything in this folder is synthetic.** The sequences are random and the
genes are planted by `generate.js`. None of it comes from, or resembles, a real
organism. Use it to develop and test nucleovista, not for biology.

Real genomes do not belong in this repository: they are large, they carry their
own licences, and users will bring the systems they care about. Fetching and
hosting real data is planned separately.


Files
-----

| File | Format | Contents |
| --- | --- | --- |
| `fakegenome.fa` | FASTA | Three sequences: `chrI` (60 kb, linear), `chrII` (40 kb, linear), `chrM` (16 kb, circular) |
| `fakegenome.fa.fai` | samtools faidx index | Random access into the FASTA |
| `fakegenome.genes.gff3` | GFF3 | Genes with gene / mRNA / exon / CDS hierarchy, plus tRNA and rRNA genes |
| `fakegenome.genes.bed` | BED12 | The same transcripts, one line each, with exon blocks and CDS as thick region |
| `generate.js` | Node script | Produces all of the above |

Total size is about 180 KB.


What the data exercises
-----------------------

- **Linear chromosomes** (`chrI`, `chrII`): protein-coding genes with 1 to 6
  exons, GT..AG introns, 5' and 3' UTRs, on both strands; a few tRNA and rRNA
  genes. Background GC content drifts slowly along each chromosome so coarse,
  zoomed-out summaries have some structure.
- **Circular, mitochondrion-like sequence** (`chrM`): a compact layout of 13
  intronless coding genes, 2 rRNAs and 22 tRNAs on both strands, and a
  non-coding control region that **crosses the origin**. It is marked
  `Is_circular=true` in the GFF3.
- **Real coding sequence.** Every CDS starts with ATG, ends with a stop codon
  and has no in-frame stop under the standard genetic code (table 1), so
  translation features can be tested against it. The script checks this.

Coordinates follow each format's convention: GFF3 is 1-based and inclusive,
BED is 0-based and half-open.

The origin-crossing control region shows the two usual ways of writing such a
feature. In GFF3 its end is past the sequence length (`15501..16400` on a
16,000 bp sequence), as the GFF3 spec allows for circular sequences. BED can't
express that, so it is split into `control_region_part1` and
`control_region_part2`.


Regenerating
------------

```sh
node data/examples/generate.js          # rewrite the files
node data/examples/generate.js --check  # confirm committed files match the script
```

The script has no dependencies and uses a fixed seed, so the output is
byte-identical on every run. Edit the script, not the generated files.


More formats
------------

More file types will be supported later (for example bigWig/bedGraph signal
tracks, VCF, or 2bit sequence). Add fake examples for them by extending
`generate.js` so all example data stays reproducible.
