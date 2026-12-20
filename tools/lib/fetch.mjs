// fetch: download a recipe's source files into data/raw/<id>/ and record
// where they came from in data/raw/<id>/SOURCE.json.

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { download, exists, fetchText, hashFile, sleep } from './io.mjs'
import {
  NCBI_ATTRIBUTION,
  assemblyFiles,
  nuccoreUrls,
  parseMd5Checksums,
  resolveAssemblyDir,
  withKey,
} from './ncbi.mjs'
import { recipePath } from './recipe.mjs'

export const SOURCE_FILE = 'SOURCE.json'

export function rawDir(dataDir, id) {
  return join(dataDir, 'raw', id)
}

export async function readSource(dataDir, id) {
  const p = join(rawDir(dataDir, id), SOURCE_FILE)
  if (!(await exists(p))) return null
  return JSON.parse(await readFile(p, 'utf8'))
}

/**
 * Fetch everything a recipe needs. Files already present (and matching a
 * published checksum, where there is one) are kept unless `force`.
 */
export async function fetchRecipe(recipe, { dataDir, force = false, log = console.log } = {}) {
  const dir = rawDir(dataDir, recipe.id)
  await mkdir(dir, { recursive: true })
  const prev = (await readSource(dataDir, recipe.id)) || { files: [] }
  const s = recipe.source
  const source = {
    recipe: recipe.id,
    type: s.type,
    fetched: new Date().toISOString(),
    attribution: recipe.attribution || (s.type.startsWith('ncbi') ? NCBI_ATTRIBUTION : undefined),
    files: [],
  }

  // Plan: [{ role, url, name, md5? }]
  let plan = []
  if (s.type === 'ncbi-assembly') {
    const asm = await resolveAssemblyDir(s.accession)
    source.accession = s.accession
    source.assembly_name = asm.assemblyName
    source.base_url = asm.url
    const md5s = parseMd5Checksums(await fetchText(asm.url + '/md5checksums.txt'))
    plan = assemblyFiles(asm.prefix, { genbank: !!s.genbank }).map((f) => ({
      ...f,
      url: `${asm.url}/${f.name}`,
      md5: md5s.get(f.name),
    }))
  } else if (s.type === 'ncbi-nuccore') {
    source.accessions = s.accessions
    const roles = s.include || ['fasta', 'genbank', 'gff3']
    for (const acc of s.accessions) {
      const urls = nuccoreUrls(acc)
      const ext = { fasta: 'fa', genbank: 'gb', gff3: 'gff3' }
      for (const role of roles) plan.push({ role, url: urls[role], name: `${acc}.${ext[role]}` })
    }
  } else if (s.type === 'url') {
    plan = s.files.map((f) => ({ ...f, name: f.name || basename(new URL(f.url).pathname) }))
  } else if (s.type === 'local') {
    // Nothing to download: record what the local files are, so a later
    // prepare can tell if they changed.
    for (const role of ['fasta', 'gff3', 'genbank', 'assembly_report']) {
      if (!s[role]) continue
      const path = recipePath(recipe, s[role])
      source.files.push({ role, path, sha256: await hashFile(path) })
    }
    for (const t of recipe.tracks || []) {
      if (t.from !== 'bed') continue
      const path = recipePath(recipe, t.file)
      source.files.push({ role: 'bed', track: t.id, path, sha256: await hashFile(path) })
    }
    await writeFile(join(dir, SOURCE_FILE), JSON.stringify(source, null, 2) + '\n')
    log(`${recipe.id}: local files recorded in ${join(dir, SOURCE_FILE)}`)
    return source
  }

  for (const f of plan) {
    const dest = join(dir, f.name)
    const old = prev.files.find((x) => x.name === f.name)
    if (!force && old && (await exists(dest)) && (!f.md5 || old.md5 === f.md5)) {
      log(`  have ${f.name}`)
      source.files.push(old)
      continue
    }
    log(`  get  ${f.url}`)
    const got = await download(withKey(f.url), dest, { log })
    if (f.md5 && got.md5 !== f.md5) throw new Error(`${f.name}: md5 ${got.md5} does not match published ${f.md5}`)
    source.files.push({
      role: f.role,
      name: f.name,
      url: f.url,
      bytes: got.bytes,
      sha256: got.sha256,
      md5: got.md5,
      md5_verified: !!f.md5,
      ...(f.track ? { track: f.track } : {}),
    })
    // Stay well under NCBI's request rate limit.
    if (s.type.startsWith('ncbi')) await sleep(process.env.NCBI_API_KEY ? 150 : 400)
  }
  await writeFile(join(dir, SOURCE_FILE), JSON.stringify(source, null, 2) + '\n')
  log(`${recipe.id}: ${source.files.length} files in ${dir}`)
  return source
}

/** Absolute paths of a fetched source's files with a given role. */
export function filesWithRole(source, dataDir, role) {
  return source.files
    .filter((f) => f.role === role)
    .map((f) => ({ ...f, abs: f.path || join(rawDir(dataDir, source.recipe), f.name) }))
}
