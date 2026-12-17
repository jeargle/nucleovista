# nucleovista design note

Status: draft. This note records the intended shape of the browser before
implementation starts. Items marked **Open** are not decided yet.

## Goals

- Small and fast, for simple interactive views of genetic data.
- No required dependencies (see README). d3 is allowed where it clearly saves
  effort, loaded from a CDN, but the core should not depend on it.
- Scrolling and zooming must feel smooth, with momentum, and must **never
  flicker or show blank regions** while data loads.

## Views

Three views, linked through a single shared state: the visible range
`[start, end)` of the detail view on the current sequence.

1. **Overview (horizontal full chromosome).** The whole sequence as one
   horizontal bar across the top. Shows the detail view's visible range as a
   highlighted region.
2. **Detail view (pan and zoom).** Sits directly below the overview. This is
   where tracks are drawn and where the user translates (#3) and zooms (#4),
   from the full sequence down to individual nucleotides.
3. **Circular view.** A ring representation, intended for mitochondrial (and
   other circular) genomes. Shows the visible range as a highlighted arc.

Linking rules:

- The overview and circular view are read-only reflections of the detail
  view's range. When the range is too small to draw as a region at their scale
  (below a minimum pixel width), it collapses to a single mark.
- **Open:** whether clicking or dragging in the overview / circular view
  should move the detail view (brush-style navigation), or whether they stay
  display-only at first.
- The circular view replaces the overview for circular sequences (#24).
  Topology comes from the manifest, which reads it from the source data where
  the format records it (GenBank LOCUS line, GFF3 `Is_circular=true`) and
  defaults to linear otherwise; a toolbar toggle overrides it per sequence.

Related panels and features that build on the shared range:

- Navigation panel (#7) sets the range to jump to specific elements.
- Info panel (#6) shows data about the selected item; selection lives in the
  same shared state.
- Tracks in the detail view can be enabled/disabled (#13) and reordered (#14).
- **Open:** how the multilane view (#5), which wraps the main track across
  stacked lanes, relates to the detail view: an alternate mode of the detail
  view, or a separate fourth view.

## Interaction

- **Panning** uses hand-rolled pointer, wheel and touch handling rather than
  d3-zoom, because d3-zoom has no momentum and we would be layering inertia on
  top of it anyway. Estimated at roughly 100 to 150 lines.
- **Momentum.** On release, the view keeps moving with the release velocity
  and decays under a low coefficient of friction, so a flick travels a long
  way. With constant deceleration `a`, the coast distance is approximately
  `v² / (2a)`, which tells us where the scroll will stop before it gets there.
  (If we use exponential decay instead, the stop point is `v / k` for decay
  rate `k`; either way it is known up front.)
- **Zoom** is continuous (wheel, pinch, and possibly buttons), anchored on the
  pointer position.
- **Open:** the friction value and decay curve; these should be tuned by feel
  against the original prototype's behavior.
- **Open:** whether zoom also has momentum.

## Data model

The backend serves sequence and track data as **tiles** at a small set of
discrete **resolution levels** (coarse-grained summaries for zoomed-out views,
raw bases at the finest level). There are more zoom levels than resolution
levels: any zoom is rendered from the nearest resolution level at or finer than
what the zoom needs, scaled to fit.

- **Tiles.** Each resolution level is split into fixed-size segments, keyed by
  `(level, index)`. Tile size is fixed per level in bins, so each tile covers a
  larger genomic span at coarser levels.
- **Cache.** Loaded tiles live in an LRU cache with a memory budget. Loading a
  whole genome is not reasonable in general, so the cache holds what is near
  the view plus recently used tiles.
- **Velocity-aware prefetch.** The view always loads a margin of tiles beyond
  its visible edges. While coasting, the margin extends in the direction of
  travel out to the predicted stop point (`v² / (2a)`), so tiles are in place
  before they scroll into view.
- **Adjacent-level prefetch.** Tiles for the resolution levels just coarser and
  just finer than the current one are prefetched for the visible range, so
  zooming in or out does not wait on the network.
- **No-blank fallback.** If a needed tile is not loaded yet, draw the best
  cached coarser tile covering the same region in its place, then swap in the
  finer tile when it arrives. The coarsest level for the whole sequence is
  small and should always be resident, which guarantees there is always
  something to draw.
- Where real data comes from and how it is built and hosted is planned in
  [real-data.md](real-data.md).
- **Open:** the backend API shape (URL scheme, tile format such as JSON vs a
  binary encoding), the set of resolution levels and their bin sizes, and the
  tile size.
- **Open:** cache budget and eviction details (pin tiles in the prefetch
  margin vs pure LRU).
- **Open:** request prioritization and cancellation when the view moves
  faster than tiles load.

## Rendering

- **Plain SVG** for all three views. The overview bar and range highlight are
  rectangles; the circular view's ring and range arc are short paths. A linear
  scale (genomic coordinate to pixel) is a few lines of code and does not need
  d3.
- d3 remains optional for things like axis tick generation, loaded from a CDN
  if used.
- The detail view is the only performance-sensitive part. If SVG node counts
  become a problem at high data density, the detail view can move to canvas,
  or to Wasm for heavy computation (#15), without changing the other views,
  since they only consume the shared range.
- **Open:** whether to start the detail view on canvas from the outset rather
  than SVG.

## First implementation (#3, #4)

The detail view now follows this note. Choices made for the open items, all
easy to change:

- Detail view is SVG. Each tile is drawn once into `<defs>` and shown through
  a clipped `<use>`, so pan and zoom only rewrite transforms.
- Momentum uses constant deceleration (1500 px/s²) by default; exponential
  decay is available. Both are URL options so they can be tuned by feel. Zoom
  has no momentum but animates smoothly toward its target.
- Example levels are bins of 1, 16 and 256 bp with 1,024 bins per tile, so the
  small example sequences still span many tiles.
- Cache is an LRU with a byte budget. The coarsest level is pinned, and tiles
  the view wants or is drawing are never evicted.
- Requests are prioritized: visible tiles, then the margin and the coast path
  (nearest first), then the next coarser level, then the next finer level when
  the zoom is within 4x of switching to it. Queued requests that are no longer
  wanted are dropped, and in-flight ones are aborted when more urgent work is
  waiting.

## Issue map

| Issue | Topic | Covered in |
| --- | --- | --- |
| #3 | Translation | Interaction |
| #4 | Zoom | Interaction, Data model |
| #5 | Multilane view | Views (open) |
| #6 | Info panel | Views |
| #7 | Navigation panel | Views |
| #13 | Enable/disable tracks | Views |
| #14 | Reorder tracks | Views |
| #15 | Wasm | Rendering |
