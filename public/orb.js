// public/orb.js
//
// A persistent presence, not a decoration: a real, friendly doctor avatar,
// visible on every screen except the emergency alert (kept starkly plain on
// purpose) and the pre-language picker, that idles, listens, thinks and
// "talks" — a gentle breathing bob, an audio-reactive dotted halo while
// listening or speaking, a soft pulse while thinking, and a warm bounce when
// an answer is confirmed. The earlier versions of this file hand-drew a
// character from scratch on canvas (first a face, then a bird) — real user
// feedback was that both looked "weird" up close. This version instead
// draws one real, pre-made illustration (a masked doctor avatar, flat
// "Color Hand Drawn" style) and keeps all the *behavior* around it: the
// live-audio halo, the ground shadow, the nod-on-confirm bounce. The
// dimensionality in the halo/shadow is real shading (radial gradients), not
// a literal 3D engine — drawn once, on a plain 2D canvas, so it renders
// identically and cheaply everywhere.
//
// Mascot image credit: "Medical Doctor" icon, Color Hand Drawn style, by
// Icons8 (https://icons8.com/icon/.../medical-doctor) — free to use with
// attribution; see public/assets/README or the main README's credits.
// The listening halo is a dotted ring technique, inspired by Jakub
// Antalik's MIT-licensed `thinking-orbs`
// (https://github.com/Jakubantalik/thinking-orbs).

const TWO_PI = Math.PI * 2;

/** Simple yaw+tilt orthographic projection, used only by the listening halo. */
function project(x, y, z, yaw, tilt, cx, cy, scale) {
  const sy = Math.sin(yaw), cyw = Math.cos(yaw);
  const st = Math.sin(tilt), ct = Math.cos(tilt);
  const x1 = x * cyw + z * sy;
  const z1 = -x * sy + z * cyw;
  const y1 = y * ct - z1 * st;
  const z2 = y * st + z1 * ct;
  return [cx + x1 * scale, cy - y1 * scale, z2];
}

