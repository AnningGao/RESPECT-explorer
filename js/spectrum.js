// Canvas plot of one spectrum, with optional overlays, line markers, shaded regions and brackets.

export const LINES = [
  ['Lyα', 1215.67], ['N V', 1240.14], ['Si IV', 1396.76], ['C IV', 1549.06], ['He II', 1640.42],
  ['C III]', 1908.73], ['Mg II', 2798.75], ['[Ne V]', 3426.84], ['[O II]', 3728.48], ['[Ne III]', 3869.85],
  ['Hδ', 4102.89], ['Hγ', 4341.68], ['Hβ', 4862.68], ['[O III]', 4960.30, false], ['[O III]', 5008.24],
  ['He I', 5877.25], ['[O I]', 6302.05], ['Hα', 6564.61], ['[N II]', 6585.27, false], ['[S II]', 6725.0],
];

const C = {
  grid: 'rgba(160,180,220,0.08)', axis: 'rgba(160,180,220,0.30)', text: '#9aa6bd', dim: '#66728a',
  main: '#eef2fa', band: 'rgba(160,180,220,0.13)',
};

function niceStep(span, n) {
  const raw = span / n, p = 10 ** Math.floor(Math.log10(raw)), f = raw / p;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p;
}

export function smooth(a, k) {
  if (k <= 1) return a;
  const n = a.length, h = Math.floor(k / 2), out = new Float32Array(n);
  const cs = new Float64Array(n + 1), cn = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) {
    const ok = Number.isFinite(a[i]);
    cs[i + 1] = cs[i] + (ok ? a[i] : 0); cn[i + 1] = cn[i] + (ok ? 1 : 0);
  }
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(a[i])) { out[i] = NaN; continue; }
    const lo = Math.max(0, i - h), hi = Math.min(n, i + h + 1);
    out[i] = (cs[hi] - cs[lo]) / (cn[hi] - cn[lo]);
  }
  return out;
}

function percentile(vals, q) {
  if (!vals.length) return NaN;
  vals.sort((a, b) => a - b);
  return vals[Math.min(vals.length - 1, Math.max(0, Math.round(q * (vals.length - 1))))];
}

export class SpectrumPlot {
  constructor(canvas, meta) {
    this.c = canvas;
    this.ctx = canvas.getContext('2d');
    this.meta = meta;
    this.state = null;
    this.view = null;
    this.hoverX = null;
    this.pad = { l: 54, r: 14, t: 26, b: 34 };
    const ro = new ResizeObserver(() => this.draw());
    ro.observe(canvas);
    this.bindEvents();
  }

  lamFlux(k) { return 10 ** (this.meta.flux.log10_lam0 + k * this.meta.flux.dlog10); }
  lamErr(k) { return 10 ** (this.meta.err.log10_lam0 + k * this.meta.err.dlog10); }

  // state: { spectra: [{flux, err, z, color, width, alpha, label, scale}], frame, smooth,
  //          markers: [{z, color, dash, labels}], regions: [{lo, hi, color, label}] (main rest frame),
  //          brackets: [{lo, hi, color, label}] (main rest frame), title }
  set(state, keepView = false) {
    this.state = state;
    this.smoothed = state.spectra.map((s) => smooth(s.flux, state.smooth || 1));
    if (!keepView || !this.view) this.view = state.view ? [...state.view] : this.fullRange();
    this.draw();
  }

  // x of a spectrum pixel in the plot frame
  xOf(lam, z) {
    const s = this.state;
    if (s.frame === 'obs') return lam;
    return lam / (1 + z);
  }

  fullRange() {
    const s = this.state, m = s.spectra[0];
    const n = this.meta.flux.n;
    let lo = Infinity, hi = -Infinity;
    for (const sp of s.frame === 'rest' ? s.spectra : [m]) {
      let a = 0, b = n - 1;
      while (a < n && !Number.isFinite(sp.flux[a])) a++;
      while (b > 0 && !Number.isFinite(sp.flux[b])) b--;
      if (a >= b) continue;
      lo = Math.min(lo, this.xOf(this.lamFlux(a), sp.z));
      hi = Math.max(hi, this.xOf(this.lamFlux(b), sp.z));
      if (s.frame === 'rest') break;      // the main spectrum sets the default rest range
    }
    if (!Number.isFinite(lo)) { lo = this.xOf(3600, m.z); hi = this.xOf(9824, m.z); }
    return [lo, hi];
  }

