// Loading of the map data (meta.json, core.bin, knn.bin) and of the spectrum shards.

const TYPED = {
  float32: Float32Array, float64: Float64Array, int16: Int16Array, int32: Int32Array,
  int64: BigInt64Array, uint8: Uint8Array, uint32: Uint32Array,
};

async function fetchBuffer(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  if (!onProgress || !res.body || !total) return res.arrayBuffer();
  // content-length can be the compressed size, so collect chunks and join them at the end
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    onProgress(Math.min(1, got / total));
  }
  const buf = new Uint8Array(got);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.length; }
  return buf.buffer;
}

function views(buffer, layout) {
  const out = {};
  for (const [name, { dtype, shape, offset }] of Object.entries(layout)) {
    const T = TYPED[dtype];
    const n = shape.reduce((a, b) => a * b, 1);
    out[name] = new T(buffer, offset, n);
  }
  return out;
}

export async function loadMap(base, onProgress) {
  const meta = await (await fetch(`${base}/meta.json`)).json();
  const core = views(await fetchBuffer(`${base}/core.bin`, (f) => onProgress(0.1 + 0.6 * f)), meta.core);
  onProgress(0.75);
  return { meta, core };
}

export async function loadKnn(base, meta) {
  return views(await fetchBuffer(`${base}/knn.bin`), meta.knn);
}

// Spectrum shards: SHARD objects per file; LRU cache of decoded shards.
export class Spectra {
  constructor(base, meta) {
    this.base = base;
    this.meta = meta;
    this.cache = new Map();
    this.max = 48;
  }

  shardOf(i) { return Math.floor(i / this.meta.shard); }

  async shard(s) {
    if (this.cache.has(s)) {
      const p = this.cache.get(s);
      this.cache.delete(s);
      this.cache.set(s, p);
      return p;
    }
    const p = (async () => {
      const buf = await fetchBuffer(`${this.base}/shards/${String(s).padStart(4, '0')}.bin`);
      const L = new DataView(buf).getUint32(0, true);
      const recs = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, L)));
      const nf = this.meta.flux.n, ne = this.meta.err.n, m = recs.length;
      const fq = new Int16Array(buf, 4 + L, m * nf);
      const eq = new Int16Array(buf, 4 + L + 2 * m * nf, m * ne);
      return { recs, fq, eq };
    })();
    p.catch(() => this.cache.delete(s));
    this.cache.set(s, p);
    while (this.cache.size > this.max) this.cache.delete(this.cache.keys().next().value);
    return p;
  }

  // Returns { rec, flux, err } for shown object i; flux and err are Float32 with NaN for no data.
  async get(i) {
    const { recs, fq, eq } = await this.shard(this.shardOf(i));
    const j = i % this.meta.shard;
    const rec = recs[j];
    const nf = this.meta.flux.n, ne = this.meta.err.n;
    const flux = new Float32Array(nf), err = new Float32Array(ne);
    for (let k = 0; k < nf; k++) { const q = fq[j * nf + k]; flux[k] = q === -32768 ? NaN : q * rec.fs; }
    for (let k = 0; k < ne; k++) { const q = eq[j * ne + k]; err[k] = q === -32768 ? NaN : q * rec.es; }
    return { rec, flux, err };
  }
}
