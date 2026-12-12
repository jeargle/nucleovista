/**
 * Genome browser
 *
 * Wires a tile source to the shared view state, the chromosome panel and the
 * detail view. The chromosome panel and the circular view (later) subscribe
 * to `browser.state` the same way the range readout here does.
 */
import { ViewState } from './viewstate.js'
import { TileManager, tileCount, tileKey } from './tiles.js'
import { DetailView, formatBp } from './detail-view.js'
import { ChromosomePanel } from './chromosome-panel.js'

export { ViewState } from './viewstate.js'
export { ExampleTileSource } from './example-source.js'

export class NucleoVista {
  /**
   * @param {HTMLElement} container
   * @param {object} opts
   * @param {object} opts.source     tile source (see js/tiles.js)
   * @param {object} [opts.momentum] { model: 'constant'|'exponential', friction }
   * @param {boolean} [opts.debug]
   */
  constructor(container, { source, momentum, debug = false }) {
    this.container = container
    this.source = source
    this.opts = { momentum, debug }
    this.state = new ViewState()
    this.tiles = new TileManager(source)
  }

  async load() {
    const manifest = await this.source.manifest()
    this.manifest = manifest
    this.tiles.setLevels(manifest.levels)

    // The coarsest level of every sequence is small: keep it resident so
    // there is always something to draw.
    const top = manifest.levels.length - 1
    const pinned = []
    for (const s of manifest.sequences) {
      for (let i = 0; i < tileCount(manifest.levels[top], s.length); i++) {
        for (const t of manifest.tracks) {
          pinned.push({ key: tileKey(t.id, s.name, top, i), track: t.id, seq: s.name, li: top, index: i })
        }
      }
    }
    this.container.textContent = 'Loading…'
    await this.tiles.ensurePinned(pinned)
    this.container.replaceChildren()

    this._buildToolbar()
    // The chromosome panel sits directly above the detail view and shares
    // its width (both boxes have the same border, so their insides match).
    const chromEl = document.createElement('div')
    this.container.append(chromEl)
    this.chromosome = new ChromosomePanel(chromEl, { state: this.state })
    const viewEl = document.createElement('div')
    this.container.append(viewEl)
    this.detail = new DetailView(viewEl, {
      state: this.state,
      tiles: this.tiles,
      manifest,
      momentum: this.opts.momentum,
      debug: this.opts.debug,
    })
    this.showSequence(manifest.sequences[0].name)
    return this
  }

  showSequence(name) {
    const s = this.manifest.sequences.find((x) => x.name === name)
    if (!s) throw new Error(`unknown sequence ${name}`)
    this.detail.momentum.stop()
    this.detail.zoomAnim = null
    this.state.setSequence(s.name, s.length)
    this.seqSelect.value = s.name
  }

  _buildToolbar() {
    const bar = document.createElement('div')
    bar.className = 'nv-toolbar'

    const select = document.createElement('select')
    select.setAttribute('aria-label', 'Sequence')
    for (const s of this.manifest.sequences) {
      const o = document.createElement('option')
      o.value = s.name
      o.textContent = `${s.name} (${formatBp(s.length, s.length)}${s.topology === 'circular' ? ', circular' : ''})`
      select.append(o)
    }
    select.addEventListener('change', () => this.showSequence(select.value))
    this.seqSelect = select

    const button = (label, title, fn) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.textContent = label
      b.title = title
      b.addEventListener('click', fn)
      return b
    }
    const readout = document.createElement('span')
    readout.className = 'nv-range'

    bar.append(
      select,
      button('◀', 'Pan left (←)', () => this.detail.glide(-0.5)),
      button('▶', 'Pan right (→)', () => this.detail.glide(0.5)),
      button('−', 'Zoom out (-)', () => this.detail.zoomOut()),
      button('+', 'Zoom in (+)', () => this.detail.zoomIn()),
      button('All', 'Show whole sequence (0)', () => this.detail.showAll()),
      readout,
    )
    this.container.append(bar)

    this.state.subscribe(({ seq, start, end }) => {
      const a = Math.floor(start) + 1 // 1-based, inclusive for display
      const b = Math.ceil(end)
      readout.textContent = `${seq}:${a.toLocaleString('en-US')}-${b.toLocaleString('en-US')} (${(b - a + 1).toLocaleString('en-US')} bp)`
    })
  }
}
