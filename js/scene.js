// The 3D point cloud (three.js), CPU picking, and a 2D overlay for lines and markers.
//
// Performance notes:
// - Points are soft sprites accumulated additively in a half-float target at a reduced pixel ratio
//   (at most 1.25, lowered automatically when frames are slow); a tone-map pass draws them, with the
//   background gradient, onto an opaque canvas. Lines and labels use a separate 2D canvas at full
//   resolution, so they stay sharp.
// - The scene renders only when something changes.
// - Wheel / trackpad zoom is our own: every event adds a clamped amount to a small accumulator that is
//   eased out over a few frames, towards the point under the cursor. A trackpad momentum burst can
//   therefore not throw the camera to its distance limits.
import * as THREE from 'three';
import { OrbitControls } from '../vendor/OrbitControls.js';

const VERT = /* glsl */ `
attribute vec3 aColor;
attribute float aSize;
attribute float aAlpha;
uniform float uScale;
uniform float uSize;
uniform float uAlpha;
uniform float uFocus;
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float depth = -mv.z;
  float s = aSize * uSize * uScale / max(depth, 1e-3);
  // depth cue: points behind the orbit centre fade a little; points very close to the camera fade out
  float a = aAlpha * uAlpha * clamp(1.45 - 0.45 * (depth / uFocus), 0.45, 1.15) * smoothstep(0.025, 0.08, depth);
  if (s < 1.6) { a *= s / 1.6; s = 1.6; }      // keep tiny points round: fade them instead
  if (s > 7.0) { float s2 = 7.0 + (s - 7.0) * 0.3; a *= min(1.0, 1.6 * s2 / s + 0.35); s = s2; }   // grow slowly when zoomed in
  if (s > 24.0) { a *= 24.0 / s; s = 24.0; }      // cap the fill rate
  gl_PointSize = (aAlpha <= 0.0 || a < 0.002) ? 0.0 : s;
  vColor = aColor;
  vAlpha = a;
}`;

