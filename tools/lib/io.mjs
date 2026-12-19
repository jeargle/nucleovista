// Small file and network helpers for the data tools. No dependencies.

import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createInterface } from 'node:readline'
import { createGunzip } from 'node:zlib'
import { dirname } from 'node:path'
import { pipeline } from 'node:stream/promises'

/** Async iterator over the lines of a file, gunzipping `.gz` files. */
export function readLines(path) {
  let input = createReadStream(path)
  if (path.endsWith('.gz')) input = input.pipe(createGunzip())
  return createInterface({ input, crlfDelay: Infinity })
}

export async function exists(path) {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

/** Hex digest of a file. */
export async function hashFile(path, algorithm = 'sha256') {
  const h = createHash(algorithm)
  await pipeline(createReadStream(path), h)
  return h.digest('hex')
}

/**
 * Line writer that respects backpressure. `write` returns a promise only
 * when the stream's buffer is full, so `await w.write(...)` is cheap.
 */
export function lineWriter(path) {
  const out = createWriteStream(path)
  let bytes = 0
  return {
    get bytes() {
      return bytes
    },
    write(s) {
      bytes += Buffer.byteLength(s)
      if (!out.write(s)) return new Promise((r) => out.once('drain', r))
    },
    close() {
      return new Promise((resolve, reject) => {
        out.on('error', reject)
        out.end(resolve)
      })
    },
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * Download `url` to `dest` (via a temporary file, so an interrupted download
 * never looks finished). Returns { bytes, sha256, md5 }. Retries network
 * errors and 429/5xx responses with backoff.
 */
export async function download(url, dest, { retries = 4, log = () => {} } = {}) {
  await mkdir(dirname(dest), { recursive: true })
  const tmp = dest + '.part'
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url)
      if (!res.ok) {
        const err = new Error(`${url}: HTTP ${res.status} ${res.statusText}`)
        err.retry = res.status === 429 || res.status >= 500
        throw err
      }
      const sha = createHash('sha256')
      const md5 = createHash('md5')
      let bytes = 0
      // A plain loop over the web stream, rather than Readable.fromWeb +
      // pipeline, which trips an undici assertion behind an HTTPS proxy.
      const out = createWriteStream(tmp)
      const closed = new Promise((resolve, reject) => {
        out.on('error', reject)
        out.on('close', resolve)
      })
      for await (const chunk of res.body) {
        sha.update(chunk)
        md5.update(chunk)
        bytes += chunk.length
        if (!out.write(chunk)) await new Promise((r) => out.once('drain', r))
      }
      out.end()
      await closed
      await rename(tmp, dest)
      return { bytes, sha256: sha.digest('hex'), md5: md5.digest('hex') }
    } catch (err) {
      await rm(tmp, { force: true })
      if (attempt >= retries || err.retry === false) throw err
      const wait = 1000 * 2 ** attempt
      log(`  retrying in ${wait / 1000}s: ${err.message}`)
      await sleep(wait)
    }
  }
}

/** GET a URL as text, with the same retry rules as `download`. */
export async function fetchText(url, { retries = 4 } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url)
      if (!res.ok) {
        const err = new Error(`${url}: HTTP ${res.status} ${res.statusText}`)
        err.retry = res.status === 429 || res.status >= 500
        throw err
      }
      // Read the body the same way `download` does (see the note there).
      const parts = []
      for await (const chunk of res.body) parts.push(chunk)
      return Buffer.concat(parts).toString('utf8')
    } catch (err) {
      if (attempt >= retries || err.retry === false) throw err
      await sleep(1000 * 2 ** attempt)
    }
  }
}
