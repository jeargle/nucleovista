/**
 * Genome browser
 *
 * Wires a tile source to the shared view state, the chromosome panel and the
 * detail view. The chromosome panel subscribes to `browser.state` the same way
 * the range readout here does. It is linear or circular depending on the
 * current sequence's topology: taken from the manifest, and overridable per
 * sequence with the toolbar's "Circular" toggle.
 */
import { ViewState } from './viewstate.js'
import { TileManager, tileCount, tileKey } from './tiles.js'
import { DetailView, formatBp } from './detail-view.js'
import { ChromosomePanel } from './chromosome-panel.js'
import { CircularPanel } from './circular-panel.js'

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
    /** Per-sequence topology the user chose, overriding the manifest. */
    this.topologyOverrides = new Map()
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
    // Which kind it is gets decided per sequence in showSequence.
    this.chromEl = document.createElement('div')
    this.container.append(this.chromEl)
    this.chromosome = null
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
    this._mountOverview(this.topology(s.name))
    this.state.setSequence(s.name, s.length)
    this.seqSelect.value = s.name
    this.circularToggle.checked = this.topology(s.name) === 'circular'
  }

  /** 'circular' or 'linear': the user's choice if any, else the manifest's. */
  topology(name) {
    const s = this.manifest.sequences.find((x) => x.name === name)
    return this.topologyOverrides.get(name) ?? (s?.topology === 'circular' ? 'circular' : 'linear')
  }

  /** Override the manifest's topology for one sequence. */
  setTopology(name, topology) {
    if (topology !== 'circular' && topology !== 'linear') throw new Error(`bad topology ${topology}`)
    this.topologyOverrides.set(name, topology)
    this._labelOption(name)
    if (name === this.state.seq) {
      this._mountOverview(topology)
      this.circularToggle.checked = topology === 'circular'
    }
  }

  /** Show the ring for circular sequences and the bar for linear ones. */
  _mountOverview(topology) {
    const Panel = topology === 'circular' ? CircularPanel : ChromosomePanel
    if (this.chromosome instanceof Panel) return
    this.chromosome?.destroy()
    this.chromosome = new Panel(this.chromEl, { state: this.state })
  }

  _labelOption(name) {
    const s = this.manifest.sequences.find((x) => x.name === name)
    const o = [...this.seqSelect.options].find((x) => x.value === name)
    if (!s || !o) return
    o.textContent = `${s.name} (${formatBp(s.length, s.length)}${this.topology(name) === 'circular' ? ', circular' : ''})`
  }

  _buildToolbar() {
    const bar = document.createElement('div')
    bar.className = 'nv-toolbar'

    const select = document.createElement('select')
    select.setAttribute('aria-label', 'Sequence')
    for (const s of this.manifest.sequences) {
      const o = document.createElement('option')
      o.value = s.name
      select.append(o)
    }
    select.addEventListener('change', () => this.showSequence(select.value))
    this.seqSelect = select
    for (const s of this.manifest.sequences) this._labelOption(s.name)

    // Topology comes from the data when the source format records it
    // (GenBank, GFF3) and defaults to linear otherwise, so let the user fix it.
    const toggleLabel = document.createElement('label')
    toggleLabel.className = 'nv-toggle'
    toggleLabel.title = 'Draw this sequence as a ring (overrides the data file)'
    const toggle = document.createElement('input')
    toggle.type = 'checkbox'
    toggle.addEventListener('change', () =>
      this.setTopology(this.state.seq, toggle.checked ? 'circular' : 'linear'),
    )
    toggleLabel.append(toggle, ' Circular')
    this.circularToggle = toggle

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
      toggleLabel,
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
