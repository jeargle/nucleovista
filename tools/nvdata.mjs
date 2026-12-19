#!/usr/bin/env node
// nvdata: fetch, organise and catalogue genome data for nucleovista.
// See docs/data-layout.md. No dependencies beyond Node 22.

import { readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildCatalog } from './lib/catalog.mjs'
import { fetchRecipe } from './lib/fetch.mjs'
import { exists } from './lib/io.mjs'
import { prepareRecipe } from './lib/prepare.mjs'
import { loadRecipe } from './lib/recipe.mjs'

const REPO = resolve(fileURLToPath(import.meta.url), '../..')
const USAGE = `usage: node tools/nvdata.mjs <command> [recipe ...] [options]

commands:
  fetch <recipe...>    download source files into <data>/raw/<id>/
  prepare <recipe...>  organise raw files into <data>/genomes/<id>/
  add <recipe...>      fetch + prepare + catalog
  catalog              regenerate <data>/genomes/catalog.json
  list                 show the genomes in the catalog
  recipes              list the recipes in recipes/

A recipe is a path (recipes/eukarya/homo-sapiens/rcrs-mt.json), a genome id
(eukarya/homo-sapiens/rcrs-mt) or just its last part (rcrs-mt), looked up
under recipes/.

options:
  --data DIR   data folder (default: $NUCLEOVISTA_DATA, else data/ in the repo)
  --force      re-download files that are already present
`

async function main(argv) {
  const opts = { data: process.env.NUCLEOVISTA_DATA || join(REPO, 'data'), force: false }
  const args = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--data') opts.data = argv[++i]
    else if (a.startsWith('--data=')) opts.data = a.slice(7)
    else if (a === '--force') opts.force = true
    else if (a === '-h' || a === '--help') return void console.log(USAGE)
    else if (a.startsWith('-')) throw new UsageError(`unknown option ${a}`)
    else args.push(a)
  }
  const [cmd, ...rest] = args
  const dataDir = resolve(opts.data)
  const recipes = async () => {
    if (!rest.length) throw new UsageError(`${cmd} needs at least one recipe`)
    return Promise.all(rest.map(async (r) => loadRecipe(await findRecipe(r))))
  }

  switch (cmd) {
    case 'fetch':
      for (const r of await recipes()) await fetchRecipe(r, { dataDir, force: opts.force })
      break
    case 'prepare':
      for (const r of await recipes()) await prepareRecipe(r, { dataDir })
      await buildCatalog(dataDir)
      break
    case 'add':
      for (const r of await recipes()) {
        await fetchRecipe(r, { dataDir, force: opts.force })
        await prepareRecipe(r, { dataDir })
      }
      await buildCatalog(dataDir)
      break
    case 'catalog':
      await buildCatalog(dataDir)
      break
    case 'list': {
      const { genomes } = await buildCatalog(dataDir, { log: () => {} })
      for (const g of genomes) {
        console.log(`${g.id}  ${g.name}`)
        for (const s of g.sequences)
          console.log(`  ${s.name.padEnd(16)} ${String(s.length).padStart(11)} bp  ${s.topology.padEnd(8)} ${s.role || ''}`)
        console.log(`  tracks: ${g.tracks.map((t) => t.id).join(', ')}`)
      }
      break
    }
    case 'recipes':
      for (const f of await recipeFiles()) {
        const r = await loadRecipe(f)
        console.log(`${r.id.padEnd(44)} ${r.source.type.padEnd(14)} ${r.name}`)
      }
      break
    default:
      throw new UsageError(cmd ? `unknown command ${cmd}` : 'no command given')
  }
}

async function findRecipe(r) {
  if (r.endsWith('.json')) return r
  const direct = join(REPO, 'recipes', `${r}.json`)
  if (await exists(direct)) return direct
  const hits = (await recipeFiles()).filter((f) => f.endsWith(`/${r}.json`))
  if (hits.length === 1) return hits[0]
  if (hits.length > 1) throw new UsageError(`${r} is ambiguous: ${hits.map((h) => h.slice(REPO.length + 1)).join(', ')}`)
  throw new UsageError(`no recipe ${r} under ${join(REPO, 'recipes')}`)
}

/** Every recipe file under recipes/, sorted. */
async function recipeFiles() {
  const entries = await readdir(join(REPO, 'recipes'), { recursive: true })
  return entries.filter((f) => f.endsWith('.json')).sort().map((f) => join(REPO, 'recipes', f))
}

class UsageError extends Error {}

main(process.argv.slice(2)).catch((err) => {
  if (err instanceof UsageError) console.error(`${err.message}\n\n${USAGE}`)
  else console.error(err.message)
  process.exit(1)
})
