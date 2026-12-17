/**
 * Circular chromosome panel (#24): the "circular view" in docs/design.md.
 *
 * For circular sequences it takes the linear chromosome panel's place above
 * the detail view (see NucleoVista._mountOverview). The whole sequence is a
 * ring with position 0 at the top, running clockwise, and a position ruler
 * around the outside. The detail view's visible range is drawn as a wedge
 * from the centre out through the ring. When that range is too narrow to
 * draw as a wedge (its arc on the ring would cover about one pixel), the
 * wedge collapses to a single radial marker, as in the linear panel.
 *
 * Display-only, like the linear panel: it reads the shared ViewState and
 * never writes it.
 */
import { formatBp, niceStep } from './detail-view.js'
import { MIN_SPAN_PX, el } from './chromosome-panel.js'

const TAU = 2 * Math.PI
const RADIUS = 78 // centre line of the ring
const RING_W = 12
const OUTER = RADIUS + RING_W / 2
const TICK_LEN = 6
const LABEL_R = OUTER + TICK_LEN + 13 // centre of tick labels
const LABEL_GAP_PX = 55 // aim for a tick label about this often, along the ring
export const HEIGHT = 2 * (LABEL_R + 14)

export class CircularPanel {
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
    this.container.classList.remove('nv-chrom', 'nv-chrom-circular')
  }

  _build() {
    const svg = el('svg', { class: 'nv-chrom-svg', height: HEIGHT, role: 'img' })
    svg.style.height = `${HEIGHT}px`
    this.svg = svg
    this.title = el('title')
    // Everything is drawn around (0, 0); this group moves it to the centre.
    this.root = el('g')
    this.ruler = el('g', { class: 'nv-chrom-ruler' })
    this.ring = el('g')
    this.ring.append(
      el('circle', { class: 'nv-circ-ring', r: RADIUS, 'stroke-width': RING_W }),
      el('circle', { class: 'nv-circ-edge', r: OUTER }),
      el('circle', { class: 'nv-circ-edge', r: RADIUS - RING_W / 2 }),
    )
    this.span = el('path', { class: 'nv-chrom-span' })
    this.point = el('g', { class: 'nv-chrom-point' })
    this.point.append(
      el('line', { x1: 0, x2: 0, y1: 0, y2: -(OUTER + 3) }),
      el('path', { d: `M-5,${-(OUTER + 10)}L5,${-(OUTER + 10)}L0,${-(OUTER + 4)}Z` }),
    )
    this.name = el('text', { class: 'nv-circ-name', y: -4, 'text-anchor': 'middle' })
    this.length = el('text', { class: 'nv-circ-length', y: 12, 'text-anchor': 'middle' })
    this.root.append(this.ruler, this.ring, this.span, this.point, this.name, this.length)
    svg.append(this.title, this.root)
    this.tickPool = []
    this.container.append(svg)
    this.container.classList.add('nv-chrom', 'nv-chrom-circular')
  }

  render({ seq, seqLength, start, end, width }) {
    if (seq === null || !seqLength) return
    // The ruler only changes with the sequence; the centre with the width.
    const key = `${seq}|${seqLength}`
    if (key !== this._key) {
      this._key = key
      this._drawRuler(seqLength)
      this.name.textContent = seq
      this.length.textContent = `${seqLength.toLocaleString('en-US')} bp`
    }
    this.root.setAttribute('transform', `translate(${width / 2},${HEIGHT / 2})`)

    const m = arcMarker(start, end, seqLength)
    if (m.kind === 'span') {
      this.span.setAttribute('d', wedgePath(OUTER + 3, m.a0, m.a1))
      this.span.style.display = ''
      this.point.style.display = 'none'
    } else {
      this.point.setAttribute('transform', `rotate(${(m.a * 360) / TAU})`)
      this.point.style.display = ''
      this.span.style.display = 'none'
    }
    this.title.textContent = `${seq} (circular): visible ${Math.floor(start) + 1}-${Math.ceil(end)} of ${seqLength} bp`
  }

  _drawRuler(seqLength) {
    const ticks = ringTicks(seqLength)
    const pool = this.tickPool
    for (let i = 0; i < ticks.length; i++) {
      let t = pool[i]
      if (!t) {
        const line = el('line', { x1: 0, x2: 0, y1: -OUTER, y2: -(OUTER + TICK_LEN) })
        const text = el('text', { 'dominant-baseline': 'central' })
        const g = el('g', { class: 'nv-tick' })
        g.append(line, text)
        this.ruler.append(g)
        t = pool[i] = { g, line, text }
      }
      const { angle, label, anchor } = ticks[i]
      const [x, y] = polar(LABEL_R, angle)
      t.line.setAttribute('transform', `rotate(${(angle * 360) / TAU})`)
      t.text.setAttribute('x', x)
      t.text.setAttribute('y', y)
      t.text.setAttribute('text-anchor', anchor)
      t.text.textContent = label
      t.g.style.display = ''
    }
    for (let i = ticks.length; i < pool.length; i++) pool[i].g.style.display = 'none'
  }
}

/** Angle in radians of position `pos`: 0 at the top, increasing clockwise. */
export function angleOf(pos, seqLength) {
  return (pos / seqLength) * TAU
}

/** SVG coordinates (y down) of the point at radius `r`, angle `a`. */
export function polar(r, a) {
  return [r * Math.sin(a), -r * Math.cos(a)]
}

/**
 * Where to draw the visible range [start, end) on the ring. Returns
 * { kind: 'span', a0, a1 } (angles in radians) or, when its arc along the
 * ring would be shorter than `minPx`, { kind: 'point', a } at its centre.
 */
export function arcMarker(start, end, seqLength, radius = RADIUS, minPx = MIN_SPAN_PX) {
  const a0 = Math.max(0, angleOf(start, seqLength))
  const a1 = Math.min(TAU, angleOf(end, seqLength))
  if ((a1 - a0) * radius < minPx) return { kind: 'point', a: angleOf((start + end) / 2, seqLength) }
  return { kind: 'span', a0, a1 }
}

/**
 * SVG path of the wedge (pie slice) of radius `r` between angles a0 and a1,
 * centred at the origin. A full turn is drawn as a whole disc.
 */
export function wedgePath(r, a0, a1) {
  const f = (v) => +v.toFixed(3)
  if (a1 - a0 >= TAU - 1e-9) return `M0,${-r}A${r},${r} 0 1 1 0,${r}A${r},${r} 0 1 1 0,${-r}Z`
  const [x0, y0] = polar(r, a0)
  const [x1, y1] = polar(r, a1)
  const large = a1 - a0 > Math.PI ? 1 : 0
  return `M0,0L${f(x0)},${f(y0)}A${r},${r} 0 ${large} 1 ${f(x1)},${f(y1)}Z`
}

/**
 * Ruler ticks around the ring: positions are multiples of a nice step chosen
 * so labels sit about LABEL_GAP_PX apart along the ring. Position 0 stands
 * for the end as well, so a last tick closer than half a step to it is left
 * out. Labels are anchored away from the ring.
 */
export function ringTicks(seqLength, radius = RADIUS) {
  const step = niceStep((LABEL_GAP_PX * seqLength) / (TAU * radius))
  const ticks = []
  for (let p = 0; p < seqLength - step / 2; p += step) {
    const angle = angleOf(p, seqLength)
    const s = Math.sin(angle)
    ticks.push({ pos: p, angle, label: formatBp(p, step), anchor: s > 0.25 ? 'start' : s < -0.25 ? 'end' : 'middle' })
  }
  return ticks
}