  // markers and regions are given in the main spectrum's rest frame; convert to plot x
  restToX(lamRest) {
    const z = this.state.spectra[0].z;
    return this.state.frame === 'obs' ? lamRest * (1 + z) : lamRest;
  }

  setView(lo, hi) { this.view = [lo, hi]; this.draw(); }

  draw() {
    const c = this.c, ctx = this.ctx;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = c.clientWidth, H = c.clientHeight;
    if (!W || !H) return;
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
      c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const s = this.state;
    if (!s) return;
    const P = this.pad, pw = W - P.l - P.r, ph = H - P.t - P.b;
    const [x0, x1] = this.view;
    const X = (x) => P.l + ((x - x0) / (x1 - x0)) * pw;

    // y range from the visible pixels of all spectra
    const vals = [];
    s.spectra.forEach((sp, j) => {
      const f = this.smoothed[j], sc = sp.scale || 1;
      for (let k = 0; k < f.length; k++) {
        if (!Number.isFinite(f[k])) continue;
        const x = this.xOf(this.lamFlux(k), sp.z);
        if (x >= x0 && x <= x1) vals.push(f[k] * sc);
      }
    });
    let lo = percentile(vals.slice(), 0.005), hi = percentile(vals, 0.995);
    if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
    const span = Math.max(hi - lo, 1e-3);
    lo -= 0.08 * span; hi += 0.12 * span;
    if (lo > 0 && lo < 0.3 * hi) lo = 0;
    if ((s.brackets || []).length) lo -= (0.1 + 0.07 * s.brackets.length) * (hi - lo);   // room for the brackets
    const Y = (y) => P.t + (1 - (y - lo) / (hi - lo)) * ph;
    this.geom = { X, Y, x0, x1, lo, hi, P, pw, ph };

    // grid and ticks
    ctx.font = '11px ui-monospace, Menlo, monospace';
    ctx.fillStyle = C.text;
    ctx.strokeStyle = C.grid;
    ctx.lineWidth = 1;
    const xs = niceStep(x1 - x0, Math.max(3, Math.floor(pw / 90)));
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (let x = Math.ceil(x0 / xs) * xs; x <= x1; x += xs) {
      const px = Math.round(X(x)) + 0.5;
      ctx.beginPath(); ctx.moveTo(px, P.t); ctx.lineTo(px, P.t + ph); ctx.stroke();
      ctx.fillText(String(Math.round(x)), px, P.t + ph + 6);
    }
    const ys = niceStep(hi - lo, 4);
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let y = Math.ceil(lo / ys) * ys; y <= hi; y += ys) {
      const py = Math.round(Y(y)) + 0.5;
      ctx.beginPath(); ctx.moveTo(P.l, py); ctx.lineTo(P.l + pw, py); ctx.stroke();
      ctx.fillText(Math.abs(y) < 1e-9 ? '0' : +y.toPrecision(3) + '', P.l - 6, py);
    }
    if (lo < 0 && hi > 0) {
      ctx.strokeStyle = C.axis; ctx.setLineDash([2, 3]);
      ctx.beginPath(); ctx.moveTo(P.l, Y(0)); ctx.lineTo(P.l + pw, Y(0)); ctx.stroke(); ctx.setLineDash([]);
    }
    ctx.fillStyle = C.dim; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    ctx.font = '11.5px Inter, system-ui, sans-serif';
    ctx.fillText(s.frame === 'obs' ? 'Observed wavelength (Å)' : 'Rest-frame wavelength (Å)', P.l + pw / 2, H - 1);
    ctx.save(); ctx.translate(11, P.t + ph / 2); ctx.rotate(-Math.PI / 2); ctx.textBaseline = 'middle';
    ctx.fillText(s.yLabel || 'Flux (10⁻¹⁷ erg s⁻¹ cm⁻² Å⁻¹)', 0, 0); ctx.restore();

