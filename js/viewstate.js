/**
 * Shared view state: the detail view's visible range on the current sequence.
 *
 * This is the one piece of state the overview, circular view, navigation
 * panel and info panel will link through (see docs/design.md, "Views").
 * Anything can subscribe; the detail view is just the main writer.
 *
 * The range is stored as `start` (bp, may be fractional) plus `bpPerPx`
 * (zoom), with the view width in pixels. `end` is derived, so the range is
 * always [start, start + width * bpPerPx).
 */
export class ViewState {
  constructor({ minBpPerPx = 1 / 24 } = {}) {
    this.seq = null
    this.seqLength = 0
    this.width = 1
    this.start = 0
    this.bpPerPx = 1
    this.minBpPerPx = minBpPerPx
    this._subs = new Set()
  }

  get end() {
    return this.start + this.width * this.bpPerPx
  }

  /** Zoomed all the way out: the whole sequence fills the view. */
  get maxBpPerPx() {
    return Math.max(this.minBpPerPx, this.seqLength / this.width)
  }

  /** Plain snapshot handed to subscribers. */
  get range() {
    return {
      seq: this.seq,
      seqLength: this.seqLength,
      start: this.start,
      end: this.end,
      bpPerPx: this.bpPerPx,
      width: this.width,
    }
  }

  /**
   * Call `fn(range)` now and on every change. Returns an unsubscribe
   * function.
   */
  subscribe(fn) {
    this._subs.add(fn)
    if (this.seq !== null) fn(this.range)
    return () => this._subs.delete(fn)
  }

  /** Switch sequence and show all of it. */
  setSequence(name, length) {
    this.seq = name
    this.seqLength = length
    this.bpPerPx = this.maxBpPerPx
    this.start = 0
    this._changed(true)
  }

  /** Resize, keeping the left edge and the zoom where possible. */
  setWidth(width) {
    width = Math.max(1, width)
    if (width === this.width) return
    const wasFull = this.bpPerPx >= this.maxBpPerPx - 1e-9
    this.width = width
    if (wasFull) this.bpPerPx = this.maxBpPerPx
    this._changed(true)
  }

  /**
   * Move the view by `dx` screen pixels (positive moves the content right,
   * so the visible range moves left). Returns the distance actually moved,
   * which is less than asked when the view hits an end of the sequence.
   */
  panBy(dx) {
    const before = this.start
    this.start -= dx * this.bpPerPx
    this._changed(false)
    return (before - this.start) / this.bpPerPx
  }

  /**
   * Multiply the zoom by `factor` (> 1 zooms in) keeping the genomic
   * position under screen x = `anchorPx` fixed.
   */
  zoomAt(factor, anchorPx) {
    this.setZoom(this.bpPerPx / factor, anchorPx)
  }

  /** Set bp-per-pixel directly, anchored at screen x = `anchorPx`. */
  setZoom(bpPerPx, anchorPx = this.width / 2) {
    const anchorBp = this.start + anchorPx * this.bpPerPx
    this.bpPerPx = clamp(bpPerPx, this.minBpPerPx, this.maxBpPerPx)
    this.start = anchorBp - anchorPx * this.bpPerPx
    this._changed(false)
  }

  /** Show [start, end) as closely as the zoom limits allow. */
  setRange(start, end) {
    const center = (start + end) / 2
    this.bpPerPx = clamp((end - start) / this.width, this.minBpPerPx, this.maxBpPerPx)
    this.start = center - (this.width * this.bpPerPx) / 2
    this._changed(false)
  }

  _changed(force) {
    const prev = this._last
    this.bpPerPx = clamp(this.bpPerPx, this.minBpPerPx, this.maxBpPerPx)
    const span = this.width * this.bpPerPx
    this.start = clamp(this.start, 0, Math.max(0, this.seqLength - span))
    if (!force && prev && prev.start === this.start && prev.bpPerPx === this.bpPerPx) return
    this._last = { start: this.start, bpPerPx: this.bpPerPx }
    if (this.seq === null) return
    const range = this.range
    for (const fn of this._subs) fn(range)
  }
}

export function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x
}
