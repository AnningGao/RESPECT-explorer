import { loadMap, loadKnn, Spectra } from './data.js';
import { Scene } from './scene.js';
import { SpectrumPlot, LINES, smooth, drawLineZoom } from './spectrum.js';
import { Z_LUT, Z_MAX, Z_STOPS, S_LUT, S_STOPS, lutColor, cssGradient, CLASS_COLORS, NEIGHBOR_COLORS } from './colors.js';

const BASE = 'data';
const PAPER_URL = null;           // set when the paper is public
const DATA_URL = null;            // set when the data DOI resolves (paper footnote: 10.5281/zenodo.24665392)
const C_KMS = 299792.458;
const CIV = 1549.06;

const $ = (id) => document.getElementById(id);
const fmt = (x, d = 0) => Number(x).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const state = {
  mode: 'explore', hover: -1, selected: -1, pins: [], hoverNeighbor: -1,
  flaggedOnly: false, overlayNeighbors: true, frame: null, smooth: 3, rec: null,
};
let M, D, K = null, scene, plot, spectra;

// ------------------------------------------------------------------ boot
async function boot() {
  if (PAPER_URL) $('link-paper').href = PAPER_URL; else $('link-paper').remove();
  if (DATA_URL) $('link-data').href = DATA_URL; else $('link-data').remove();
  const setProgress = (f) => { $('load-bar').style.width = `${Math.round(100 * f)}%`; };
  try {
    ({ meta: M, core: D } = await loadMap(BASE, setProgress));
  } catch (err) {
    $('load-msg').textContent = `The map data did not load (${err.message}).`;
    return;
  }
  $('n-table').textContent = `${(M.n_table / 1e6).toFixed(2)} million`;
  $('about-n').textContent = fmt(M.n);
  scene = new Scene($('gl'), $('overlay'), D.pos);
  scene.onUserStart = () => setRotate(false);
  scene.drawOverlay = drawOverlay;
  spectra = new Spectra(BASE, M);
  plot = new SpectrumPlot($('spec'), M);
  bindUi();
  const hashMode = modeFromHash(), hashTid = tidFromHash();   // read before setMode rewrites the hash
  setMode(hashMode || 'explore', false);
  setProgress(1);
  setTimeout(() => $('loading').classList.add('done'), 150);
  loadKnn(BASE, M).then((k) => { K = k; renderModeCard(); scene.requestRender(); })
    .catch((e) => console.error('knn', e));
  const i = hashTid ? findTid(hashTid) : -1;
  if (i >= 0) { select(i); scene.flyTo(i); setRotate(false); }
  else {                                        // intro: ease in from far away
    scene.camera.position.copy(scene.home.pos).sub(scene.home.target).multiplyScalar(2.2).add(scene.home.target);
    scene.startTween(scene.home.target.clone(), scene.home.pos.clone(), 2200);
  }
}

// ------------------------------------------------------------------ helpers
const F = { bal: 1, zoff: 2, dvflag: 4, seed: 8, outlier: 16, top: 32, linefit: 64 };
const has = (i, f) => (D.flags[i] & f) !== 0;
function tidStr(i) { return D.targetid[i].toString(); }
function findTid(s) {
  let v;
  try { v = BigInt(s.trim()); } catch { return -1; }
  return D.targetid.indexOf(v);
}
function zColor(i) { return lutColor(Z_LUT, Math.min(1, D.z[i] / Z_MAX)); }
function sPercentile(i) { return 1 - (D.typeii_rank[i] - 1) / M.n_typeii_population; }

