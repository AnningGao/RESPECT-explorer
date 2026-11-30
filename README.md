# RESPECT explorer

An interactive 3D map of the RESPECT embeddings of DESI DR1 quasar spectra.

**Live page: <https://anninggao.github.io/RESPECT-explorer/>**

RESPECT (REstframe SPECtral Transformer) is a transformer encoder trained by contrastive
learning on 1,443,974 DESI DR1 quasar spectra. The code is at
<https://github.com/AnningGao/RESPECT>.

## What the page shows

Each point is one spectrum. The 3D layout is a UMAP projection of all 1,443,974 embeddings
(n_neighbors = 100, min_dist = 0.99, Euclidean metric, random_state = 42, n_components = 3).
The page shows 101,266 of them: a random sample of 100,000, plus the 31 Type II seeds, the 1,000
highest-ranked Type II candidates and the 333 outliers of the paper.

| Mode | What it does |
|---|---|
| Explore | Points colored by redshift. Click a point to see its spectrum. |
| Similarity | Lines to the 5 nearest neighbors (cosine similarity in the 128-D embedding, among the objects on the map). Click to pin them and overlay the spectra. |
| Type II | The 31 seeds, and the score S (mean similarity of the emission-line embedding to the 5 most similar seeds) of every object at z < 1.35. |
| BAL | The 300,728 spectra of the BAL sample. The panel shows the C IV region, the catalog AI and BI troughs and the three class probabilities. |
| Redshift offset | The 581,890 spectra with SNR ≥ 3. The panel marks the emission lines at the catalog redshift and at the predicted redshift. |

A link to an object: `index.html#mode=bal&id=<TARGETID>`.

## Files

| Path | Content |
|---|---|
| `index.html`, `style.css` | The page. |
| `js/main.js` | Modes, selection, panel content. |
| `js/scene.js` | The point cloud (three.js), picking, camera. |
| `js/spectrum.js` | The spectrum plot (canvas). |
| `js/data.js` | Loading of the data files. |
| `js/colors.js` | Color ramps. |
| `vendor/` | three.js r171 (MIT license, `vendor/THREE_LICENSE`). |
| `data/meta.json` | Counts, wavelength grids, layout of the binary files. |
| `data/core.bin` | Per object: position, z, SNR, TARGETID, flags, Type II score and rank. |
| `data/knn.bin` | Per object: the 5 nearest neighbors on the map and their similarities. |
| `data/shards/*.bin` | Spectra (rebinned to about 195 km/s per pixel) and the values of the panel, 64 objects per file. |

The page has no build step. Serve the folder with any static web server, for example
`python -m http.server`, and open `index.html`.

## Data sources

Spectra and catalog values: DESI Data Release 1. BAL indices: the DESI DR1 BAL catalog.
Images: DESI Legacy Imaging Surveys (loaded from legacysurvey.org when a panel opens).

## Speed

The page draws only when something changes. The point cloud renders at most at 1.25 times the CSS
resolution and lowers this automatically (down to 0.625) when frames are slow. Lines and text use a
separate canvas at full resolution. The wheel and trackpad zoom is eased and rate-limited, towards the
point under the cursor. Press **P** to see the frame rate and the current resolution.

## View it locally

```bash
cd release/explorer        # this folder
python -m http.server 8000
# open http://localhost:8000 in a browser
```

## Deployment

The page is served by GitHub Pages from the root of the `main` branch (Settings → Pages → Build and
deployment → Source: "Deploy from a branch", branch `main`, folder `/ (root)`). The file `.nojekyll`
turns off the Jekyll build, so the files are served as they are.

The site is about 410 MB (1,583 spectrum files of at most 0.26 MB each). GitHub Pages allows 1 GB per
site and 100 MB per file. To replace the data without growing the history, commit the new `data/` folder
on a new orphan branch and force-push it to `main`.

## License

MIT (see `LICENSE`). three.js in `vendor/` is under its own MIT license (`vendor/THREE_LICENSE`).
