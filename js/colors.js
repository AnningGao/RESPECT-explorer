// Color ramps. Interpolation is in OKLab, so steps look even.

function hexToRgb(h) {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
const toLin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

function rgbToOklab([r, g, b]) {
  r = toLin(r); g = toLin(g); b = toLin(b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
          1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
          0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
function oklabToRgb([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const c = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
             -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
             -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  return c.map((v) => Math.min(1, Math.max(0, toSrgb(Math.max(0, v)))));
}

// A ramp is a list of hex stops at even spacing; lut(256) gives Float32 RGB triples in sRGB.
export function makeLut(stops, n = 256) {
  const labs = stops.map((h) => rgbToOklab(hexToRgb(h)));
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const t = (i / (n - 1)) * (labs.length - 1);
    const k = Math.min(labs.length - 2, Math.floor(t));
    const f = t - k;
    const lab = labs[k].map((v, j) => v + (labs[k + 1][j] - v) * f);
    out.set(oklabToRgb(lab), i * 3);
  }
  return out;
}

export function cssGradient(stops) {
  return `linear-gradient(90deg, ${stops.map((s, i) => `${s} ${(100 * i) / (stops.length - 1)}%`).join(', ')})`;
}

// Redshift: lightness rises monotonically from blue to cream, so the ramp reads as an order.
export const Z_STOPS = ['#3f6fdc', '#7062ea', '#a95add', '#e2609f', '#ff8a72', '#ffc58f', '#fff0c9'];
export const Z_MAX = 4.5;
export const Z_LUT = makeLut(Z_STOPS);

// Type II score percentile: one violet hue, dim to bright.
export const S_STOPS = ['#2c2850', '#5b4fae', '#9887ef', '#c7bbff', '#f3efff'];
export const S_LUT = makeLut(S_STOPS);

export function lutColor(lut, t) {
  const i = Math.max(0, Math.min(255, Math.round(t * 255))) * 3;
  return [lut[i], lut[i + 1], lut[i + 2]];
}

export const CLASS_COLORS = { BAL: '#e76624', narrow: '#338ced', none: '#7c8698' };
export const NEIGHBOR_COLORS = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b'];