// ------------------------------------------------------------------ modes
const MODES = {
  explore: {
    title: 'The embedding map',
    text: () => `Each point is one quasar spectrum, colored by redshift. The 3D layout is a UMAP projection of the 128-dimensional RESPECT embeddings of all ${fmt(M.n_table)} spectra. Redshift dominates the structure, but at each redshift the map also separates spectra by their features. <b>Click a point</b> to see its spectrum.`,
  },
  similarity: {
    title: 'Similarity search',
    text: () => `<b>Point at an object</b> to draw lines to its ${M.k} nearest neighbors, ranked by cosine similarity in the 128-dimensional embedding (not by distance on this map). <b>Click</b> to pin the lines and compare the spectra. The neighbors come from the ${fmt(M.n)} objects on this map. In the full sample, the median similarity of a spectrum to its nearest neighbor is 0.985 (SNR > 5).`,
  },
  typeii: {
    title: 'Type II quasars from 31 seeds',
    text: () => `The diamonds are 31 visually confirmed Type II quasars at 0.36 < z < 1.13. Every object at z < 1.35 gets a score S: the mean cosine similarity of its emission-line embedding to its 5 most similar seeds. The color shows the S percentile among ${fmt(M.n_typeii_population)} objects with line fits. In the paper, 76 of the 100 highest-ranked objects pass an independent emission-line selection for Type II quasars, compared with 7.2 % of all objects.`,
  },
  bal: {
    title: 'BAL classification',
    text: () => `The ${fmt(M.n_bal_sample_total)} spectra of the BAL sample (1.6 ≤ z < 5, SNR ≥ 3, no redshift warning). A fine-tuned RESPECT classifier gives each spectrum the probabilities of three classes of C IV absorption: <b>BAL</b> (a broad trough), <b>narrow</b> (narrow absorption lines) and <b>none</b>. <b>Click a point</b> to compare them with the catalog indices AI and BI.`,
  },
  zoffset: {
    title: 'Redshift offsets',
    text: () => `The ${fmt(M.n_zoffset_total)} spectra with SNR ≥ 3 and no redshift warning. A small network predicts the error Δv of the catalog redshift from the emission-line embedding (Δv > 0: the catalog redshift is too low). Spectra with <span class="nw">|Δv| ≥ 1,000 km/s</span> and <span class="nw">|Δv| ≥ 3σ</span> are flagged. <b>Click a point</b> to see the emission lines at both redshifts. The flags are most reliable at z ≥ 1.5.`,
  },
};

function styleFor(mode) {
  const n = M.n, color = new Float32Array(3 * n), size = new Float32Array(n), alpha = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let c = zColor(i), s = 1, a = 1;
    if (mode === 'typeii') {
      if (has(i, F.seed)) { c = [0.6, 0.53, 0.94]; s = 2.0; a = 1; }
      else if (D.typeii_rank[i] > 0) {
        const t = Math.max(0, Math.min(1, (sPercentile(i) - 0.9) / 0.1));
        c = lutColor(S_LUT, t); a = 0.14 + 0.86 * t ** 3; s = 0.8 + 1.4 * t ** 6;
      } else { c = [0.36, 0.40, 0.50]; a = 0.08; s = 0.7; }
    } else if (mode === 'bal') {
      a = has(i, F.bal) ? 1 : 0;
    } else if (mode === 'zoffset') {
      a = has(i, F.zoff) && (!state.flaggedOnly || has(i, F.dvflag)) ? 1 : 0;
      if (state.flaggedOnly) s = 1.9;
    }
    color.set(c, 3 * i); size[i] = s; alpha[i] = a;
  }
  return { color, size, alpha };
}

function countFor(mode) {
  let n = 0;
  const A = scene.anim ? scene.anim.target.alpha : scene.aAlpha.array;
  for (let i = 0; i < M.n; i++) if (A[i] > 0) n++;
  return n;
}

