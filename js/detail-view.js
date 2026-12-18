/**
 * Detail view: the pan and zoom track view (#3 translation, #4 zoom).
 *
 * Plain SVG. Each loaded tile is drawn once into a <g> in <defs>, in the
 * tile's own coordinates (x in bp from the tile start). Every frame, each
 * visible tile slot is a clipped <svg> holding a <use> of that content with
 * a translate + horizontal scale, so panning and zooming only rewrite a few
 * transforms. A slot whose tile hasn't arrived shows the best cached coarser
 * tile, clipped to the slot, until the finer one lands: never a blank.
 *
 * Tracks can be hidden and shown again (#13) and reordered by dragging the
 * grip next to their label (#14). The vertical layout comes from layoutTracks
 * (js/track-layout.js) and is recomputed whenever the set of shown tracks or
 * their order changes.
 */
import { chooseLevel, planTiles, tileKey, tileRange, tileSpan } from './tiles.js'
import { Momentum, VelocityTracker, coastDistance, velocityForDistance } from './motion.js'
import { RULER_H, SEQ_H, ROW_H, dropIndex, layoutTracks, moveTrack, trackHeight } from './track-layout.js'

const SVGNS = 'http://www.w3.org/2000/svg'
const DEBUG_H = 14
const LETTER_MIN_PX = 9 // draw base letters at this many px per bp or more
const BASE_COLORS = { A: '#3c9a5f', C: '#3b6fc4', G: '#e0a030', T: '#d0453f' }
const OTHER_BASE_COLOR = '#b5b5b5'

export class DetailView {
  /**
   * @param {HTMLElement} container
   * @param {object} opts
   * @param {import('./viewstate.js').ViewState} opts.state
   * @param {import('./tiles.js').TileManager} opts.tiles
   * @param {object} opts.manifest
   * @param {object} [opts.momentum]  { model, friction } (see motion.js)
   * @param {boolean} [opts.debug]    outline stand-in tiles and show stats
   */
  constructor(container, { state, tiles, manifest, momentum = {}, debug = false }) {
    this.container = container
    this.state = state
    this.tiles = tiles
    this.levels = manifest.levels
    this.debug = debug
    this.momentum = new Momentum(momentum)
    this.tracker = new VelocityTracker()
    this.pointers = new Map()
    this.pinch = null
    this.zoomAnim = null
    this.reorder = null // the track drag in progress, if any
    this.content = new Map() // tile key -> { id, el }
    this._ids = 0
    this._dirty = true
    this._raf = 0
    this._lastT = 0
    this.stats = { frames: 0, slots: 0, fallbackSlots: 0, blankSlots: 0, framesWithBlank: 0 }

    /** Every track, shown or not, in manifest order. */
    this.tracks = manifest.tracks.map((t) => ({ ...t, y: 0, height: trackHeight(t), pool: [], texts: [] }))
    this.byId = new Map(this.tracks.map((t) => [t.id, t]))
    /** Top-to-bottom order of track ids; hidden tracks keep their place. */
    this.trackOrder = this.tracks.map((t) => t.id)
    this.hidden = new Set()
    /** The tracks currently drawn, top to bottom (set by _layout). */
    this.shown = []
    this.height = RULER_H
    this._trackListeners = new Set()

    this._build()
    tiles.onLoad = () => this._invalidate()
    tiles.onEvict = (key) => this._dropContent(key)
    this._unsubscribe = state.subscribe(() => this._invalidate())
    this._resize = new ResizeObserver(() => state.setWidth(this.svg.clientWidth || container.clientWidth))
    this._resize.observe(container)
    state.setWidth(container.clientWidth)
  }

  destroy() {
    if (this.reorder) window.removeEventListener('keydown', this.reorder.onKey)
    this._unsubscribe()
    this._resize.disconnect()
    cancelAnimationFrame(this._raf)
    this.container.replaceChildren()
  }

  // ------------------------------------------------------------ commands ---

  zoomIn(factor = 2, anchorPx = this.state.width / 2) {
    this.zoomTo(this._targetBpPerPx() / factor, anchorPx)
  }

