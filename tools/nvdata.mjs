#!/usr/bin/env node
// nvdata: fetch, organise and catalogue genome data for nucleovista.
// See docs/data-layout.md. No dependencies beyond Node 22.

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildCatalog } from './lib/catalog.mjs'
import { fetchRecipe } from './lib/fetch.mjs'
import { exists } from './lib/io.mjs'
import { ASSEMBLY_RE, recipeForAssembly } from './lib/new-recipe.mjs'
import { prepareRecipe } from './lib/prepare.mjs'
import { loadRecipe, validateRecipe } from './lib/recipe.mjs'

const REPO = resolve(fileURLToPath(import.meta.url), '../..')
const EXAMPLES = join(REPO, 'recipes')
const USAGE = `usage: node tools/nvdata.mjs <command> [genome ...] [options]

commands:
  add <genome...>      fetch + prepare + catalog
  fetch <genome...>    download source files into <data>/raw/
  prepare <genome...>  organise raw files into <data>/genomes/
  catalog              regenerate <data>/genomes/catalog.json
  list                 show the genomes in the catalog
  recipes              list your recipes and the example recipes

A genome is any of:
  an NCBI assembly accession  GCF_000001735.4  (writes a recipe for you)
  a recipe file               ~/my-phage.json
  a recipe key                eukarya/homo-sapiens/rcrs-mt
  the last part of a key      rcrs-mt
Recipes are looked up in <data>/recipes/ (yours) first, then in the
example recipes in the repo's recipes/ folder.

options:
  --data DIR   data folder (default: $NUCLEOVISTA_DATA, else data/ in the repo)
  --id ID      assembly id for a recipe written from an accession
               (default: the assembly name, e.g. tair10.1)
  --force      re-download files that are already present; with an
               accession, write its recipe again
`

async function main(argv) {
  const opts = { data: process.env.NUCLEOVISTA_DATA || join(REPO, 'data'), force: false, id: undefined }
  const args = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--data') opts.data = argv[++i]
    else if (a.startsWith('--data=')) opts.data = a.slice(7)
    else if (a === '--id') opts.id = argv[++i]
    else if (a.startsWith('--id=')) opts.id = a.slice(5)
    else if (a === '--force') opts.force = true
    else if (a === '-h' || a === '--help') return void console.log(USAGE)
    else if (a.startsWith('-')) throw new UsageError(`unknown option ${a}`)
    else args.push(a)
  }
  const [cmd, ...rest] = args
  const dataDir = resolve(opts.data)
  const userRecipes = join(dataDir, 'recipes')
  const recipes = async () => {
    if (!rest.length) throw new UsageError(`${cmd} needs at least one genome`)
    if (opts.id && rest.length > 1) throw new UsageError('--id works with one accession at a time')
    const out = []
    for (const r of rest) out.push(await loadRecipe(await findRecipe(r, userRecipes, opts)))
    return out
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
      if (!genomes.length) console.log('No genomes yet. Try: node tools/nvdata.mjs add GCF_000005845.2')
      for (const g of genomes) {
        console.log(`${g.id}  ${g.name}`)
        for (const s of g.sequences)
          console.log(`  ${s.name.padEnd(16)} ${String(s.length).padStart(11)} bp  ${s.topology.padEnd(8)} ${s.role || ''}`)
        console.log(`  tracks: ${g.tracks.map((t) => t.id).join(', ')}`)
      }
      break
    }
    case 'recipes':
      for (const [label, root] of [['yours', userRecipes], ['example', EXAMPLES]]) {
        for (const f of await recipeFiles(root)) {
          const r = await loadRecipe(f)
          console.log(`${label.padEnd(8)} ${r.id.padEnd(44)} ${r.source.type.padEnd(14)} ${r.name}`)
        }
      }
      break
    default:
      throw new UsageError(cmd ? `unknown command ${cmd}` : 'no command given')
  }
}

async function findRecipe(r, userRecipes, opts) {
  if (ASSEMBLY_RE.test(r)) return recipeFromAccession(r, userRecipes, opts)
  if (r.endsWith('.json')) return r
  for (const root of [userRecipes, EXAMPLES]) {
    const direct = join(root, `${r}.json`)
    if (await exists(direct)) return direct
    const hits = (await recipeFiles(root)).filter((f) => f.endsWith(`/${r}.json`))
    if (hits.length === 1) return hits[0]
    if (hits.length > 1)
      throw new UsageError(`${r} is ambiguous: ${hits.map((h) => relative(root, h)).join(', ')}; give the full key`)
  }
  throw new UsageError(`no recipe ${r} in ${userRecipes} or ${EXAMPLES}`)
}

/**
 * The user's recipe for an assembly accession, written from NCBI metadata
 * the first time it is asked for (or again with --force).
 */
async function recipeFromAccession(accession, userRecipes, { id, force }) {
  if (!force) {
    for (const f of await recipeFiles(userRecipes)) {
      const r = JSON.parse(await readFile(f, 'utf8'))
      if (r.source?.accession === accession && (!id || r.id === id)) {
        console.log(`${accession}: using your recipe ${relative(userRecipes, f)}`)
        return f
      }
    }
  }
  console.log(`${accession}: writing a recipe from NCBI metadata`)
  const recipe = await recipeForAssembly(accession, { id })
  const keyed = structuredClone(recipe)
  validateRecipe(keyed)
  const path = join(userRecipes, `${keyed.id}.json`)
  if ((await exists(path)) && !force)
    throw new UsageError(`${path} already exists for another accession; pick another --id`)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify(recipe, null, 2) + '\n')
  console.log(`  ${keyed.id}: ${recipe.name}`)
  console.log(`  recipe written to ${path}; edit it to change tracks, names or topology`)
  return path
}

/** Every recipe file under a folder, sorted. */
async function recipeFiles(root) {
  if (!(await exists(root))) return []
  const entries = await readdir(root, { recursive: true })
  return entries.filter((f) => f.endsWith('.json')).sort().map((f) => join(root, f))
}

class UsageError extends Error {}

main(process.argv.slice(2)).catch((err) => {
  if (err instanceof UsageError) console.error(`${err.message}\n\n${USAGE}`)
  else console.error(err.message)
  process.exit(1)
})