function setMode(mode, animate = true) {
  state.mode = mode;
  state.hover = -1;
  document.querySelectorAll('#modes button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === mode)));
  scene.setStyle(styleFor(mode), animate ? 500 : 0);
  if (mode !== 'similarity') state.pins = [];
  if (state.selected >= 0 && !scene.visible(state.selected)) closePanel();
  state.frame = null;
  renderModeCard();
  if (state.selected >= 0) showPanel(state.selected);
  writeHash();
  scene.requestRender();
}

function renderModeCard() {
  const m = MODES[state.mode];
  $('mode-title').textContent = m.title;
  $('mode-text').innerHTML = m.text();
  const ctl = $('mode-controls');
  ctl.innerHTML = '';
  if (state.mode === 'similarity') {
    if (!K) ctl.innerHTML = '<span class="muted small">Loading the neighbor lists…</span>';
    const b = document.createElement('button');
    b.textContent = 'Clear pinned lines'; b.type = 'button';
    b.onclick = () => { state.pins = []; scene.requestRender(); };
    ctl.append(b);
  }
  if (state.mode === 'zoffset') {
    const l = document.createElement('label');
    l.className = 'switch';
    l.innerHTML = `<input type="checkbox" ${state.flaggedOnly ? 'checked' : ''}/> Flagged only`;
    l.querySelector('input').onchange = (e) => {
      state.flaggedOnly = e.target.checked;
      scene.setStyle(styleFor('zoffset'), 400);
      if (state.selected >= 0 && !scene.visible(state.selected)) closePanel();
      renderModeCard();
      scene.requestRender();
    };
    ctl.append(l);
  }
  const lg = $('legend');
  if (state.mode === 'typeii') {
    lg.innerHTML = `<div class="legend-title">S percentile among objects with line fits</div>
      <div class="cbar" style="background:${cssGradient(S_STOPS)}"></div>
      <div class="cbar-ticks"><span>≤ 90</span><span>95</span><span>100</span></div>
      <div class="legend-row"><span class="diamond"></span> Type II seed (31)</div>
      <div class="legend-row"><span class="dot" style="background:#525c73"></span> z ≥ 1.35 or no line fit</div>`;
  } else {
    lg.innerHTML = `<div class="legend-title">Redshift z</div>
      <div class="cbar" style="background:${cssGradient(Z_STOPS)}"></div>
      <div class="cbar-ticks"><span>0</span><span>1</span><span>2</span><span>3</span><span>4</span><span>${Z_MAX}+</span></div>`;
    if (state.mode === 'similarity') {
      lg.innerHTML += `<div class="legend-row"><span class="lineswatch" style="background:rgba(255,255,255,0.7)"></span> neighbors of the object under the pointer</div>
        <div class="legend-row"><span class="lineswatch" style="background:var(--accent)"></span> pinned neighbors (click)</div>`;
    }
  }
  const n = countFor(state.mode);
  const what = { explore: 'objects', similarity: 'objects', typeii: 'objects', bal: 'objects of the BAL sample', zoffset: state.flaggedOnly ? 'flagged objects' : 'objects of the redshift-offset sample' }[state.mode];
  $('mode-count').textContent = `${fmt(n)} ${what} on this map`;
}

// ------------------------------------------------------------------ overlay (lines, rings, seeds)
function drawOverlay(ctx, t) {
  scene.overlayAnimating = false;
  if (state.mode === 'typeii') {
    for (let i = 0; i < M.n; i++) {
      if (!has(i, F.seed)) continue;
      const p = scene.toScreen(i);
      if (!p) continue;
      diamond(ctx, p.x, p.y, 6.5);
    }
  }
  if (state.mode === 'similarity' && K) {
    for (const q of state.pins) drawNeighbors(ctx, q, q === state.selected ? 'selected' : 'pinned');
    if (state.hover >= 0 && !state.pins.includes(state.hover)) drawNeighbors(ctx, state.hover, 'hover');
  }
  if (state.hoverNeighbor >= 0) ring(ctx, state.hoverNeighbor, '#ffffff', 9, 2);
  if (state.hover >= 0 && !scene.visible(state.hover)) state.hover = -1;
  if (state.selected >= 0 && scene.visible(state.selected)) {
    ring(ctx, state.selected, '#7fe0d0', 9, 2);
    ring(ctx, state.selected, 'rgba(127,224,208,0.35)', 14, 1);
  }
  if (state.hover >= 0 && state.hover !== state.selected) ring(ctx, state.hover, 'rgba(255,255,255,0.85)', 7, 1.5);
}

function diamond(ctx, x, y, r) {
  ctx.save();
  ctx.shadowColor = 'rgba(152,135,239,0.9)'; ctx.shadowBlur = 10;
  ctx.beginPath(); ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); ctx.closePath();
  ctx.fillStyle = '#9887ef'; ctx.fill();
  ctx.shadowBlur = 0; ctx.lineWidth = 1.5; ctx.strokeStyle = '#ffffff'; ctx.stroke();
  ctx.restore();
}

function ring(ctx, i, color, r, w) {
  const p = scene.toScreen(i);
  if (!p) return;
  ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 2 * Math.PI);
  ctx.strokeStyle = color; ctx.lineWidth = w; ctx.stroke();
}

function drawNeighbors(ctx, q, kind) {
  const p = scene.toScreen(q);
  if (!p) return;
  const placed = [];
  for (let j = 0; j < M.k; j++) {
    const nb = K.idx[q * M.k + j], sim = K.sim[q * M.k + j];
    const r = scene.toScreen(nb);
    if (!r) continue;
    const col = kind === 'hover' ? [255, 255, 255] : kind === 'pinned' ? [127, 224, 208] : hexRgb(NEIGHBOR_COLORS[j]);
    const a0 = kind === 'hover' ? 0.75 : 0.9;
    const g = ctx.createLinearGradient(p.x, p.y, r.x, r.y);
    g.addColorStop(0, `rgba(${col},${a0})`); g.addColorStop(1, `rgba(${col},${a0 * 0.55})`);
    ctx.strokeStyle = g; ctx.lineWidth = kind === 'selected' ? 1.8 : 1.3;
    ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(r.x, r.y); ctx.stroke();
    ctx.beginPath(); ctx.arc(r.x, r.y, kind === 'selected' ? 4 : 3, 0, 2 * Math.PI);
    ctx.fillStyle = `rgba(${col},0.95)`; ctx.fill();
    if (kind !== 'pinned') {
      ctx.font = '11px ui-monospace, Menlo, monospace';
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      // place the label next to its point; move it down in 13 px steps until it is clear of the others
      let ly = r.y, ok = false;
      for (let tries = 0; tries < 6 && !ok; tries++) {
        ok = placed.every((b) => Math.abs(b.y - ly) >= 13 || r.x + 7 > b.x + 44 || r.x + 51 < b.x);
        if (!ok) ly += 13;
      }
      if (!ok) continue;
      placed.push({ x: r.x + 7, y: ly });
      if (Math.abs(ly - r.y) > 1) {
        ctx.strokeStyle = 'rgba(233,237,245,0.35)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(r.x + 3, r.y); ctx.lineTo(r.x + 6, ly); ctx.stroke();
      }
      ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(4,6,13,0.85)'; ctx.lineJoin = 'round';
      ctx.strokeText(sim.toFixed(3), r.x + 7, ly);
      ctx.fillStyle = 'rgba(240,244,250,0.95)';
      ctx.fillText(sim.toFixed(3), r.x + 7, ly);
    }
  }
}
const hexRgb = (h) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16));