  zoomOut(factor = 2, anchorPx = this.state.width / 2) {
    this.zoomTo(this._targetBpPerPx() * factor, anchorPx)
  }

  /** Animate the zoom to `bpPerPx`, keeping screen x = `anchorPx` fixed. */
  zoomTo(bpPerPx, anchorPx = this.state.width / 2) {
    const s = this.state
    const target = Math.min(s.maxBpPerPx, Math.max(s.minBpPerPx, bpPerPx))
    this.zoomAnim = { target, anchor: anchorPx }
    this._kick()
  }

  /** Glide by a fraction of the view width (positive moves right). */
  glide(fraction) {
    this.zoomAnim = null
    this.momentum.start(velocityForDistance(-fraction * this.state.width, this.momentum.opts))
    this._kick()
  }

  showAll() {
    this.momentum.stop()
    this.zoomTo(this.state.maxBpPerPx)
  }

  // ----------------------------------------------------------- tracks ---

  /** Tracks currently drawn, top to bottom: [{ id, label, kind, ... }]. */
  shownTracks() {
    return this.shown.map(publicTrack)
  }

  /** Disabled tracks, in track order: the "pool" they can be restored from. */
  hiddenTracks() {
    return this.trackOrder.filter((id) => this.hidden.has(id)).map((id) => publicTrack(this.byId.get(id)))
  }

  isTrackShown(id) {
    return this.byId.has(id) && !this.hidden.has(id)
  }

  hideTrack(id) {
    this.setTrackShown(id, false)
  }

  showTrack(id) {
    this.setTrackShown(id, true)
  }

  /** Enable or disable one track. A shown-again track returns to its place. */
  setTrackShown(id, shown) {
    if (!this.byId.has(id)) throw new Error(`unknown track ${id}`)
    if (shown === !this.hidden.has(id)) return
    if (shown) this.hidden.delete(id)
    else this.hidden.add(id)
    this._layout()
  }

  /** Every track id, top to bottom, hidden ones included. */
  trackIds() {
    return [...this.trackOrder]
  }

  /**
   * Move a track so it becomes the `index`th shown track (0 = top). Hidden
   * tracks keep their place relative to their neighbours (see moveTrack in
   * js/track-layout.js).
   */
  moveTrack(id, index) {
    if (!this.byId.has(id)) throw new Error(`unknown track ${id}`)
    this.trackOrder = moveTrack(this.trackOrder, id, index, this.hidden)
    this._layout()
  }

  /**
   * Set the whole top-to-bottom order. Unknown ids are ignored and tracks
   * left out keep their current relative order at the bottom.
   */
  setTrackOrder(ids) {
    const known = [...new Set(ids)].filter((id) => this.byId.has(id))
    this.trackOrder = [...known, ...this.trackOrder.filter((id) => !known.includes(id))]
    this._layout()
  }

  /**
   * Call `fn({ shown, hidden })` whenever tracks are enabled, disabled or
   * reordered. Returns an unsubscribe function.
   */
  subscribeTracks(fn) {
    this._trackListeners.add(fn)
    return () => this._trackListeners.delete(fn)
  }

  /**
   * Recompute where each shown track sits, move the track groups, resize the
   * SVG and redraw. Hidden tracks keep their DOM (and slot pools) but are
   * detached, so they cost nothing and don't request tiles.
   */
  _layout() {
    const { shown, height } = layoutTracks(this.tracks, this.trackOrder, this.hidden)
    this.shown = shown.map(({ id, y }) => {
      const t = this.byId.get(id)
      t.y = y
      placeTrack(t, y)
      return t
    })
    this.trackLayer.replaceChildren(...this.shown.map((t) => t.g))
    this.height = height + (this.debug ? DEBUG_H : 0)
    this.svg.setAttribute('height', this.height)
    this.svg.style.height = `${this.height}px`
    this.debugText.setAttribute('y', this.height - 2)
    this._invalidate()
    const detail = { shown: this.shownTracks(), hidden: this.hiddenTracks() }
    for (const fn of this._trackListeners) fn(detail)
  }