function lerpColor(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

const HALO_FAR = [196, 214, 221];
const HALO_NEAR = [58, 124, 138];
const MASCOT_SRC = new URL("assets/doctor-mascot.png", import.meta.url).href;

export class ListeningOrb {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.state = "idle"; // idle | listening | thinking | speaking
    this.micLevel = 0; // smoothed 0..1, driven by connectStream
    this.mouthLevel = 0; // smoothed 0..1, driven by setMouthLevel
    this.freqData = null;
    this.analyser = null;
    this.audioCtx = null;
    this.raf = null;
    this.t = 0;
    this.img = new Image();
    this.imgReady = false;
    this.img.onload = () => { this.imgReady = true; };
    this.img.src = MASCOT_SRC;
    this._resize();
    this._loop = this._loop.bind(this);
    this.raf = requestAnimationFrame(this._loop);
  }

  _resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const size = this.canvas.clientWidth || 120;
    this.canvas.width = size * dpr;
    this.canvas.height = size * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.size = size;
  }

  /** @param {'idle'|'listening'|'thinking'|'speaking'} state */
  setState(state) {
    this.state = state;
    if (state !== "listening") this._disconnectMic();
  }

  /** Connects a live mic stream so the listening halo reacts to her actual voice. */
  connectStream(stream) {
    this._disconnectMic();
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.audioCtx = new AudioCtx();
    const source = this.audioCtx.createMediaStreamSource(stream);
    this.analyser = this.audioCtx.createAnalyser();
    this.analyser.fftSize = 128;
    this.analyser.smoothingTimeConstant = 0.6;
    this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
    source.connect(this.analyser);
  }

  /** Connects an <audio> element so the halo + "speaking" pulse react to its
   * real playback levels (Bhashini/MMS TTS, pre-recorded prompts) rather
   * than a procedural fake. Safe to call once per element — reuses one
   * AudioContext. */
  connectAudioElement(audioEl) {
    this._disconnectMic();
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.audioCtx = new AudioCtx();
    const source = this.audioCtx.createMediaElementSource(audioEl);
    this.analyser = this.audioCtx.createAnalyser();
    this.analyser.fftSize = 128;
    this.analyser.smoothingTimeConstant = 0.5;
    this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
    source.connect(this.analyser);
    source.connect(this.audioCtx.destination); // still has to reach the speakers
  }

  _disconnectMic() {
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.analyser = null;
    this.freqData = null;
  }

  /** Drives the "speaking" pulse directly — used for the speechSynthesis
   * path, which exposes no audio stream to analyze (no viseme or amplitude
   * data is available cross-browser for it), so callers approximate with a
   * procedural pulse instead. 0..1. */
  setMouthLevel(level) {
    this.mouthLevel = Math.max(0, Math.min(1, level));
  }

  /** A quick, warm nod — played once when an answer is confirmed, so
   * confirming something feels acknowledged, not just silently accepted. */
  nod() {
    this.nodAt = performance.now();
  }

  destroy() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this._disconnectMic();
  }

  _loop(now) {
    this.raf = requestAnimationFrame(this._loop);
    this.t += 1 / 60;

    // live audio -> micLevel / mouthLevel, when something is connected
    if (this.analyser && this.freqData) {
      this.analyser.getByteFrequencyData(this.freqData);
      const avg = this.freqData.reduce((a, b) => a + b, 0) / this.freqData.length;
      const target = Math.min(1, avg / 85);
      this.micLevel += (target - this.micLevel) * 0.3;
      if (this.state === "speaking") this.mouthLevel += (target - this.mouthLevel) * 0.4;
    } else {
      this.micLevel += (0 - this.micLevel) * 0.2;
      if (this.state !== "speaking") this.mouthLevel += (0 - this.mouthLevel) * 0.2;
    }

    this._draw(now);
  }

  _draw(now) {
    const { ctx, size } = this;
    const cx = size / 2;
    const R = size * 0.37;

    // a slow, gentle idle bob + tiny squash-stretch — the one bit of pure
    // "fun loving" liveliness: this sits still for nobody, even at rest
    let bob = Math.sin(this.t * 1.3) * size * 0.012;
    let squash = 1 + Math.sin(this.t * 1.3) * 0.012;
    let tilt = 0;

    // the nod: a quick, warm, affirming bob — played once per confirmed
    // answer, so confirming something feels acknowledged, not just silently
    // accepted. A damped sine burst (nods twice, settles), not a loop.
    const nodElapsed = this.nodAt ? now - this.nodAt : Infinity;
    const nodWindow = 650;
    if (nodElapsed < nodWindow) {
      const nodT = nodElapsed / nodWindow;
      const burst = Math.sin(nodT * Math.PI * 2.4) * Math.exp(-nodT * 3.2);
      bob += burst * size * 0.05;
      squash += burst * 0.05;
      tilt += burst * 0.14;
    }

    const cy = size / 2 + bob;

    ctx.clearRect(0, 0, size, size);

    this._drawHalo(cx, cy, R, now);
    this._drawShadow(cx, size, R, squash);
    this._drawMascot(cx, cy, R, squash, tilt);
  }

  _drawShadow(cx, size, R, squash) {
    const { ctx } = this;
    const y = size * 0.86;
    const grad = ctx.createRadialGradient(cx, y, 0, cx, y, R * 0.9);
    grad.addColorStop(0, "rgba(75, 46, 99, 0.18)");
    grad.addColorStop(1, "rgba(75, 46, 99, 0)");
    ctx.save();
    ctx.translate(cx, y);
    ctx.scale(1, 0.32 / squash);
    ctx.translate(-cx, -y);
    ctx.beginPath();
    ctx.fillStyle = grad;
    ctx.arc(cx, y, R * 0.9, 0, TWO_PI);
    ctx.fill();
    ctx.restore();
  }

  /** The doctor avatar itself: a soft circular backing (so a square PNG
   * reads as a roundel, and gives a little color even before the image
   * loads), the image centered and clipped to a circle, a gentle
   * bob/squash/tilt (idle breathing + the nod bounce), and — while
   * speaking — a small scale pulse tied to real playback volume so it
   * reads as "talking" without needing to lip-sync a flat illustration. */
  _drawMascot(cx, cy, R, squash, tilt) {
    const { ctx, img, imgReady } = this;
    const pulse = this.state === "speaking" ? 1 + this.mouthLevel * 0.05 : 1;
    const r = R * 0.98 * pulse;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(tilt);
    ctx.scale(1, squash);

    const backing = ctx.createRadialGradient(0, -r * 0.2, 0, 0, 0, r * 1.05);
    backing.addColorStop(0, "rgba(255, 247, 235, 0.95)");
    backing.addColorStop(1, "rgba(240, 222, 196, 0.85)");
    ctx.beginPath();
    ctx.fillStyle = backing;
    ctx.arc(0, 0, r, 0, TWO_PI);
    ctx.fill();

    if (imgReady) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.94, 0, TWO_PI);
      ctx.clip();
      const d = r * 2.02;
      ctx.drawImage(img, -d / 2, -d / 2, d, d);
      ctx.restore();
    }

    ctx.lineWidth = Math.max(1.5, R * 0.025);
    ctx.strokeStyle = "rgba(75, 46, 99, 0.18)";
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.97, 0, TWO_PI);
    ctx.stroke();

    ctx.restore();
  }

  /** The listening/speaking halo: a dotted ring, audio-reactive when a mic
   * or audio element is connected. Also doubles as a slow, gentle "still
   * thinking" pulse so that state isn't silent and static. */
  _drawHalo(cx, cy, R, now) {
    const { ctx } = this;
    const listening = this.state === "listening";
    const thinking = this.state === "thinking";
    if (!listening && !thinking && this.micLevel < 0.02) return; // invisible at rest — never competes with the mascot

    const segs = 48;
    const bandBase = thinking ? 0.25 + Math.sin(this.t * 1.8) * 0.06 : 0.1 + this.micLevel * 0.9;
    const bandYOffset = R * 0.78;
    const dots = [];
    for (let k = 0; k < segs; k++) {
      const a = (k / segs) * TWO_PI;
      const bin = this.freqData ? this.freqData[Math.floor((k / segs) * (this.freqData.length * 0.6))] / 255 : 0;
      const wob = bin * 0.55;
      const rr = R * (0.74 + (bandBase + wob) * 0.18);
      const x = Math.cos(a) * rr;
      const y = bandYOffset + Math.sin(a) * rr * 0.22;
      const [px, py, z] = project(x, y, 0, this.t * 0.15, 0.3, cx, cy, 1);
      const depth = (z / R + 1) / 2;
      const color = lerpColor(HALO_FAR, HALO_NEAR, depth);
      dots.push({ x: px, y: py, z, r: (1 + 1.2 * depth) * (1 + bandBase * 0.5), color, a: 0.3 + 0.55 * depth });
    }
    dots.sort((p, q) => p.z - q.z);
    for (const d of dots) {
      ctx.beginPath();
      ctx.arc(d.x, d.y, Math.max(0.6, d.r), 0, TWO_PI);
      ctx.fillStyle = `rgba(${d.color[0] | 0},${d.color[1] | 0},${d.color[2] | 0},${d.a})`;
      ctx.fill();
    }
  }
}