// ------------------------------------------------------------------ selection and panel
function select(i) {
  state.selected = i;
  if (state.mode === 'similarity' && !state.pins.includes(i)) {
    state.pins.push(i);
    if (state.pins.length > 12) state.pins.shift();
  }
  showPanel(i);
  writeHash();
  scene.requestRender();
}

function closePanel() {
  state.selected = -1; state.rec = null;
  $('panel').hidden = true;
  syncPanelOffset();
  writeHash();
  scene.requestRender();
}

function syncPanelOffset() {
  const W = window.innerWidth, el = $('panel');
  document.body.classList.toggle('panel-open', !el.hidden);
  if (el.hidden || W <= 1100) { scene.freeWidth = undefined; scene.setCenterX(W / 2); return; }
  const left = Math.max(0, $('mode-card').getBoundingClientRect().right + 8);
  const right = el.getBoundingClientRect().left - 8;
  scene.freeWidth = right - left;
  scene.setCenterX((left + right) / 2);
}

async function showPanel(i) {
  $('panel').hidden = false;
  syncPanelOffset();
  $('spec-msg').textContent = 'Loading the spectrum…';
  const tid = tidStr(i);
  $('p-tid').textContent = tid;
  $('p-eyebrow').textContent = has(i, F.seed) ? 'Type II seed' : has(i, F.outlier) ? 'Outlier (Section 4 of the paper)' : 'DESI DR1 quasar';
  $('p-stats').innerHTML = `z <b>${D.z[i].toFixed(4)}</b> · SNR <b>${D.snr[i].toFixed(1)}</b>`;
  $('p-body').innerHTML = '';
  let main;
  try { main = await spectra.get(i); } catch (e) { $('spec-msg').textContent = `The spectrum did not load (${e.message}).`; return; }
  if (state.selected !== i) return;
  const rec = main.rec;
  state.rec = rec;
  $('p-stats').innerHTML = `z <b>${rec.z.toFixed(4)}</b> · SNR <b>${rec.snr.toFixed(1)}</b> · RA <b>${rec.ra.toFixed(5)}</b> · Dec <b>${rec.dec >= 0 ? '+' : ''}${rec.dec.toFixed(5)}</b>`;
  const ls = `https://www.legacysurvey.org/viewer?ra=${rec.ra}&dec=${rec.dec}&layer=ls-dr10&zoom=16&mark=${rec.ra},${rec.dec}`;
  $('cutout').src = `https://www.legacysurvey.org/viewer/cutout.jpg?ra=${rec.ra}&dec=${rec.dec}&layer=ls-dr10&pixscale=0.2&size=144`;
  $('cutout-link').href = ls;
  $('p-links').innerHTML = `<a href="${ls}" target="_blank" rel="noopener">Legacy Surveys viewer</a>
    <a href="https://www.legacysurvey.org/viewer/desi-spectrum/dr1/targetid${tid}" target="_blank" rel="noopener">DESI spectrum page</a>`;
  $('spec-msg').textContent = '';

  let nbs = [];
  if (state.mode === 'similarity' && K && state.overlayNeighbors) {
    const ids = Array.from({ length: M.k }, (_, j) => K.idx[i * M.k + j]);
    nbs = await Promise.all(ids.map((j) => spectra.get(j)));
    if (state.selected !== i) return;
  }
  state.main = main;
  drawSpectrum(i, main, nbs);
  renderBody(i, rec);
}

function defaultFrame() {
  return { explore: 'obs', similarity: 'rest', typeii: 'rest', bal: 'rest', zoffset: 'obs' }[state.mode];
}