  // ------------------------------------------------------------- DOM ---

  _build() {
    const svg = el('svg', { class: 'nv-detail-svg' })
    this.svg = svg
    this.defs = el('defs')
    svg.append(this.defs)
    this.ruler = el('g', { class: 'nv-ruler' })
    svg.append(this.ruler)
    this.rulerPool = []
    this.trackLayer = el('g', { class: 'nv-track-layer' })
    svg.append(this.trackLayer)
    for (const t of this.tracks) {
      t.g = el('g', { class: `nv-track nv-track-${t.kind}`, 'data-track': t.id })
      t.g.append(el('rect', { class: 'nv-track-bg', x: 0, y: 0, width: '100%', height: t.height }))
      t.tileLayer = el('g', { class: 'nv-tiles' })
      t.overlay = el('g', { class: 'nv-overlay' })
      const label = el('text', { class: 'nv-track-label', x: 34, y: 2 })
      label.textContent = t.label
      t.labelEl = label
      t.g.append(t.tileLayer, t.overlay, label)
      if (t.kind === 'sequence') {
        t.g.append(el('line', { class: 'nv-midline', x1: 0, x2: '100%', y1: SEQ_H / 2, y2: SEQ_H / 2 }))
      }
      t.g.append(this._hideButton(t), this._moveHandle(t))
    }
    this.debugText = el('text', { class: 'nv-debug', x: 4 })
    if (this.debug) svg.append(this.debugText)
    this.container.append(svg)
    this.container.classList.add('nv-detail')
    if (this.debug) this.container.classList.add('nv-debug-on')
    this.container.tabIndex = 0
    this._bindInput()
    this._layout()
  }

