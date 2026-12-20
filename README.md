nucleovista
===========

lightweight genome browser


General
-------

nucleovista is a small, fast genome browser meant for simple, interactive views into genetic data.


Dependencies
------------

* none


Running
-------

The browser is plain HTML, CSS and ES modules, with no build step. Browsers
won't load modules or data from `file://` URLs, so serve the folder with any
static server:

```sh
python3 -m http.server 8000
# then open http://localhost:8000/
```

Drag or flick to pan (with momentum), scroll or pinch to zoom, double-click to
zoom in (shift+double-click out). Keys: arrows pan, `+`/`-` zoom, `0` shows
the whole sequence. Hover a track and click the × before its name to hide it;
hidden tracks wait under "Hidden tracks" below the view, and clicking one
brings it back in its old place. Drag the grip after the × to move a track up
or down (or focus the grip and press ↑ / ↓); Esc cancels a drag.

Until there is a backend, tiles come from the example data through
`js/example-source.js`, which adds a simulated network delay. URL options for
trying things out:

| Option | Default | Effect |
| --- | --- | --- |
| `?latency=80-400` | `80-400` | Simulated tile delay in ms (a range or one number) |
| `?model=constant` | `constant` | Momentum friction model: `constant` or `exponential` |
| `?friction=1500` | 1500 (constant), use about 3 for exponential | Friction: px/s² for constant, 1/s for exponential |
| `?debug=1` | off | Tint stand-in tiles red and show cache and loading stats |

For example, `?latency=1500&debug=1` makes the fallback to coarser tiles easy
to watch.


Code
----

| File | Contents |
| --- | --- |
| `js/nucleovista.js` | `NucleoVista`: wires a tile source, the shared view state, the chromosome panel and the detail view |
| `js/viewstate.js` | `ViewState`: the visible range other views subscribe to |
| `js/chromosome-panel.js` | The linear chromosome panel: full-sequence ruler with the visible range marked |
| `js/detail-view.js` | The pan and zoom detail view (SVG) and its input handling |
| `js/track-layout.js` | Which tracks are shown, in what order, and their vertical layout |
| `js/motion.js` | Momentum physics and release-velocity tracking |
| `js/tiles.js` | Levels, tile maths, LRU cache, tile loader and prefetch planning |
| `js/example-source.js` | Tile source over `data/examples/` with simulated latency |


Tests
-----

```sh
node --test test/*.test.mjs
```


Example data
------------

`data/examples/` holds small, synthetic (fake) genome and gene track files for development and testing. See `data/examples/README.md`.


Genome data
-----------

Real genomes stay out of the repo. `tools/nvdata.mjs` fetches them from NCBI
(or takes your own files), renames sequences consistently, records which are
circular, splits annotation into tracks and writes a `genome.json` per genome
plus a `catalog.json` for the server, all under the git-ignored `data/`
folder, filed as `<domain>/<genus-species>/<assembly>`. It needs only Node 22.

```sh
node tools/nvdata.mjs add GCF_000001735.4   # any NCBI assembly: writes a recipe, fetches, prepares
node tools/nvdata.mjs list                  # what's available
node tools/nvdata.mjs recipes               # your recipes, then the examples in recipes/
```

See `docs/data-layout.md` for the layout and metadata, and `recipes/README.md`
for writing a recipe.
