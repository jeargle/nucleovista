/**
 * Tiled data model (docs/design.md, "Data model").
 *
 * A tile source serves data for (track, seq, level, index). Levels are listed
 * finest first, as in the genome manifest: `{ bin, tile_bins }`, where `bin`
 * is bp per bin and each tile holds `tile_bins` bins.
 *
 * Tile source interface (a real backend client will implement the same):
 *
 *   source.manifest()                          -> Promise<manifest>
 *   source.tile({ track, seq, level, index },
 *               { signal })                    -> Promise<{ data, bytes }>
 */

export function tileSpan(level) {
  return level.bin * level.tile_bins
}

/**
 * The level to draw at for a given zoom: the coarsest level whose bins are
 * no wider than a pixel, so we never draw with less detail than the screen
 * can show. Any zoom between two levels is drawn from the finer one, scaled.
 */
export function chooseLevel(levels, bpPerPx) {
  let li = 0
  for (let i = 1; i < levels.length; i++) if (levels[i].bin <= bpPerPx) li = i
  return li
}

export function tileCount(level, seqLength) {
  return Math.max(1, Math.ceil(seqLength / tileSpan(level)))
}

/** Inclusive tile index range at `level` covering [start, end). */
export function tileRange(level, seqLength, start, end) {
  const span = tileSpan(level)
  const last = tileCount(level, seqLength) - 1
  const i0 = Math.max(0, Math.floor(start / span))
  const i1 = Math.min(last, Math.floor((Math.max(start, end) - 1e-9) / span))
  return [Math.min(i0, last), Math.max(i1, 0)]
}

export function tileKey(track, seq, li, index) {
  return `${track}|${seq}|${li}|${index}`
}

/**
 * Least-recently-used cache with a byte budget. Pinned keys are never
 * evicted, and eviction skips any key in the `protect` set passed to
 * `evict()` (the tiles the view currently wants), so a visible tile is never
 * dropped.
 */
export class LRUCache {
  constructor(budgetBytes = 16 << 20) {
    this.budget = budgetBytes
    this.map = new Map() // key -> { value, bytes }, oldest first
    this.bytes = 0
    this.pinned = new Set()
    this.onEvict = null
  }

  get size() {
    return this.map.size
  }

  has(key) {
    return this.map.has(key)
  }

  /** Get and mark as recently used. */
  get(key) {
    const e = this.map.get(key)
    if (!e) return undefined
    this.map.delete(key)
    this.map.set(key, e)
    return e.value
  }

  /** Get without touching recency. */
  peek(key) {
    const e = this.map.get(key)
    return e ? e.value : undefined
  }

  set(key, value, bytes = 1) {
    const old = this.map.get(key)
    if (old) {
      this.bytes -= old.bytes
      this.map.delete(key)
    }
    this.map.set(key, { value, bytes })
    this.bytes += bytes
  }

  pin(key) {
    this.pinned.add(key)
  }

  unpin(key) {
    this.pinned.delete(key)
  }

  evict(protect = new Set()) {
    if (this.bytes <= this.budget) return
    for (const [key, e] of this.map) {
      if (this.bytes <= this.budget) break
      if (this.pinned.has(key) || protect.has(key)) continue
      this.map.delete(key)
      this.bytes -= e.bytes
      if (this.onEvict) this.onEvict(key)
    }
  }
}

/**
 * Loads tiles from a source into an LRU cache.
 *
 * The view calls `want(requests)` with everything it would like loaded,
 * in priority order. Queued requests that are no longer wanted are dropped
 * (the view moved on). Requests already in flight finish and are cached if
 * they are still anywhere in the wish list (a flick back the other way often
 * needs them); in-flight requests that fell out of it entirely are aborted
 * when more urgent work is waiting, so a jump doesn't queue behind them.
 */
export class TileManager {
  constructor(source, { concurrency = 6, budgetBytes } = {}) {
    this.source = source
    this.concurrency = concurrency
    this.cache = new LRUCache(budgetBytes)
    this.queue = [] // pending requests, highest priority first
    this.inflight = new Map() // key -> promise
    this.wanted = new Set()
    this.displayed = new Set() // keys the view is drawing right now (incl. stand-ins)
    this.levels = null
    this.onLoad = null // called with the request when a tile arrives
    this.cache.onEvict = (key) => this.onEvict && this.onEvict(key)
    this.onEvict = null
    this.loaded = 0
    this.aborted = 0
  }

  setLevels(levels) {
    this.levels = levels
  }

  /** Cached tile data, or undefined. Marks it recently used. */
  get(key) {
    return this.cache.get(key)
  }

  /**
   * Best cached stand-in for a missing tile: the nearest coarser level
   * whose single tile covers all of the missing one. Returns
   * `{ li, index, key, tile }` or null.
   */
  findCovering(track, seq, li, index) {
    const levels = this.levels
    const span = tileSpan(levels[li])
    const start = index * span
    const end = start + span
    for (let l = li + 1; l < levels.length; l++) {
      const s = tileSpan(levels[l])
      const j = Math.floor(start / s)
      if (Math.floor((end - 1) / s) !== j) continue
      const key = tileKey(track, seq, l, j)
      const tile = this.cache.get(key)
      if (tile) return { li: l, index: j, key, tile }
    }
    return null
  }