  /** The × before a track's label that disables the track. */
  _hideButton(t) {
    const b = el('g', {
      class: 'nv-track-hide',
      role: 'button',
      tabindex: 0,
      'aria-label': `Hide track ${t.label}`,
      transform: 'translate(2,1)',
    })
    const title = el('title')
    title.textContent = `Hide ${t.label} (restore it from Hidden tracks)`
    b.append(title, el('rect', { width: 13, height: 13, rx: 2 }), el('path', { d: 'M4 4l5 5M9 4l-5 5' }))
    // Keep a press on the button from starting a drag or a double-click zoom.
    for (const type of ['pointerdown', 'dblclick']) b.addEventListener(type, (e) => e.stopPropagation())
    b.addEventListener('click', (e) => {
      e.stopPropagation()
      this.hideTrack(t.id)
      this.container.focus({ preventScroll: true })
    })
    b.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      e.preventDefault()
      e.stopPropagation()
      this.hideTrack(t.id)
      this.container.focus({ preventScroll: true })
    })
    return b
  }

  /**
   * The grip after the × that reorders the track: drag it up or down, or
   * focus it and press ↑ / ↓. The drag itself is driven from the SVG's
   * pointer handlers (see _bindInput), which hold the pointer capture.
   */
  _moveHandle(t) {
    const b = el('g', {
      class: 'nv-track-move',
      role: 'button',
      tabindex: 0,
      'aria-label': `Move track ${t.label} (drag, or press up and down arrows)`,
      transform: 'translate(17,1)',
    })
    const title = el('title')
    title.textContent = `Drag to move ${t.label} up or down (or focus and press ↑ ↓)`
    let dots = ''
    for (const y of [3.5, 6.5, 9.5]) for (const x of [4.5, 8.5]) dots += `M${x} ${y}h0.01`
    b.append(title, el('rect', { width: 13, height: 13, rx: 2 }), el('path', { d: dots }))
    b.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return
      e.stopPropagation()
      e.preventDefault()
      this._startReorder(t, e)
    })
    b.addEventListener('dblclick', (e) => e.stopPropagation())
    b.addEventListener('keydown', (e) => {
      const step = { ArrowUp: -1, ArrowDown: 1 }[e.key]
      if (!step || e.metaKey || e.ctrlKey || e.altKey) return
      e.preventDefault()
      e.stopPropagation()
      const i = this.shown.indexOf(t)
      if (i + step < 0 || i + step >= this.shown.length) return
      this.moveTrack(t.id, i + step)
      b.focus({ preventScroll: true }) // re-attaching the group drops focus
    })
    return b
  }

  _startReorder(t, e) {
    this._endReorder(false)
    try {
      this.svg.setPointerCapture(e.pointerId)
    } catch {
      // Synthetic events (tests) have no active pointer to capture.
    }
    this.momentum.stop()
    this.zoomAnim = null
    const top = this.svg.getBoundingClientRect().top
    this.reorder = {
      track: t,
      pointerId: e.pointerId,
      grabDy: e.clientY - top - t.y,
      // Drop targets are judged against the layout from before the drag.
      before: this.shown.map(({ id, y, height }) => ({ id, y, height })),
      index: this.shown.indexOf(t),
    }
    // Esc puts the track back, wherever focus happens to be.
    this.reorder.onKey = (k) => {
      if (k.key !== 'Escape') return
      k.preventDefault()
      this._endReorder(false)
    }
    window.addEventListener('keydown', this.reorder.onKey)
    this.svg.classList.add('nv-reordering')
    t.g.classList.add('nv-dragging')
    this.trackLayer.append(t.g) // draw it above the others
  }

  _moveReorder(e) {
    const r = this.reorder
    const t = r.track
    const top = this.svg.getBoundingClientRect().top
    // Keep it inside the track area: the view clips anything outside.
    const last = r.before[r.before.length - 1]
    const hi = Math.max(RULER_H, last.y + last.height - t.height)
    const y = Math.min(hi, Math.max(RULER_H, e.clientY - top - r.grabDy))
    placeTrack(t, y)
    const index = dropIndex(r.before, t.id, y)
    if (index === r.index) return
    r.index = index
    // Slide the other tracks out of the way to show where it would land.
    const order = moveTrack(this.trackOrder, t.id, index, this.hidden)
    for (const s of layoutTracks(this.tracks, order, this.hidden).shown) {
      if (s.id !== t.id) placeTrack(this.byId.get(s.id), s.y)
    }
  }

  /** Finish a track drag: drop it where it is, or put it back (`commit` false). */
  _endReorder(commit) {
    const r = this.reorder
    if (!r) return
    this.reorder = null
    window.removeEventListener('keydown', r.onKey)
    this.svg.classList.remove('nv-reordering')
    r.track.g.classList.remove('nv-dragging')
    if (commit) this.moveTrack(r.track.id, r.index)
    else this._layout()
  }

  /** The <g> in <defs> holding a tile's drawing; built on first use. */
  _contentId(track, key, data, li) {
    let c = this.content.get(key)
    if (!c) {
      const id = `nvt${++this._ids}`
      const g = el('g', { id })
      if (track.kind === 'sequence') {
        if (data.bases !== undefined) drawBases(g, data)
        else drawGC(g, data, this.levels[li].bin)
      } else {
        drawFeatures(g, data)
      }
      this.defs.append(g)
      c = { id, el: g }
      this.content.set(key, c)
    }
    return c.id
  }

  _dropContent(key) {
    const c = this.content.get(key)
    if (!c) return
    c.el.remove()
    this.content.delete(key)
  }

  // -------------------------------------------------------- animation ---

  _invalidate() {
    this._dirty = true
    this._kick()
  }

  _kick() {
    if (!this._raf) this._raf = requestAnimationFrame((t) => this._tick(t))
  }

  _tick(t) {
    this._raf = 0
    const dt = this._lastT ? Math.min(0.05, (t - this._lastT) / 1000) : 1 / 60
    this._lastT = t
    const s = this.state

    if (this.momentum.active) {
      const dx = this.momentum.step(dt)
      const moved = s.panBy(dx)
      if (Math.abs(moved) + 1e-6 < Math.abs(dx)) this.momentum.stop() // hit an end
    }
    if (this.zoomAnim) {
      const { target, anchor } = this.zoomAnim
      const cur = Math.log(s.bpPerPx)
      const goal = Math.log(target)
      let next = cur + (goal - cur) * (1 - Math.exp(-dt / 0.08))
      if (Math.abs(goal - next) < 2e-3) {
        next = goal
        this.zoomAnim = null
      }
      s.setZoom(Math.exp(next), anchor)
    }
    if (this._dirty) this.render()

    if (this.momentum.active || this.zoomAnim) this._kick()
    else this._lastT = 0
  }

  _targetBpPerPx() {
    return this.zoomAnim ? this.zoomAnim.target : this.state.bpPerPx
  }

  // ----------------------------------------------------------- render ---

  render() {
    this._dirty = false
    const s = this.state
    if (s.seq === null) return
    const { start, end, bpPerPx, width, seq, seqLength } = s
    const li = chooseLevel(this.levels, bpPerPx)

    // Where are we heading? Momentum knows its stop point; a drag in
    // progress is treated as if released now.
    let coastPx = 0
    if (this.momentum.active) coastPx = this.momentum.remaining()
    else if (this.pointers.size === 1) {
      coastPx = coastDistance(this.tracker.velocity(performance.now()), this.momentum.opts)
    }
    const targets = []
    if (this.zoomAnim) {
      const { target, anchor } = this.zoomAnim
      const a = start + anchor * bpPerPx
      targets.push({ start: a - anchor * target, end: a + (width - anchor) * target, bpPerPx: target })
    }
    this.tiles.want(
      planTiles({
        levels: this.levels,
        seq,
        seqLength,
        tracks: this.shown.map((t) => t.id),
        start,
        end,
        bpPerPx,
        coastBp: -coastPx * bpPerPx,
        targets,
      }),
    )

    const frame = { slots: 0, fallback: 0, blank: 0 }
    const displayed = new Set()
    for (const t of this.shown) {
      const drawn = this._drawTrack(t, li, frame, displayed)
      if (t.kind === 'sequence') this._drawLetters(t, li, drawn)
      else this._drawLabels(t, drawn)
    }
    this.tiles.displayed = displayed
    this._drawRuler()

    const st = this.stats
    st.frames++
    st.slots = frame.slots
    st.fallbackSlots = frame.fallback
    st.blankSlots = frame.blank
    if (frame.blank) st.framesWithBlank++
    if (this.debug) {
      const ts = this.tiles.stats
      const lv = this.levels[li]
      this.debugText.textContent =
        `level ${li} (bin ${lv.bin} bp) · ${bpPerPx.toFixed(3)} bp/px · ` +
        `tiles cached ${ts.cached}, in flight ${ts.inflight}, queued ${ts.queued}, aborted ${ts.aborted} · ` +
        `stand-ins ${frame.fallback} · blank ${frame.blank} (frames with blank: ${st.framesWithBlank})`
    }
  }

  _drawTrack(t, li, frame, displayed) {
    const { start, end, bpPerPx, seq, seqLength } = this.state
    const lv = this.levels[li]
    const span = tileSpan(lv)
    const [i0, i1] = tileRange(lv, seqLength, start, end)
    const k = 1 / bpPerPx
    const drawn = []
    let n = 0
    for (let i = i0; i <= i1; i++) {
      const key = tileKey(t.id, seq, li, i)
      let src = null
      const tile = this.tiles.get(key)
      if (tile) src = { li, key, tile }
      else src = this.tiles.findCovering(t.id, seq, li, i)
      if (!src) {
        frame.blank++
        continue
      }
      frame.slots++
      const fallback = src.li !== li
      if (fallback) frame.fallback++
      displayed.add(src.key)
      drawn.push(src.tile)

      const slotStart = i * span
      const slotEnd = Math.min(seqLength, slotStart + span)
      const sx = (slotStart - start) * k
      const slot = this._slot(t, n++)
      setAttrs(slot.svg, { x: sx, width: Math.max(0, (slotEnd - slotStart) * k) })
      const href = '#' + this._contentId(t, src.key, src.tile, src.li)
      if (slot.href !== href) {
        slot.use.setAttribute('href', href)
        slot.href = href
      }
      slot.use.setAttribute('transform', `translate(${(src.tile.start - slotStart) * k},0) scale(${k},1)`)
      if (slot.fallback !== fallback) {
        slot.svg.classList.toggle('nv-standin', fallback)
        slot.fallback = fallback
      }
      if (slot.hidden) {
        slot.svg.style.display = ''
        slot.hidden = false
      }
    }
    for (let j = n; j < t.pool.length; j++) {
      const slot = t.pool[j]
      if (!slot.hidden) {
        slot.svg.style.display = 'none'
        slot.hidden = true
      }
    }
    return drawn
  }

  _slot(t, n) {
    let slot = t.pool[n]
    if (!slot) {
      const svg = el('svg', { class: 'nv-slot', y: 0, height: t.height, overflow: 'hidden' })
      const use = el('use')
      svg.append(el('rect', { class: 'nv-standin-mark', width: '100%', height: '100%' }), use)
      t.tileLayer.append(svg)
      slot = { svg, use, href: null, fallback: false, hidden: false }
      t.pool[n] = slot
    }
    return slot
  }

  /** Base letters, when zoomed in far enough to read them. */
  _drawLetters(t, li, drawn) {
    const { start, end, bpPerPx } = this.state
    const k = 1 / bpPerPx
    const texts = []
    if (li === 0 && k >= LETTER_MIN_PX) {
      for (const tile of drawn) {
        if (tile.bases === undefined) continue
        const a = Math.max(tile.start, Math.floor(start))
        const b = Math.min(tile.end, Math.ceil(end))
        for (let p = a; p < b; p++) {
          texts.push({ x: (p + 0.5 - start) * k, text: tile.bases[p - tile.start] })
        }
      }
    }
    this._placeTexts(t, texts, SEQ_H / 2 + 4, 'nv-base')
  }

  /** Gene names, centered on the visible part of each gene if it fits. */
  _drawLabels(t, drawn) {
    const { start, bpPerPx, width } = this.state
    const k = 1 / bpPerPx
    const seen = new Set()
    const texts = []
    for (const tile of drawn) {
      for (const f of tile.features || []) {
        if (seen.has(f.id)) continue
        seen.add(f.id)
        const x0 = Math.max(0, (f.start - start) * k)
        const x1 = Math.min(width, (f.end - start) * k)
        const text = f.strand === '-' ? `‹ ${f.name}` : f.strand === '+' ? `${f.name} ›` : f.name
        if (x1 - x0 < text.length * 6 + 6) continue
        texts.push({ x: (x0 + x1) / 2, y: f.row * ROW_H + 8, text })
      }
    }
    this._placeTexts(t, texts, 0, 'nv-label')
  }

  _placeTexts(t, items, y, cls) {
    const pool = t.texts
    for (let i = 0; i < items.length; i++) {
      let node = pool[i]
      if (!node) {
        node = el('text', { class: cls })
        t.overlay.append(node)
        pool[i] = node
      }
      node.setAttribute('x', items[i].x)
      node.setAttribute('y', items[i].y ?? y)
      if (node.textContent !== items[i].text) node.textContent = items[i].text
      node.style.display = ''
    }
    for (let i = items.length; i < pool.length; i++) pool[i].style.display = 'none'
  }

  _drawRuler() {
    const { start, end, bpPerPx } = this.state
    const step = niceStep(90 * bpPerPx)
    const ticks = []
    for (let p = Math.ceil(start / step) * step; p <= end; p += step) ticks.push(p)
    const pool = this.rulerPool
    for (let i = 0; i < ticks.length; i++) {
      let tick = pool[i]
      if (!tick) {
        const g = el('g', { class: 'nv-tick' })
        const line = el('line', { y1: RULER_H - 8, y2: RULER_H })
        const text = el('text', { y: RULER_H - 11 })
        g.append(line, text)
        this.ruler.append(g)
        tick = pool[i] = { g, text }
      }
      tick.g.setAttribute('transform', `translate(${(ticks[i] - start) / bpPerPx},0)`)
      tick.text.textContent = formatBp(ticks[i], step)
      // Keep labels at the edges inside the view.
      const x = (ticks[i] - start) / bpPerPx
      tick.text.setAttribute('text-anchor', x < 25 ? 'start' : x > this.state.width - 25 ? 'end' : 'middle')
      tick.g.style.display = ''
    }
    for (let i = ticks.length; i < pool.length; i++) pool[i].g.style.display = 'none'
  }

  // ------------------------------------------------------------ input ---

  _bindInput() {
    const svg = this.svg
    const localX = (e) => e.clientX - svg.getBoundingClientRect().left

    svg.addEventListener('pointerdown', (e) => {
      if (this.reorder) return
      if (e.pointerType === 'mouse' && e.button !== 0) return
      try {
        svg.setPointerCapture(e.pointerId)
      } catch {
        // Synthetic events (tests) have no active pointer to capture.
      }
      this.container.focus({ preventScroll: true })
      this.momentum.stop()
      this.zoomAnim = null
      this.pointers.set(e.pointerId, { x: localX(e), y: e.clientY })
      this.tracker.reset()
      this.tracker.add(e.timeStamp, localX(e))
      this.pinch = this.pointers.size === 2 ? pinchOf(this.pointers) : null
      svg.classList.add('nv-grabbing')
    })

    svg.addEventListener('pointermove', (e) => {
      if (this.reorder) {
        if (e.pointerId === this.reorder.pointerId) this._moveReorder(e)
        return
      }
      const p = this.pointers.get(e.pointerId)
      if (!p) return
      const x = localX(e)
      const dx = x - p.x
      p.x = x
      p.y = e.clientY
      if (this.pointers.size === 1) {
        this.state.panBy(dx)
        this.tracker.add(e.timeStamp, x)
      } else if (this.pointers.size === 2 && this.pinch) {
        const now = pinchOf(this.pointers)
        this.state.panBy(now.mid - this.pinch.mid)
        this.state.zoomAt(now.dist / this.pinch.dist, now.mid)
        this.pinch = now
      }
    })

    const end = (e) => {
      if (this.reorder?.pointerId === e.pointerId) return this._endReorder(e.type === 'pointerup')
      if (!this.pointers.delete(e.pointerId)) return
      if (this.pointers.size === 0) {
        svg.classList.remove('nv-grabbing')
        this.momentum.start(e.type === 'pointerup' ? this.tracker.velocity(e.timeStamp) : 0)
        this._invalidate()
      } else {
        // Pinch became a one-finger drag: restart velocity tracking.
        const [rest] = this.pointers.values()
        this.tracker.reset()
        this.tracker.add(e.timeStamp, rest.x)
        this.pinch = null
      }
    }
    svg.addEventListener('pointerup', end)
    svg.addEventListener('pointercancel', end)

    svg.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault()
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.state.width : 1
        const dx = e.deltaX * unit
        const dy = e.deltaY * unit
        const x = localX(e)
        if (e.ctrlKey) {
          // Trackpad pinch (and ctrl+wheel): follow the fingers directly.
          this.zoomAnim = null
          this.state.zoomAt(Math.exp(-dy * 0.01), x)
        } else if (e.shiftKey || Math.abs(dx) > Math.abs(dy)) {
          // Horizontal scroll: trackpads already supply their own momentum.
          this.momentum.stop()
          this.state.panBy(-(e.shiftKey && !dx ? dy : dx))
        } else {
          this.zoomTo(this._targetBpPerPx() * Math.exp(dy * 0.002), x)
        }
      },
      { passive: false },
    )

    svg.addEventListener('dblclick', (e) => {
      if (e.shiftKey) this.zoomOut(2, localX(e))
      else this.zoomIn(2, localX(e))
    })

    this.container.addEventListener('keydown', (e) => {
      const handled = {
        ArrowLeft: () => this.glide(-0.3),
        ArrowRight: () => this.glide(0.3),
        '+': () => this.zoomIn(),
        '=': () => this.zoomIn(),
        '-': () => this.zoomOut(),
        _: () => this.zoomOut(),
        0: () => this.showAll(),
      }[e.key]
      if (handled && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        handled()
      }
    })
  }
}