function drawSpectrum(i, main, nbs) {
  const rec = main.rec, z = rec.z;
  const frame = state.frame || defaultFrame();
  document.querySelectorAll('#frame-seg button').forEach((b) => b.classList.toggle('on', b.dataset.frame === frame));
  const sp = [{ flux: main.flux, err: main.err, z, color: '#eef2fa' }];
  nbs.forEach((nb, j) => sp.push({ flux: nb.flux, z: nb.rec.z, color: NEIGHBOR_COLORS[j], alpha: 0.75, width: 1, scale: matchScale(main, nb) }));
  const st = { spectra: sp, frame, smooth: state.smooth, markers: [], regions: [], brackets: [] };
  const zoom = [];
  if (state.mode === 'zoffset' && rec.zo) {
    st.markers.push({ z, color: '#9aa6bd', dash: [4, 4], labels: true, alpha: 0.7 });
    st.markers.push({ z: rec.zo.zp, color: '#7fe0d0', labels: false, alpha: 0.95, width: 1.4 });
    for (const [name, lam] of [['Lyα', 1215.67], ['C IV', 1549.06], ['C III]', 1908.73], ['Mg II', 2798.75], ['Hβ', 4862.68], ['[O III]', 5008.24], ['Hα', 6564.61]]) {
      const lo = lam * (1 + z);
      if (lo > 3650 && lo < 9780) zoom.push([name, lam, 0.035]);
    }
  } else {
    st.markers.push({ z, color: '#8f9bb3', dash: [2, 4], labels: true, alpha: 0.45 });
  }
  if (state.mode === 'bal' && rec.bal) {
    const lam = (v) => CIV * Math.sqrt((1 - v / C_KMS) / (1 + v / C_KMS));
    st.regions.push({ lo: 1400, hi: 1600, color: 'rgba(51,140,237,0.07)', label: 'C IV region (classifier input)', labelColor: '#7fa8e0' });
    for (const [vmin, vmax] of rec.bal.ait) st.regions.push({ lo: lam(vmax), hi: lam(vmin), color: 'rgba(231,102,36,0.16)' });
    for (const [vmin, vmax] of rec.bal.bit) st.regions.push({ lo: lam(vmax), hi: lam(vmin), color: 'rgba(231,102,36,0.30)' });
    st.brackets.push({ lo: lam(25000), hi: lam(0), color: 'rgba(231,160,120,0.9)', label: 'AI range 0–25,000 km/s' });
    st.brackets.push({ lo: lam(25000), hi: lam(3000), color: 'rgba(231,102,36,0.95)', label: 'BI range 3,000–25,000 km/s' });
    st.view = frame === 'rest' ? [1260, 1700] : [1260 * (1 + z), 1700 * (1 + z)];
  }
  if (state.mode === 'typeii' && z < 1.35) {
    const lo = Math.max(3300, 3640 / (1 + z)), hi = Math.min(5150, 9800 / (1 + z));
    if (hi - lo > 300) st.view = frame === 'rest' ? [lo, hi] : [lo * (1 + z), hi * (1 + z)];
  }
  if (state.mode === 'bal' || state.mode === 'typeii') {
    for (const [name, lam] of LINES.filter(([n, l, lab]) => lab !== false)) {
      const o = lam * (1 + z);
      if (o > 3650 && o < 9780 && ['Lyα', 'Si IV', 'C IV', 'C III]', 'Mg II', '[O II]', 'Hβ', '[O III]', 'Hα'].includes(name)) zoom.push([name, lam, 0.06]);
    }
  }
  plot.set(st);
  const zb = $('zoom-btns');
  zb.innerHTML = '';
  for (const [name, lam, w] of zoom) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = name;
    b.onclick = () => {
      const c = plot.restToX(lam);
      plot.setView(c * (1 - w), c * (1 + w));
    };
    zb.append(b);
  }
}

// scale of a neighbor spectrum to the main one: ratio of medians over the common rest range
function matchScale(main, nb) {
  const n = M.flux.n, l0 = M.flux.log10_lam0, dl = M.flux.dlog10;
  const z1 = main.rec.z, z2 = nb.rec.z;
  const valsA = [], valsB = [];
  const shift = Math.round(Math.log10((1 + z2) / (1 + z1)) / dl);   // index offset of the same rest wavelength
  for (let k = 0; k < n; k++) {
    const k2 = k + shift;
    if (k2 < 0 || k2 >= n) continue;
    const a = main.flux[k], b = nb.flux[k2];
    if (Number.isFinite(a) && Number.isFinite(b)) { valsA.push(a); valsB.push(b); }
  }
  const med = (v) => { v.sort((x, y) => x - y); return v[Math.floor(v.length / 2)]; };
  if (valsA.length < 20) return 1;
  const a = med(valsA), b = med(valsB);
  return b > 0 && a > 0 ? a / b : 1;
}

