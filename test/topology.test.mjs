import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolveTopology, topologyFromGenbank, topologyFromGff3 } from '../js/topology.js'

test('GenBank LOCUS lines give each record its topology', () => {
  const gb = [
    'LOCUS       NC_012920              16569 bp    DNA     circular MAM 17-APR-2024',
    'DEFINITION  Homo sapiens mitochondrion, complete genome.',
    '//',
    'LOCUS       NC_000021           46709983 bp    DNA     linear   CON 10-OCT-2023',
    '//',
    // Older files may leave the topology out.
    'LOCUS       OLD1                    1200 bp    DNA              BCT 01-JAN-1990',
    '//',
  ].join('\n')
  assert.deepEqual([...topologyFromGenbank(gb)], [
    ['NC_012920', 'circular'],
    ['NC_000021', 'linear'],
  ])
})

test('GFF3 Is_circular=true marks a sequence circular', () => {
  const gff = [
    '##gff-version 3',
    'plasmid1\tsrc\tregion\t1\t5000\t.\t.\t.\tID=plasmid1;Is_circular=true',
    'chr1\tsrc\tregion\t1\t9000\t.\t.\t.\tID=chr1',
    'chr2\tsrc\tregion\t1\t9000\t.\t.\t.\tID=chr2;Is_circular=false',
    '##FASTA',
    '>x Is_circular=true',
  ].join('\n')
  assert.deepEqual([...topologyFromGff3(gff)], [['plasmid1', 'circular']])
})

test('the example GFF3 marks only chrM circular', async () => {
  const text = await readFile(new URL('../data/examples/fakegenome.genes.gff3', import.meta.url), 'utf8')
  assert.deepEqual([...topologyFromGff3(text)], [['chrM', 'circular']])
})

test('resolveTopology: first source that says wins, linear otherwise', () => {
  const a = new Map([['x', 'circular']])
  const b = new Map([['x', 'linear'], ['y', 'circular']])
  assert.equal(resolveTopology('x', a, b), 'circular')
  assert.equal(resolveTopology('x', b, a), 'linear')
  assert.equal(resolveTopology('y', a, b), 'circular')
  assert.equal(resolveTopology('z', a, b), 'linear')
  assert.equal(resolveTopology('z'), 'linear')
})