// ---------------------------------------------------------- drawing ---

/** Level 0: one colored bar per base, one path per base type. */
function drawBases(g, data) {
  const paths = {}
  const s = data.bases
  let i = 0
  while (i < s.length) {
    const b = s[i]
    let j = i + 1
    while (j < s.length && s[j] === b) j++
    const color = BASE_COLORS[b] || OTHER_BASE_COLOR
    paths[color] = (paths[color] || '') + `M${i} 0h${j - i}v${SEQ_H}h${i - j}z`
    i = j
  }
  for (const [fill, d] of Object.entries(paths)) g.append(el('path', { d, fill }))
}

/** Coarser levels: GC fraction per bin as bars. */
function drawGC(g, data, bin) {
  let d = ''
  const len = data.end - data.start
  data.gc.forEach((gc, j) => {
    if (gc === null) return
    const x = j * bin
    const w = Math.min(bin, len - x)
    const y = SEQ_H * (1 - gc)
    d += `M${x} ${SEQ_H}V${y.toFixed(1)}h${w}V${SEQ_H}z`
  })
  g.append(el('path', { class: 'nv-gc', d }))
}

/** Gene models: intron line, thin UTR blocks, thick CDS blocks. */
function drawFeatures(g, data) {
  const ts = data.start
  const d = { '+': { line: '', thin: '', thick: '' }, '-': { line: '', thin: '', thick: '' } }
  for (const f of data.features) {
    const p = d[f.strand === '-' ? '-' : '+']
    const top = f.row * ROW_H + 10
    const mid = top + 6
    p.line += `M${f.start - ts} ${mid}H${f.end - ts}`
    for (const [a, b] of f.blocks) {
      p.thin += `M${a - ts} ${mid - 3}h${b - a}v6h${a - b}z`
      const ta = Math.max(a, f.thickStart)
      const tb = Math.min(b, f.thickEnd)
      if (tb > ta) p.thick += `M${ta - ts} ${top}h${tb - ta}v12h${ta - tb}z`
    }
  }
  for (const [strand, p] of Object.entries(d)) {
    const cls = strand === '-' ? 'nv-minus' : 'nv-plus'
    if (p.line) g.append(el('path', { class: `nv-intron ${cls}`, d: p.line }))
    if (p.thin) g.append(el('path', { class: `nv-utr ${cls}`, d: p.thin }))
    if (p.thick) g.append(el('path', { class: `nv-cds ${cls}`, d: p.thick }))
  }
}