// emphasize spectrum k of the plot (0 = none): thicker line, others faded
function emphasize(k) {
  if (!plot.state || plot.state.spectra.length < 2) return;
  plot.state.spectra.forEach((sp, j) => {
    if (j === 0) return;
    sp.alpha = k < 0 ? 0.75 : j === k ? 1 : 0.18;
    sp.width = j === k ? 1.8 : 1;
  });
  plot.draw();
}

function kv(k, v) { return `<div class="kv"><span class="k">${k}</span><span class="v">${v}</span></div>`; }

function renderBody(i, rec) {
  const parts = [];
  const sim = () => {
    if (!K) return '';
    let h = `<h3>Nearest neighbors on this map</h3><table class="nn"><tr><th></th><th>TARGETID</th><th>z</th><th>SNR</th><th>similarity</th></tr>`;
    for (let j = 0; j < M.k; j++) {
      const nb = K.idx[i * M.k + j];
      h += `<tr class="row" data-i="${nb}" data-k="${j + 1}"><td><span class="lineswatch" style="background:${NEIGHBOR_COLORS[j]}"></span></td>
        <td class="num">${tidStr(nb)}</td><td class="num">${D.z[nb].toFixed(3)}</td><td class="num">${D.snr[nb].toFixed(1)}</td><td class="num">${K.sim[i * M.k + j].toFixed(4)}</td></tr>`;
    }
    h += `</table><label class="switch small" style="margin-top:8px"><input id="nb-toggle" type="checkbox" ${state.overlayNeighbors ? 'checked' : ''}/> Overlay the neighbor spectra (scaled to the median flux of the query)</label>
      <div class="note">Click a row to move to that neighbor. The neighbors are searched among the ${fmt(M.n)} objects on this map, not among all ${fmt(M.n_table)} spectra.</div>`;
    return h;
  };
  const typeii = () => {
    if (!rec.t2 && !has(i, F.seed)) return '';
    let h = '<h3>Type II ranking</h3><div class="grid2">';
    if (has(i, F.seed)) h += kv('Seed', '<span class="chip seed">Type II seed</span>');
    else if (D.typeii_rank[i] > 0) {
      const p = 100 * (D.typeii_rank[i] - 1) / M.n_typeii_population;
      h += kv('Score S', D.typeii_s[i].toFixed(4)) + kv('Rank', `${fmt(D.typeii_rank[i])} of ${fmt(M.n_typeii_population)}`) + kv('Top', p < 0.001 ? '< 0.001 %' : `${p < 0.1 ? p.toFixed(3) : p.toFixed(1)} %`);
    }
    if (rec.t2) {
      const yn = (b) => (b ? '<span class="ok">yes</span>' : '<span class="no">no</span>');
      h += kv('Line selection', rec.t2.pass ? '<span class="chip yes">pass</span>' : '<span class="chip">fail</span>');
      h += kv('AGN evidence', yn(rec.t2.agn)) + kv('Luminosity', yn(rec.t2.lum)) + kv('No broad line', yn(!rec.t2.broad));
    }
    h += '</div><div class="note">The line selection uses emission-line fits only, not the embedding (Appendix of the paper).</div>';
    return h;
  };
  const bal = () => {
    if (!rec.bal) return '';
    const names = ['BAL', 'narrow', 'none'], p = rec.bal.p;
    const best = p.indexOf(Math.max(...p));
    const sorted = [...p].sort((a, b) => b - a);
    let h = `<h3>C IV absorption class</h3><div class="probs">`;
    names.forEach((nm, j) => {
      h += `<span class="lab ${j === best ? 'best' : ''}"><span class="dot" style="background:${CLASS_COLORS[nm]}"></span> ${nm}</span>
        <div class="bar"><div style="width:${(100 * p[j]).toFixed(1)}%;background:${CLASS_COLORS[nm]}"></div></div><span class="v">${p[j].toFixed(3)}</span>`;
    });
    h += `</div><div class="grid2" style="margin-top:8px">${kv('Predicted class', `<b>${names[best]}</b>`)}${kv('Margin', (sorted[0] - sorted[1]).toFixed(3))}
      ${kv('Catalog AI (km/s)', fmt(rec.bal.ai))}${kv('Catalog BI (km/s)', fmt(rec.bal.bi))}
      ${kv('AI troughs', rec.bal.ait.length)}${kv('BI troughs', rec.bal.bit.length)}</div>
      <div class="note">Shaded on the plot: the C IV region (blue), the catalog AI troughs (light orange) and BI troughs (dark orange). The margin is the difference of the two highest probabilities; at a margin ≥ 0.5 the classifier agrees with the visual class for 91.6 % of the test spectra.</div>`;
    return h;
  };
  const zoff = () => {
    if (!rec.zo) return '';
    const zo = rec.zo;
    let h = `<h3>Redshift offset</h3><div class="grid2">${kv('Catalog z', rec.z.toFixed(5))}${kv('Predicted z', zo.zp.toFixed(5))}
      ${kv('Δv (km/s)', `${zo.dv >= 0 ? '+' : ''}${fmt(zo.dv)} ± ${fmt(zo.err)}`)}${kv('Flag', zo.flag ? '<span class="chip flag">flagged</span>' : '<span class="chip">not flagged</span>')}</div>
      <div class="zooms" id="line-zooms"></div>
      <div class="note">Dashed: the catalog redshift. Solid aqua: the predicted redshift, with its ±σ band in the line plots (velocity relative to the catalog redshift). ${rec.z < 1.5 && zo.flag ? 'At z < 1.5 a large Δv often measures a shift of the broad lines relative to the narrow lines, not a catalog error.' : ''}</div>`;
    return h;
  };
  const order = { explore: [bal, zoff, typeii], similarity: [sim, bal, zoff, typeii], typeii: [typeii, zoff, bal], bal: [bal, zoff, typeii], zoffset: [zoff, bal, typeii] }[state.mode];
  for (const f of order) parts.push(f());
  if (has(i, F.outlier)) parts.push('<h3>Outlier</h3><div class="note">One of the 333 spectra with the largest Mahalanobis distance from the embeddings at the same redshift (SNR > 5 pool, Section 4 of the paper).</div>');
  $('p-body').innerHTML = parts.join('');
  $('p-body').querySelectorAll('tr.row').forEach((tr) => {
    const j = +tr.dataset.i;
    const k = +tr.dataset.k;
    tr.onmouseenter = () => { state.hoverNeighbor = j; emphasize(k); scene.requestRender(); };
    tr.onmouseleave = () => { state.hoverNeighbor = -1; emphasize(-1); scene.requestRender(); };
    tr.onclick = () => { state.hoverNeighbor = -1; select(j); scene.flyTo(j, scene.camera.position.distanceTo(scene.controls.target)); };
  });
  const zz = $('line-zooms');
  if (zz && state.main) {
    const prio = [['Mg II', 2798.75], ['C III]', 1908.73], ['C IV', 1549.06], ['Hβ', 4862.68], ['[O III]', 5008.24], ['Hα', 6564.61], ['Lyα', 1215.67], ['Si IV', 1396.76]];
    const lines = prio.filter(([, l]) => l * (1 + rec.z) * (1 - 0.027) > 3620 && l * (1 + rec.z) * (1 + 0.027) < 9800).slice(0, 3);
    const fl = smooth(state.main.flux, state.smooth);
    for (const [name, lam] of lines) {
      const cv = document.createElement('canvas');
      zz.append(cv);
      drawLineZoom(cv, M, fl, rec.z, lam, name, rec.zo.dv, rec.zo.err);
    }
  }
  const tg = $('nb-toggle');
  if (tg) tg.onchange = (e) => { state.overlayNeighbors = e.target.checked; showPanel(i); };
}