    ctx.save();
    ctx.beginPath(); ctx.rect(P.l, P.t - 22, pw, ph + 22); ctx.clip();

    // shaded regions (main rest frame)
    for (const r of s.regions || []) {
      const a = X(this.restToX(r.lo)), b = X(this.restToX(r.hi));
      ctx.fillStyle = r.color;
      ctx.fillRect(Math.min(a, b), P.t, Math.abs(b - a), ph);
      if (r.label && Math.abs(b - a) > 30) {
        ctx.fillStyle = r.labelColor || C.text; ctx.font = '11px Inter, system-ui, sans-serif';
        ctx.textAlign = 'left'; ctx.textBaseline = 'top';
        ctx.fillText(r.label, Math.min(a, b) + 4, P.t + 4 + (r.row || 0) * 14);
      }
    }
    // brackets (main rest frame) along the bottom
    (s.brackets || []).forEach((r, j) => {
      const a = X(this.restToX(r.lo)), b = X(this.restToX(r.hi)), y = P.t + ph - 7 - 16 * j;
      ctx.strokeStyle = r.color; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(a, y - 4); ctx.lineTo(a, y); ctx.lineTo(b, y); ctx.lineTo(b, y - 4); ctx.stroke();
      ctx.fillStyle = r.color; ctx.font = '10.5px Inter, system-ui, sans-serif'; ctx.textBaseline = 'middle';
      // label outside the bracket, on the side with more room
      const right = P.l + pw - Math.max(a, b) > Math.min(a, b) - P.l;
      ctx.textAlign = right ? 'left' : 'right';
      ctx.fillText(r.label, right ? Math.max(a, b) + 6 : Math.min(a, b) - 6, y);
    });

    // error band of the main spectrum
    const m = s.spectra[0];
    if (m.err && s.showErr !== false) {
      const sm = this.smoothed[0], ne = this.meta.err.n, ratio = this.meta.flux.n / ne;
      ctx.fillStyle = C.band;
      ctx.beginPath();
      const top = [], bot = [];
      for (let k = 0; k < ne; k++) {
        const e = m.err[k];
        const kf = Math.min(this.meta.flux.n - 1, Math.round((k + 0.5) * ratio - 0.5));
        const f = sm[kf];
        const x = this.xOf(this.lamErr(k), m.z);
        if (!Number.isFinite(e) || !Number.isFinite(f) || x < x0 - (x1 - x0) * 0.05 || x > x1 + (x1 - x0) * 0.05) {
          if (top.length) { this.band(ctx, top, bot); top.length = 0; bot.length = 0; }
          continue;
        }
        const es = e / Math.sqrt(Math.max(1, s.smooth || 1));
        top.push([X(x), Y(f + es)]); bot.push([X(x), Y(f - es)]);
      }
      if (top.length) this.band(ctx, top, bot);
    }

