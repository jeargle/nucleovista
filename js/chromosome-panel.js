/**
 * Linear chromosome panel (#23): the "overview" in docs/design.md.
 *
 * Sits directly above the detail view and is exactly as wide. It always shows
 * the whole current sequence, with a position ruler for the full length, and
 * marks the detail view's visible range. When that range is too narrow to
 * draw as a span at this scale (it would cover about one pixel), the span
 * collapses to a single position marker.
 *
 * Display-only for now: it reads the shared ViewState and never writes it.
 */
import { formatBp, niceStep } from './detail-view.js'

const SVGNS = 'http://www.w3.org/2000/svg'
const HEIGHT = 46
const RULER_Y = 14 // tick label baseline
const TICK_Y = 17 // top of tick marks
const BAR_Y = 24
const BAR_H = 12
const LABEL_GAP_PX = 90 // aim for a tick label about this often
/** Below this width in px the visible range is drawn as a single marker. */
export const MIN_SPAN_PX = 2

export class ChromosomePanel {
  /**
   * @param {HTMLElement} container
   * @param {object} opts
   * @param {import('./viewstate.js').ViewState} opts.state
   */
  constructor(container, { state }) {
    this.container = container
    this.state = state
    this._build()
    this._key = ''
    this._unsubscribe = state.subscribe((range) => this.render(range))
  }

  destroy() {
    this._unsubscribe()
    this.container.replaceChildren()
    this.container.classList.remove('nv-chrom')
  }

  _build() {
    const svg = el('svg', { class: 'nv-chrom-svg', height: HEIGHT, role: 'img' })
    svg.style.height = `${HEIGHT}px`
    this.svg = svg
    this.title = el('title')
    this.ruler = el('g', { class: 'nv-chrom-ruler' })
    this.bar = el('rect', { class: 'nv-chrom-bar', x: 0, y: BAR_Y, height: BAR_H, rx: BAR_H / 2 })
    this.span = el('rect', { class: 'nv-chrom-span', y: BAR_Y - 3, height: BAR_H + 6, rx: 2 })
    this.point = el('g', { class: 'nv-chrom-point' })
    this.point.append(
      el('line', { x1: 0, x2: 0, y1: BAR_Y - 4, y2: BAR_Y + BAR_H + 4 }),
      el('path', { d: `M-5,${BAR_Y - 9}L5,${BAR_Y - 9}L0,${BAR_Y - 3}Z` }),
    )
    svg.append(this.title, this.ruler, this.bar, this.span, this.point)
    this.tickPool = []
    this.container.append(svg)
    this.container.classList.add('nv-chrom')
  }

  render({ seq, seqLength, start, end, width }) {
    if (seq === null || !seqLength) return
    // The ruler only changes with the sequence or the width.
    const key = `${seq}|${seqLength}|${width}`
    if (key !== this._key) {
      this._key = key
      this.bar.setAttribute('width', width)
      this._drawRuler(seqLength, width)
    }

    const m = rangeMarker(start, end, seqLength, width)
    if (m.kind === 'span') {
      this.span.setAttribute('x', m.x0)
      this.span.setAttribute('width', m.x1 - m.x0)
      this.span.style.display = ''
      this.point.style.display = 'none'
    } else {
      this.point.setAttribute('transform', `translate(${m.x},0)`)
      this.point.style.display = ''
      this.span.style.display = 'none'
    }
    this.title.textContent = `${seq}: visible ${Math.floor(start) + 1}-${Math.ceil(end)} of ${seqLength} bp`
  }

  _drawRuler(seqLength, width) {
    const ticks = rulerTicks(seqLength, width)
    const pool = this.tickPool
    for (let i = 0; i < ticks.length; i++) {
      let t = pool[i]
      if (!t) {
        const g = el('g', { class: 'nv-tick' })
        const text = el('text', { y: RULER_Y })
        g.append(el('line', { y1: TICK_Y, y2: BAR_Y }), text)
        this.ruler.append(g)
        t = pool[i] = { g, text }
      }
      const { x, label, anchor } = ticks[i]
      t.g.setAttribute('transform', `translate(${x},0)`)
      t.text.textContent = label
      t.text.setAttribute('text-anchor', anchor)
      t.g.style.display = ''
    }
    for (let i = ticks.length; i < pool.length; i++) pool[i].g.style.display = 'none'
  }
}

/**
 * Where to draw the visible range [start, end) on a panel `width` px wide
 * showing [0, seqLength). Returns { kind: 'span', x0, x1 } or, when the span
 * would be narrower than `minPx`, { kind: 'point', x } at its centre.
 */
export function rangeMarker(start, end, seqLength, width, minPx = MIN_SPAN_PX) {
  const k = width / seqLength
  const x0 = Math.max(0, start * k)
  const x1 = Math.min(width, end * k)
  if (x1 - x0 < minPx) return { kind: 'point', x: ((start + end) / 2) * k }
  return { kind: 'span', x0, x1 }
}

/**
 * Ruler ticks covering the whole sequence: positions are multiples of a nice
 * step chosen so labels sit about LABEL_GAP_PX apart. Edge labels are anchored
 * inward so they stay inside the panel.
 */
export function rulerTicks(seqLength, width) {
  const step = niceStep((LABEL_GAP_PX * seqLength) / width)
  const ticks = []
  for (let p = 0; p <= seqLength; p += step) {
    const x = (p / seqLength) * width
    ticks.push({ pos: p, x, label: formatBp(p, step), anchor: x < 25 ? 'start' : x > width - 25 ? 'end' : 'middle' })
  }
  return ticks
}

export function el(tag, attrs = {}) {
  const node = document.createElementNS(SVGNS, tag)
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
  return node
}