// ------------------------------------------------------------------ UI wiring
function setRotate(on) {
  if (scene.controls.autoRotate === on) return;      // called on every wheel event: no DOM write when unchanged
  scene.controls.autoRotate = on;
  $('rotate-btn').setAttribute('aria-pressed', String(on));
}

// frame-rate readout (key P)
function togglePerf() {
  const el = $('perf');
  el.hidden = !el.hidden;
  if (el.hidden) return;
  const gl = scene.renderer.getContext(), ext = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  let last = scene.stats.rendered, t0 = performance.now();
  const tick = () => {
    if (el.hidden) return;
    const now = performance.now(), n = scene.stats.rendered - last;
    el.textContent = `${(n / ((now - t0) / 1000)).toFixed(0)} frames/s drawn\n` +
      `${scene.stats.ema.toFixed(1)} ms per frame (moving)\n` +
      `resolution ${(scene.glPR()).toFixed(2)}x (quality ${scene.quality.toFixed(2)})\n${String(gpu).slice(0, 48)}`;
    last = scene.stats.rendered; t0 = now;
    setTimeout(tick, 500);
  };
  tick();
}

function bindUi() {
  document.querySelectorAll('#modes button').forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
  const gl = $('gl'), tip = $('tooltip');
  let down = null, pending = null;
  gl.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
  gl.addEventListener('pointerup', (e) => {
    if (!down) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    if (moved < 5 && performance.now() - down.t < 600 && e.button === 0) {
      const i = scene.pick(e.clientX, e.clientY, 12);
      if (i >= 0) select(i);
    }
    down = null;
  });
  gl.addEventListener('dblclick', (e) => {
    const i = scene.pick(e.clientX, e.clientY, 12);
    if (i >= 0) { scene.flyTo(i); setRotate(false); }
  });
  gl.addEventListener('pointermove', (e) => {
    if (e.buttons) { hideTip(); return; }
    if (scene.zoomAcc !== 0) return;                // no picking while a zoom eases out
    if (pending) return;
    pending = requestAnimationFrame(() => {
      pending = null;
      const i = scene.pick(e.clientX, e.clientY, 10);
      if (i !== state.hover) { state.hover = i; scene.requestRender(); }
      if (i < 0) { hideTip(); gl.style.cursor = ''; return; }
      gl.style.cursor = 'pointer';
      let extra = '';
      if (state.mode === 'typeii' && D.typeii_rank[i] > 0) extra = ` · <span class="k">S</span> ${D.typeii_s[i].toFixed(3)}`;
      if (has(i, F.seed)) extra = ' · Type II seed';
      if (state.mode === 'zoffset' && has(i, F.dvflag)) extra = ' · flagged';
      tip.innerHTML = `<span class="k">z</span> ${D.z[i].toFixed(3)} · <span class="k">SNR</span> ${D.snr[i].toFixed(1)}${extra}`;
      const x = Math.min(e.clientX + 14, window.innerWidth - tip.offsetWidth - 8);
      tip.style.left = `${x}px`; tip.style.top = `${e.clientY + 14}px`;
      tip.classList.add('show');
    });
  });
  gl.addEventListener('pointerleave', () => { hideTip(); state.hover = -1; scene.requestRender(); });
  function hideTip() { tip.classList.remove('show'); }

  $('close-btn').onclick = closePanel;
  $('copy-btn').onclick = () => navigator.clipboard?.writeText($('p-tid').textContent);
  $('frame-seg').querySelectorAll('button').forEach((b) => (b.onclick = () => { state.frame = b.dataset.frame; if (state.selected >= 0) showPanel(state.selected); }));
  $('smooth-sel').onchange = (e) => {
    state.smooth = +e.target.value;
    if (plot.state) plot.set({ ...plot.state, smooth: state.smooth }, true);
    if (state.rec && state.selected >= 0) renderBody(state.selected, state.rec);
  };
  $('full-btn').onclick = () => { if (plot.state) plot.setView(...plot.fullRange()); };
  $('rotate-btn').onclick = () => setRotate(!scene.controls.autoRotate);
  $('reset-btn').onclick = () => scene.resetView();
  $('random-btn').onclick = () => {
    for (let tries = 0; tries < 1000; tries++) {
      const i = Math.floor(Math.random() * M.n);
      if (scene.visible(i)) { select(i); scene.flyTo(i); setRotate(false); return; }
    }
  };
  $('search').onsubmit = (e) => {
    e.preventDefault();
    const inp = $('search-input'), i = findTid(inp.value);
    if (i < 0) { inp.classList.add('bad'); inp.value = ''; inp.placeholder = 'Not on this map'; return; }
    inp.classList.remove('bad'); inp.placeholder = 'Find a TARGETID';
    if (!scene.visible(i)) setMode('explore');
    select(i); scene.flyTo(i); setRotate(false);
  };
  $('about-btn').onclick = () => { $('about').hidden = false; };
  $('about-close').onclick = () => { $('about').hidden = true; };
  window.addEventListener('resize', syncPanelOffset);
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    const k = e.key;
    if (k >= '1' && k <= '5') setMode(['explore', 'similarity', 'typeii', 'bal', 'zoffset'][+k - 1]);
    else if (k === 'Escape') { if (!$('about').hidden) $('about').hidden = true; else if (state.pins.length) { state.pins = []; scene.requestRender(); } else closePanel(); }
    else if (k === 'r' || k === 'R') scene.resetView();
    else if (k === 'a' || k === 'A') setRotate(!scene.controls.autoRotate);
    else if (k === 'p' || k === 'P') togglePerf();
  });
}

// ------------------------------------------------------------------ URL hash (#mode=bal&id=TARGETID)
function parseHash() { return new URLSearchParams(location.hash.slice(1)); }
function modeFromHash() { const m = parseHash().get('mode'); return MODES[m] ? m : null; }
function tidFromHash() { return parseHash().get('id'); }
function writeHash() {
  const p = new URLSearchParams();
  if (state.mode !== 'explore') p.set('mode', state.mode);
  if (state.selected >= 0) p.set('id', tidStr(state.selected));
  const h = p.toString();
  history.replaceState(null, '', h ? `#${h}` : location.pathname + location.search);
}

// hook for the headless browser checks (data_prep/explorer/browser_check.py)
window.__explorer = { state, setMode, select, closePanel, get scene() { return scene; }, get plot() { return plot; },
  get D() { return D; }, get M() { return M; }, get K() { return K; }, get spectra() { return spectra; } };

boot();