  /**
   * Load these tiles (if not cached) and keep them resident. Resolves when
   * all are cached. Used for the always-resident coarsest level.
   */
  async ensurePinned(requests) {
    for (const r of requests) this.cache.pin(r.key)
    await Promise.all(requests.map((r) => this._load(r)))
  }

  /** Replace the wish list. `requests` must be sorted by priority. */
  want(requests) {
    this.wanted = new Set(requests.map((r) => r.key))
    this.queue = requests.filter((r) => !this.cache.has(r.key) && !this.inflight.has(r.key))
    if (this.queue.length) {
      for (const [key, f] of this.inflight) {
        if (!this.wanted.has(key) && !this.cache.pinned.has(key)) f.abort.abort()
      }
    }
    this._pump()
  }

  get stats() {
    return {
      cached: this.cache.size,
      bytes: this.cache.bytes,
      inflight: this.inflight.size,
      queued: this.queue.length,
      loaded: this.loaded,
      aborted: this.aborted,
    }
  }

  _pump() {
    while (this.inflight.size < this.concurrency && this.queue.length) {
      const r = this.queue.shift()
      if (this.cache.has(r.key) || this.inflight.has(r.key)) continue
      this._load(r)
    }
  }

  _load(r) {
    if (this.cache.has(r.key)) return Promise.resolve()
    if (this.inflight.has(r.key)) return this.inflight.get(r.key).promise
    const abort = new AbortController()
    const done = () => {
      if (this.inflight.get(r.key) === entry) this.inflight.delete(r.key)
      this._pump()
    }
    const promise = this.source
      .tile({ track: r.track, seq: r.seq, level: r.li, index: r.index }, { signal: abort.signal })
      .then(
        ({ data, bytes }) => {
          this.cache.set(r.key, data, bytes)
          this.loaded++
          this.cache.evict(new Set([...this.wanted, ...this.displayed]))
          done()
          if (this.onLoad) this.onLoad(r)
        },
        (err) => {
          if (!abort.signal.aborted) console.warn('tile failed', r.key, err)
          else this.aborted++
          done()
        },
      )
    const entry = { promise, abort }
    this.inflight.set(r.key, entry)
    return promise
  }
}

/**
 * Decide which tiles to load for a view, in priority order.
 *
 *   tier 0  visible tiles at the drawing level
 *   tier 1  the prefetch margin, extended along the predicted coast and
 *           around any zoom target, nearest first
 *   tier 2  the next coarser level over the same span (zoom-out, and a
 *           better fallback than the coarsest level)
 *   tier 3  the next finer level around the view center, when the zoom is
 *           close enough to switch to it
 *
 * `coastBp` is the signed distance (bp) the view is predicted to travel,
 * from momentum or from the current drag speed. `targets` are extra
 * {start, end, bpPerPx} ranges to have ready (e.g. where a zoom animation is
 * heading).
 */
export function planTiles({
  levels,
  seq,
  seqLength,
  tracks,
  start,
  end,
  bpPerPx,
  coastBp = 0,
  targets = [],
  margin = 0.5,
  maxPathTiles = 48,
}) {
  const out = []
  const seen = new Set()
  const span = end - start
  const center = (start + end) / 2
  const push = (tier, li, a, b, distFrom) => {
    const [i0, i1] = tileRange(levels[li], seqLength, a, b)
    const ts = tileSpan(levels[li])
    const items = []
    for (let i = i0; i <= i1; i++) {
      const mid = (i + 0.5) * ts
      items.push({ i, dist: Math.abs(mid - distFrom) })
    }
    items.sort((x, y) => x.dist - y.dist)
    for (const { i, dist } of items.slice(0, maxPathTiles)) {
      for (const track of tracks) {
        const key = tileKey(track, seq, li, i)
        if (seen.has(key)) continue
        seen.add(key)
        out.push({ key, track, seq, li, index: i, tier, dist })
      }
    }
  }

  const li = chooseLevel(levels, bpPerPx)
  push(0, li, start, end, center)

  const m = span * margin
  let lo = start - m
  let hi = end + m
  if (coastBp < 0) lo = Math.min(lo, start + coastBp - m)
  if (coastBp > 0) hi = Math.max(hi, end + coastBp + m)
  push(1, li, lo, hi, center)
  for (const t of targets) {
    push(1, chooseLevel(levels, t.bpPerPx), t.start, t.end, (t.start + t.end) / 2)
  }

  if (li + 1 < levels.length) push(2, li + 1, start - m, end + m, center)

  if (li > 0 && bpPerPx < levels[li].bin * 4) {
    // Zooming in far enough to switch to level li - 1 shows width·bin bp.
    const half = ((span / bpPerPx) * levels[li].bin) / 2
    push(3, li - 1, Math.max(start, center - half), Math.min(end, center + half), center)
  }

  out.sort((a, b) => a.tier - b.tier || a.dist - b.dist)
  return out
}