// ---------------------------------------------------------- helpers ---

/** Put a track's group at `y`. A CSS transform, so moves can be animated. */
function placeTrack(t, y) {
  t.g.style.transform = `translate(0px, ${y}px)`
}

function publicTrack(t) {
  const { id, kind, label } = t
  return { id, kind, label }
}

function el(tag, attrs = {}) {
  const node = document.createElementNS(SVGNS, tag)
  setAttrs(node, attrs)
  return node
}

function setAttrs(node, attrs) {
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
}

function pinchOf(pointers) {
  const [a, b] = [...pointers.values()]
  return { mid: (a.x + b.x) / 2, dist: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)) }
}

/** 1, 2 or 5 times a power of ten, at least `raw`, never below 1 bp. */
export function niceStep(raw) {
  if (raw <= 1) return 1
  const p = 10 ** Math.floor(Math.log10(raw))
  for (const m of [1, 2, 5, 10]) if (m * p >= raw) return m * p
  return 10 * p
}

/** Tick label: plain bp, or kb/Mb with as many decimals as the step needs. */
export function formatBp(p, step) {
  if (step >= 1e6 || (p >= 1e6 && step >= 1e5)) return `${trim(p / 1e6, step / 1e6)} Mb`
  if (step >= 1e3) return `${trim(p / 1e3, step / 1e3)} kb`
  return p.toLocaleString('en-US')
}

function trim(v, stepUnits) {
  const decimals = Math.max(0, -Math.floor(Math.log10(stepUnits) + 1e-9))
  return v.toFixed(decimals)
}