const FRAG = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(p, p);
  if (r2 > 1.0) discard;
  float glow = exp(-r2 * 4.0);
  float core = smoothstep(0.32, 0.0, r2) * 0.55;
  gl_FragColor = vec4(vColor * (glow + core) * vAlpha, 1.0);
}`;

// Tone map of the accumulated (additive) light: compress the luminance and keep the hue, so that dense
// regions keep their color; then draw it over the background gradient (opaque output).
const POST_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const POST_FRAG = /* glsl */ `
uniform sampler2D tAccum;
uniform float uAspect;
varying vec2 vUv;
vec3 background(vec2 uv) {
  vec2 p = uv - vec2(0.55, 0.55); p.x *= uAspect;
  vec2 q = uv - vec2(0.15, 0.10); q.x *= uAspect;
  return vec3(0.016, 0.024, 0.051) + vec3(0.036, 0.052, 0.125) * exp(-dot(p, p) * 2.4)
       + vec3(0.040, 0.016, 0.060) * exp(-dot(q, q) * 4.0);
}
void main() {
  vec3 c = texture2D(tAccum, vUv).rgb;
  float L = dot(c, vec3(0.2126, 0.7152, 0.0722));
  vec3 o = L > 1e-5 ? c * (1.0 - exp(-1.6 * L)) / (1.6 * L) * 1.15 : c;
  float m = max(o.r, max(o.g, o.b));
  if (m > 1.0) o = mix(o / m, vec3(1.0), clamp((m - 1.0) * 0.35, 0.0, 0.5));
  float a = clamp(max(o.r, max(o.g, o.b)), 0.0, 1.0);
  float dither = (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
  gl_FragColor = vec4(background(vUv) * (1.0 - a) + o + dither, 1.0);
}`;

const BG = 0x04060d;
const MIN_DIST = 0.12, MAX_DIST = 9;

export class Scene {
  constructor(glCanvas, overlayCanvas, positions) {
    this.n = positions.length / 3;
    this.pos = positions;
    this.canvas = glCanvas;
    this.renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: false, alpha: false, powerPreference: 'high-performance' });
    this.renderer.setClearColor(BG, 1);
    this.maxPR = Math.min(window.devicePixelRatio || 1, 1.25);   // soft sprites need no more
    this.quality = 1;                                            // lowered when frames are slow (0.5 - 1)
    this.renderer.setPixelRatio(this.maxPR);
    this.overlayPR = Math.min(window.devicePixelRatio || 1, 2);  // lines and text stay sharp
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(42, 1, 0.01, 50);
    // home view: look at the centre of the bounding box from a fixed direction, far enough to fit it
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i++) {
      const d = i % 3;
      if (positions[i] < lo[d]) lo[d] = positions[i];
      if (positions[i] > hi[d]) hi[d] = positions[i];
    }
    const centre = new THREE.Vector3((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2);
    this.extent = { half: [(hi[0] - lo[0]) / 2, (hi[1] - lo[1]) / 2, (hi[2] - lo[2]) / 2] };
    this.home = { dir: new THREE.Vector3(0.12, 0.16, 1).normalize(), target: centre, pos: new THREE.Vector3() };
    this.camera.position.set(0, 0, 3);

    this.controls = new OrbitControls(this.camera, glCanvas);
    this.controls.target.copy(this.home.target);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.rotateSpeed = 0.6;
    this.controls.minDistance = MIN_DIST;
    this.controls.maxDistance = MAX_DIST;
    this.controls.autoRotate = true;
    this.controls.autoRotateSpeed = 0.35;
    this.controls.addEventListener('start', () => { this.onUserStart?.(); });
    // our own wheel zoom; OrbitControls keeps touch pinch
    this.zoomAcc = 0;
    this.zoomCursor = { x: 0, y: 0 };
    // window capture phase: runs before OrbitControls' own wheel listener on the canvas
    window.addEventListener('wheel', (e) => { if (e.target === glCanvas) this.onWheel(e); }, { passive: false, capture: true });

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.aColor = new THREE.BufferAttribute(new Float32Array(this.n * 3), 3);
    this.aSize = new THREE.BufferAttribute(new Float32Array(this.n).fill(1), 1);
    this.aAlpha = new THREE.BufferAttribute(new Float32Array(this.n).fill(1), 1);
    for (const a of [this.aColor, this.aSize, this.aAlpha]) a.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aColor', this.aColor);
    g.setAttribute('aSize', this.aSize);
    g.setAttribute('aAlpha', this.aAlpha);
    g.computeBoundingSphere();
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG,
      uniforms: { uScale: { value: 1 }, uSize: { value: 0.011 }, uAlpha: { value: 0.55 }, uFocus: { value: 3 } },
      transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(g, this.material);
    this.points.frustumCulled = false;
    this.scene.add(this.points);

    // half-float accumulation target + tone-map pass (falls back to direct rendering)
    const gl = this.renderer.getContext();
    this.hdr = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
    if (this.hdr) {
      this.rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false, stencilBuffer: false });
      this.post = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
        vertexShader: POST_VERT, fragmentShader: POST_FRAG,
        uniforms: { tAccum: { value: this.rt.texture }, uAspect: { value: 1 } },
        depthTest: false, depthWrite: false,
      }));
      this.post.frustumCulled = false;
      this.postScene = new THREE.Scene();
      this.postScene.add(this.post);
      this.postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      this.material.uniforms.uAlpha.value = 0.8;
    }

    this.overlay = overlayCanvas;
    this.ctx = overlayCanvas.getContext('2d');
    this.dirty = true;
    this.version = 0;
    this.projVersion = -1;
    this.screen = new Float32Array(this.n * 3);
    this.anim = null;
    this.tween = null;
    this.moving = false;
    this.stats = { frames: 0, ema: 16, lastT: null, sinceChange: 0, rendered: 0 };
    this.drawOverlay = () => {};
    this.resize();
    window.addEventListener('resize', () => this.resize());
    const loop = (t) => {
      requestAnimationFrame(loop);
      this.frame(t);
    };
    requestAnimationFrame(loop);
  }

  glPR() { return this.maxPR * this.quality; }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.w = w; this.h = h;
    this.renderer.setPixelRatio(this.glPR());
    this.renderer.setSize(w, h, false);
    if (this.rt) {
      const v = this.renderer.getDrawingBufferSize(new THREE.Vector2());
      this.rt.setSize(v.x, v.y);
      this.post.material.uniforms.uAspect.value = w / h;
    }
    if (this.centerTarget !== undefined) this.center = this.centerTarget = Math.min(this.centerTarget, w);
    this.applyOffset();
    this.overlay.width = Math.round(w * this.overlayPR);
    this.overlay.height = Math.round(h * this.overlayPR);
    this.material.uniforms.uScale.value = (h * this.glPR() * 0.5) / Math.tan((this.camera.fov * Math.PI) / 360);
    this.fitHome(this.freeWidth);
    this.dirty = true;
  }

  // distance at which the cloud's x-y extent fits the area of width `width` px (default: the canvas)
  fitHome(width) {
    const t = Math.tan((this.camera.fov * Math.PI) / 360);
    const aspect = (width || this.w) / this.h;
    const [hx, hy, hz] = this.extent.half;
    const d = 1.12 * Math.max(hy / t, hx / (t * aspect)) + hz;
    this.home.pos.copy(this.home.target).addScaledVector(this.home.dir, d);
  }

  requestRender() { this.dirty = true; }

  // Move the projection centre to screen x = xc (CSS px), e.g. the middle of the area left of the panel.
  setCenterX(xc) {
    if (Math.abs(xc - (this.centerTarget ?? this.w / 2)) < 1) return;
    this.centerTarget = xc;
    this.offsetTween = { t0: null, from: this.center ?? this.w / 2, to: xc };
  }

  applyOffset() {
    const xc = this.center ?? this.w / 2, w = this.w, h = this.h;
    if (Math.abs(xc - w / 2) < 0.5) {
      this.camera.aspect = w / h;
      this.camera.clearViewOffset();
    } else {
      // a wider virtual frame whose centre falls at xc; the canvas shows a w-wide window of it
      const full = 2 * Math.max(xc, w - xc);
      const off = xc < w / 2 ? full - w : 0;
      this.camera.aspect = full / h;
      this.camera.setViewOffset(full, h, off, 0, w, h);
    }
    this.camera.updateProjectionMatrix();
  }

  // ---------------------------------------------------------------- zoom
  onWheel(e) {
    e.preventDefault();
    e.stopImmediatePropagation();          // OrbitControls does not see the wheel
    let d = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1);
    if (e.ctrlKey) d *= 3;                 // trackpad pinch sends small deltas with ctrlKey
    d = Math.max(-50, Math.min(50, d));    // one event never zooms by more than a few percent
    const z = d * 0.0013;                  // 100 px (one mouse-wheel notch) = 1.14x
    if (z * this.zoomAcc < 0) this.zoomAcc = 0;    // a change of direction responds at once
    this.zoomAcc = Math.max(-0.35, Math.min(0.35, this.zoomAcc + z));
    this.zoomCursor.x = e.clientX; this.zoomCursor.y = e.clientY;
    this.tween = null;
    this.onUserStart?.();
  }

  // dolly by exp(step) about the point under the cursor on the plane through the orbit target
  applyZoom(step) {
    const C = this.camera.position, T = this.controls.target;
    const d = C.distanceTo(T);
    const d2 = Math.min(MAX_DIST, Math.max(MIN_DIST, d * Math.exp(step)));
    const r = d2 / d;
    if (Math.abs(r - 1) < 1e-6) { this.zoomAcc = 0; return; }
    const ndc = new THREE.Vector3((this.zoomCursor.x / this.w) * 2 - 1, 1 - (this.zoomCursor.y / this.h) * 2, 0.5);
    this.camera.updateMatrixWorld();
    const dir = ndc.unproject(this.camera).sub(C).normalize();
    const n = T.clone().sub(C).divideScalar(d);
    const cos = dir.dot(n);
    const P = cos > 0.2 ? C.clone().addScaledVector(dir, d / cos) : T.clone();
    C.sub(P).multiplyScalar(r).add(P);
    T.sub(P).multiplyScalar(r).add(P);
  }

  // ---------------------------------------------------------------- frame loop
  frame(t) {
    const dt = this.prevT === undefined ? 16 : Math.min(100, Math.max(1, t - this.prevT));
    this.prevT = t;
    let moved = false;
    if (this.tween) moved = this.stepTween(t) || moved;
    if (this.offsetTween) {
      const o = this.offsetTween;
      if (o.t0 === null) o.t0 = t;
      const f = Math.min(1, (t - o.t0) / 450), e = 1 - (1 - f) ** 3;
      this.center = o.from + (o.to - o.from) * e;
      this.applyOffset();
      if (f >= 1) this.offsetTween = null;
      moved = true;
    }
    if (Math.abs(this.zoomAcc) > 1e-4) {
      // ease out with a time constant of 70 ms, independent of the frame rate
      let step = this.zoomAcc * (1 - Math.exp(-dt / 70));
      step = Math.sign(step) * Math.min(Math.max(Math.abs(step), 5e-4), Math.abs(this.zoomAcc));
      this.zoomAcc -= step;
      this.applyZoom(step);
      moved = true;
    } else this.zoomAcc = 0;
    moved = this.controls.update() || moved;
    if (this.anim) { this.stepAnim(t); moved = true; }
    this.moving = moved;
    if (moved || this.dirty || this.overlayAnimating) {
      this.material.uniforms.uFocus.value = this.camera.position.distanceTo(this.controls.target);
      if (this.rt) {
        this.renderer.setRenderTarget(this.rt);
        this.renderer.setClearColor(0x000000, 0);
        this.renderer.clear();
        this.renderer.render(this.scene, this.camera);
        this.renderer.setRenderTarget(null);
        this.renderer.setClearColor(BG, 1);
        this.renderer.render(this.postScene, this.postCamera);
      } else {
        this.renderer.render(this.scene, this.camera);
      }
      this.version++;
      this.ctx.setTransform(this.overlayPR, 0, 0, this.overlayPR, 0, 0);
      this.ctx.clearRect(0, 0, this.w, this.h);
      this.drawOverlay(this.ctx, t);
      this.dirty = false;
      this.adapt(t);
    } else {
      this.stats.lastT = null;
    }
  }

  // Lower the pixel ratio of the point pass when consecutive frames are slow; raise it again when fast.
  adapt(t) {
    const s = this.stats;
    s.rendered++;
    if (s.lastT !== null) {
      const dt = Math.min(t - s.lastT, 250);
      s.ema += (dt - s.ema) * 0.25;
      s.frames++;
      s.sinceChange++;
      // step down fast (after ~6 slow frames), step up slowly (after 4 s of fast frames)
      if (s.frames >= 6 && s.sinceChange >= 6 && s.ema > 24 && this.quality > 0.5) this.setQuality(Math.max(0.5, this.quality * 0.8));
      else if (s.sinceChange > 240 && s.ema < 13 && this.quality < 1) this.setQuality(Math.min(1, this.quality * 1.15));
    }
    s.lastT = t;
  }

  setQuality(q) {
    this.quality = q;
    this.stats.sinceChange = 0;
    this.stats.frames = 0;
    this.resize();
  }

  // time the parts of one frame (ms); readPixels makes the browser wait for the GPU
  profile(n = 5) {
    const gl = this.renderer.getContext(), out = { points: 0, post: 0, overlay: 0 };
    const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    this.material.uniforms.uFocus.value = this.camera.position.distanceTo(this.controls.target);
    this.camera.updateMatrixWorld();
    for (let k = 0; k < n; k++) {
      let t = performance.now();
      if (this.rt) {
        this.renderer.setRenderTarget(this.rt); this.renderer.setClearColor(0x000000, 0); this.renderer.clear();
        this.renderer.render(this.scene, this.camera);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.HALF_FLOAT, new Uint16Array(4));
      } else { this.renderer.render(this.scene, this.camera); sync(); }
      out.points += performance.now() - t; t = performance.now();
      if (this.rt) { this.renderer.setRenderTarget(null); this.renderer.render(this.postScene, this.postCamera); sync(); }
      out.post += performance.now() - t; t = performance.now();
      this.ctx.setTransform(this.overlayPR, 0, 0, this.overlayPR, 0, 0); this.ctx.clearRect(0, 0, this.w, this.h); this.drawOverlay(this.ctx, t);
      out.overlay += performance.now() - t;
    }
    for (const k in out) out[k] = +(out[k] / n).toFixed(2);
    return out;
  }

  // ---------------------------------------------------------------- styles
  // target = { color: Float32Array(3n), size: Float32Array(n), alpha: Float32Array(n) }
  setStyle(target, ms = 450) {
    if (!ms) {
      this.aColor.array.set(target.color); this.aSize.array.set(target.size); this.aAlpha.array.set(target.alpha);
      this.aColor.needsUpdate = this.aSize.needsUpdate = this.aAlpha.needsUpdate = true;
      this.anim = null; this.dirty = true;
      return;
    }
    this.anim = {
      t0: null, ms, target,
      from: { color: this.aColor.array.slice(), size: this.aSize.array.slice(), alpha: this.aAlpha.array.slice() },
    };
  }

  stepAnim(t) {
    const a = this.anim;
    if (a.t0 === null) a.t0 = t;
    const f = Math.min(1, (t - a.t0) / a.ms);
    const e = f < 0.5 ? 2 * f * f : 1 - (-2 * f + 2) ** 2 / 2;
    const mix = (dst, from, to) => { for (let i = 0; i < dst.length; i++) dst[i] = from[i] + (to[i] - from[i]) * e; };
    mix(this.aColor.array, a.from.color, a.target.color);
    mix(this.aSize.array, a.from.size, a.target.size);
    mix(this.aAlpha.array, a.from.alpha, a.target.alpha);
    this.aColor.needsUpdate = this.aSize.needsUpdate = this.aAlpha.needsUpdate = true;
    if (f >= 1) this.anim = null;
  }

  visible(i) { return (this.anim ? this.anim.target.alpha[i] : this.aAlpha.array[i]) > 0; }

  // ---------------------------------------------------------------- projection and picking
  project() {
    if (this.projVersion === this.version) return;
    this.camera.updateMatrixWorld();
    const m = new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse).elements;
    const P = this.pos, S = this.screen, w = this.w, h = this.h;
    for (let i = 0; i < this.n; i++) {
      const x = P[3 * i], y = P[3 * i + 1], z = P[3 * i + 2];
      const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
      const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
      const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
      S[3 * i] = (cx / cw * 0.5 + 0.5) * w;
      S[3 * i + 1] = (0.5 - cy / cw * 0.5) * h;
      S[3 * i + 2] = cw;
    }
    this.projVersion = this.version;
  }

  pick(mx, my, radius = 9) {
    this.project();
    const S = this.screen, A = this.anim ? this.anim.target.alpha : this.aAlpha.array;
    let best = -1, bd = radius * radius;
    for (let i = 0; i < this.n; i++) {
      if (A[i] <= 0.02 || S[3 * i + 2] <= 0.06) continue;
      const dx = S[3 * i] - mx, dy = S[3 * i + 1] - my;
      const d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  // screen position of object i (CSS px) and its depth; null if behind the camera
  toScreen(i) {
    const v = new THREE.Vector3(this.pos[3 * i], this.pos[3 * i + 1], this.pos[3 * i + 2]);
    const d = v.clone().applyMatrix4(this.camera.matrixWorldInverse).z;
    if (d > -0.01) return null;
    v.project(this.camera);
    return { x: (v.x * 0.5 + 0.5) * this.w, y: (0.5 - v.y * 0.5) * this.h, depth: -d };
  }

  // ---------------------------------------------------------------- camera
  flyTo(i, dist = 0.55) {
    const p = new THREE.Vector3(this.pos[3 * i], this.pos[3 * i + 1], this.pos[3 * i + 2]);
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.zoomAcc = 0;
    this.startTween(p, p.clone().add(dir.multiplyScalar(dist)));
  }

  resetView() { this.zoomAcc = 0; this.fitHome(this.freeWidth); this.startTween(this.home.target.clone(), this.home.pos.clone()); }

  startTween(target, pos, ms = 900) {
    this.tween = { t0: null, ms, target0: this.controls.target.clone(), pos0: this.camera.position.clone(), target, pos };
  }

  stepTween(t) {
    const tw = this.tween;
    if (tw.t0 === null) tw.t0 = t;
    const f = Math.min(1, (t - tw.t0) / tw.ms);
    const e = 1 - (1 - f) ** 3;
    this.controls.target.lerpVectors(tw.target0, tw.target, e);
    this.camera.position.lerpVectors(tw.pos0, tw.pos, e);
    if (f >= 1) this.tween = null;
    return true;
  }
}