    // spectra: overlays first, the main spectrum last
    for (let j = s.spectra.length - 1; j >= 0; j--) {
      const sp = s.spectra[j], f = this.smoothed[j], sc = sp.scale || 1;
      ctx.strokeStyle = sp.color || C.main;
      ctx.globalAlpha = sp.alpha ?? 1;
      ctx.lineWidth = sp.width || (j === 0 ? 1.3 : 1.1);
      ctx.lineJoin = 'round';
      ctx.beginPath();
      let pen = false;
      for (let k = 0; k < f.length; k++) {
        const x = this.xOf(this.lamFlux(k), sp.z);
        if (!Number.isFinite(f[k]) || x < x0 - 50 || x > x1 + 50) { pen = false; continue; }
        const px = X(x), py = Y(f[k] * sc);
        if (pen) ctx.lineTo(px, py); else { ctx.moveTo(px, py); pen = true; }
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // emission-line markers
    let lastLabel = -1e9;
    for (const mk of s.markers || []) {
      ctx.strokeStyle = mk.color; ctx.fillStyle = mk.color;
      ctx.setLineDash(mk.dash || []);
      ctx.lineWidth = mk.width || 1;
      lastLabel = -1e9;
      for (const [name, lam0, label = true] of LINES) {
        // marker set at redshift mk.z, drawn in the main spectrum's frame
        const lamRestMain = (lam0 * (1 + mk.z)) / (1 + m.z);
        const x = X(this.restToX(lamRestMain));
        if (x < P.l - 2 || x > P.l + pw + 2) continue;
        ctx.globalAlpha = mk.alpha ?? 0.55;
        ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, P.t + (mk.top || 0)); ctx.lineTo(Math.round(x) + 0.5, P.t + ph); ctx.stroke();
        ctx.globalAlpha = 1;
        if (mk.labels && label && x - lastLabel > 34) {
          ctx.font = '10.5px Inter, system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
          ctx.fillText(name, x, P.t - 4 + (mk.labelDy || 0));
          lastLabel = x;
        }
      }
      ctx.setLineDash([]);
    }
    ctx.restore();

    // frame
    ctx.strokeStyle = C.axis; ctx.lineWidth = 1;
    ctx.strokeRect(P.l + 0.5, P.t + 0.5, pw, ph);

    // crosshair readout
    if (this.hoverX !== null && this.hoverX >= P.l && this.hoverX <= P.l + pw) {
      const x = x0 + ((this.hoverX - P.l) / pw) * (x1 - x0);
      ctx.strokeStyle = 'rgba(233,237,245,0.35)';
      ctx.beginPath(); ctx.moveTo(this.hoverX + 0.5, P.t); ctx.lineTo(this.hoverX + 0.5, P.t + ph); ctx.stroke();
      const obs = s.frame === 'obs' ? x : x * (1 + m.z), rest = s.frame === 'obs' ? x / (1 + m.z) : x;
      const k = Math.round((Math.log10(obs) - this.meta.flux.log10_lam0) / this.meta.flux.dlog10);
      const fv = this.smoothed[0][k];
      const txt = `λobs ${obs.toFixed(1)}  λrest ${rest.toFixed(1)}  f ${Number.isFinite(fv) ? fv.toPrecision(3) : '–'}`;
      ctx.font = '11px ui-monospace, Menlo, monospace';
      const tw = ctx.measureText(txt).width;
      ctx.fillStyle = 'rgba(8,12,22,0.85)';
      ctx.fillRect(P.l + pw - tw - 14, P.t + 4, tw + 10, 18);
      ctx.fillStyle = C.text; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(txt, P.l + pw - 9, P.t + 13);
    }
  }

  band(ctx, top, bot) {
    ctx.beginPath();
    top.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    for (let i = bot.length - 1; i >= 0; i--) ctx.lineTo(bot[i][0], bot[i][1]);
    ctx.closePath();
    ctx.fill();
  }

  bindEvents() {
    const c = this.c;
    let drag = null;
    c.addEventListener('wheel', (e) => {
      if (!this.geom) return;
      e.preventDefault();
      const { P, pw } = this.geom, [x0, x1] = this.view;
      const fx = Math.min(1, Math.max(0, (e.offsetX - P.l) / pw));
      const xc = x0 + fx * (x1 - x0);
      const k = Math.exp(Math.sign(e.deltaY) * Math.min(0.35, Math.abs(e.deltaY) / 400));
      const w = Math.min(8000, Math.max(15, (x1 - x0) * k));
      this.setView(xc - fx * w, xc + (1 - fx) * w);
    }, { passive: false });
    c.addEventListener('pointerdown', (e) => { drag = { x: e.offsetX, v: [...this.view] }; c.setPointerCapture(e.pointerId); });
    c.addEventListener('pointermove', (e) => {
      this.hoverX = e.offsetX;
      if (drag && this.geom) {
        const dx = ((e.offsetX - drag.x) / this.geom.pw) * (drag.v[1] - drag.v[0]);
        this.view = [drag.v[0] - dx, drag.v[1] - dx];
      }
      this.draw();
    });
    c.addEventListener('pointerup', () => { drag = null; });
    c.addEventListener('pointerleave', () => { this.hoverX = null; this.draw(); });
    c.addEventListener('dblclick', () => { if (this.state) this.setView(...this.fullRange()); });
  }
}

// Small plot of one emission line in velocity space around the catalog redshift:
// dashed line at 0 (catalog z), solid aqua line at dv (predicted z).
export function drawLineZoom(canvas, meta, flux, z, lam0, name, dv, err) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = canvas.clientWidth, H = canvas.clientHeight;
  canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const V = 8000, c = 299792.458, P = { l: 8, r: 8, t: 18, b: 18 };
  const pw = W - P.l - P.r, ph = H - P.t - P.b;
  const pts = [];
  for (let k = 0; k < flux.length; k++) {
    const lam = 10 ** (meta.flux.log10_lam0 + k * meta.flux.dlog10);
    const v = c * (lam / (lam0 * (1 + z)) - 1);
    if (v >= -V && v <= V && Number.isFinite(flux[k])) pts.push([v, flux[k]]);
  }
  ctx.font = '11px Inter, system-ui, sans-serif'; ctx.fillStyle = '#c9d1e0'; ctx.textBaseline = 'top'; ctx.textAlign = 'left';
  ctx.fillText(name, P.l, 2);
  ctx.strokeStyle = 'rgba(160,180,220,0.30)'; ctx.lineWidth = 1;
  ctx.strokeRect(P.l + 0.5, P.t + 0.5, pw, ph);
  if (pts.length < 5) { ctx.fillStyle = '#66728a'; ctx.fillText('no data', P.l + 6, P.t + 6); return; }
  const ys = pts.map((p) => p[1]).sort((a, b) => a - b);
  let lo = ys[Math.floor(0.02 * (ys.length - 1))], hi = ys[Math.ceil(0.98 * (ys.length - 1))];
  const sp = Math.max(hi - lo, 1e-3); lo -= 0.1 * sp; hi += 0.15 * sp;
  const X = (v) => P.l + ((v + V) / (2 * V)) * pw, Y = (y) => P.t + (1 - (y - lo) / (hi - lo)) * ph;
  // catalog (0) and predicted (dv) markers
  ctx.setLineDash([4, 4]); ctx.strokeStyle = 'rgba(154,166,189,0.8)';
  ctx.beginPath(); ctx.moveTo(X(0) + 0.5, P.t); ctx.lineTo(X(0) + 0.5, P.t + ph); ctx.stroke();
  ctx.setLineDash([]);
  if (Math.abs(dv) < V) {
    if (err > 0) { ctx.fillStyle = 'rgba(127,224,208,0.12)'; ctx.fillRect(X(dv - err), P.t, X(dv + err) - X(dv - err), ph); }
    ctx.strokeStyle = '#7fe0d0'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(X(dv) + 0.5, P.t); ctx.lineTo(X(dv) + 0.5, P.t + ph); ctx.stroke();
  }
  ctx.strokeStyle = '#eef2fa'; ctx.lineWidth = 1.2; ctx.lineJoin = 'round';
  ctx.beginPath();
  pts.forEach(([v, y], i) => (i ? ctx.lineTo(X(v), Y(y)) : ctx.moveTo(X(v), Y(y))));
  ctx.stroke();
  ctx.fillStyle = '#66728a'; ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.textBaseline = 'bottom';
  ctx.textAlign = 'left'; ctx.fillText(`-${V / 1000}k`, P.l + 2, H - 2);
  ctx.textAlign = 'center'; ctx.fillText('0 km/s', X(0), H - 2);
  ctx.textAlign = 'right'; ctx.fillText(`+${V / 1000}k`, P.l + pw - 2, H - 2);
}
