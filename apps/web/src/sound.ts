// Procedurally synthesized casino sounds (no audio files).
// Ceramic chips: each chip-on-chip strike is a very short bright transient plus a couple of
// fast-decaying inharmonic "clink" resonances; chips landing on felt add a soft low thud.

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let noise: AudioBuffer | null = null;
let muted = localStorage.getItem('poker.muted') === '1';

const rand = (lo: number, hi: number) => lo + Math.random() * (hi - lo);

function ac(): AudioContext | null {
  if (muted) return null;
  if (!ctx) {
    ctx = new AudioContext();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.ratio.value = 3;
    // Tame the very top end: real chips are crisp but never piercing.
    const tame = ctx.createBiquadFilter();
    tame.type = 'lowpass';
    tame.frequency.value = 5200;
    tame.Q.value = 0.5;
    master = ctx.createGain();
    master.gain.value = 0.95;
    master.connect(tame).connect(comp).connect(ctx.destination);
    noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    // A little room: a short, dark reverb tail like a card room.
    const ir = ctx.createBuffer(2, Math.floor(ctx.sampleRate * 0.35), ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = ir.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < data.length; i++) {
        lp = lp * 0.82 + (Math.random() * 2 - 1) * 0.18; // darken the tail
        data[i] = lp * Math.pow(1 - i / data.length, 3);
      }
    }
    const verb = ctx.createConvolver();
    verb.buffer = ir;
    const wet = ctx.createGain();
    wet.gain.value = 0.35;
    master.connect(verb).connect(wet).connect(comp);
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function out(c: AudioContext, pan: number): AudioNode {
  const p = c.createStereoPanner();
  p.pan.value = Math.max(-1, Math.min(1, pan));
  p.connect(master!);
  return p;
}

function noiseSrc(c: AudioContext, t: number, dur: number) {
  const s = c.createBufferSource();
  s.buffer = noise!;
  s.start(t, rand(0, 1.5), dur + 0.05);
  return s;
}

function env(c: AudioContext, t: number, peak: number, attack: number, decay: number) {
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  return g;
}

/**
 * One ceramic chip striking another: a solid, rounded "clack" — most of the energy sits around
 * 1.5–2.5 kHz with a firm mid-range body, and only a whisper of ring.
 */
function clack(c: AudioContext, t: number, gain = 1, pitch = 1, pan = 0) {
  const dest = out(c, pan);
  const f = rand(1550, 2400) * pitch;

  // Contact click, band-limited so it reads as "clack" rather than "tick".
  const tr = noiseSrc(c, t, 0.04);
  const bp = c.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = f;
  bp.Q.value = 2.2;
  const lp = c.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 4200;
  tr.connect(bp).connect(lp).connect(env(c, t, 1.1 * gain, 0.0012, rand(0.018, 0.03))).connect(dest);

  // Mid-range body of the chip.
  const body = noiseSrc(c, t, 0.05);
  const bb = c.createBiquadFilter();
  bb.type = 'bandpass';
  bb.frequency.value = rand(650, 950) * pitch;
  bb.Q.value = 1.8;
  body.connect(bb).connect(env(c, t, 0.7 * gain, 0.0015, rand(0.02, 0.032))).connect(dest);

  // A faint, short ring (ceramic is denser than clay, so there is a touch of tone).
  const o = c.createOscillator();
  o.type = 'sine';
  o.frequency.value = f * rand(0.98, 1.02);
  o.connect(env(c, t, 0.035 * gain, 0.001, rand(0.025, 0.04))).connect(dest);
  o.start(t);
  o.stop(t + 0.08);
}

/** A stack landing on felt. */
function thud(c: AudioContext, t: number, gain = 1) {
  const s = noiseSrc(c, t, 0.08);
  const lp = c.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 320;
  s.connect(lp).connect(env(c, t, 0.6 * gain, 0.003, 0.06)).connect(out(c, 0));
}

/** Chips sliding across felt (pushing a stack, raking a pot). */
function slide(c: AudioContext, t: number, dur: number, gain = 1) {
  const s = noiseSrc(c, t, dur);
  const bp = c.createBiquadFilter();
  bp.type = 'bandpass';
  bp.Q.value = 0.7;
  bp.frequency.setValueAtTime(450, t);
  bp.frequency.linearRampToValueAtTime(900, t + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(0.22 * gain, t + dur * 0.18);
  g.gain.setValueAtTime(0.22 * gain, t + dur * 0.6);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(bp).connect(g).connect(out(c, rand(-0.2, 0.2)));
}

/** A handful of chips dropped onto a stack: a quick settling clatter. */
function handful(c: AudioContext, t: number, n: number, gain: number) {
  const pan = rand(-0.35, 0.35);
  thud(c, t, gain * 0.6);
  let at = t + rand(0.002, 0.01);
  let g = gain;
  for (let i = 0; i < n; i++) {
    clack(c, at, g, rand(0.92, 1.08), pan + rand(-0.08, 0.08));
    at += rand(0.02, 0.05) * (1 + i * 0.1);
    g *= rand(0.78, 0.94);
  }
  return at;
}

export const sound = {
  get muted() { return muted; },
  toggle() {
    muted = !muted;
    localStorage.setItem('poker.muted', muted ? '1' : '0');
    return muted;
  },

  /** Betting: more chips → longer, fuller clatter (split into several handfuls for big bets). */
  bet(amount: number, bigBlind: number, delay = 0) {
    const c = ac(); if (!c) return;
    const ratio = Math.max(1, amount / Math.max(1, bigBlind));
    const n = Math.round(Math.min(18, 2 + Math.log2(ratio) * 2.2));
    const handfuls = n <= 6 ? 1 : n <= 11 ? 2 : 3;
    const vol = Math.min(1, 0.55 + Math.log2(ratio) * 0.07);
    let t = c.currentTime + 0.02 + delay;
    for (let h = 0; h < handfuls; h++) {
      t = handful(c, t, Math.ceil(n / handfuls), vol) + rand(0.06, 0.12);
    }
  },

  /** All-in: both hands push the whole stack forward. */
  allIn(delay = 0) {
    const c = ac(); if (!c) return;
    const t = c.currentTime + 0.02 + delay;
    thud(c, t, 1);
    slide(c, t + 0.03, 0.9, 1.2);
    // Rattle of many chips knocking together while moving, densest mid-push.
    for (let i = 0; i < 46; i++) {
      const x = Math.random();
      const at = t + 0.05 + (x * 0.5 + Math.random() * 0.5) * 0.75;
      clack(c, at, rand(0.18, 0.6), rand(0.85, 1.12), rand(-0.5, 0.5));
    }
    // Stacks topple and settle.
    handful(c, t + 0.82, 7, 0.75);
    handful(c, t + 0.9, 5, 0.5);
  },

  /** Picking a single chip off your stack onto the betting area. */
  place(gain = 1) {
    const c = ac(); if (!c) return;
    const t = c.currentTime + 0.005;
    clack(c, t, 0.55 * gain, rand(0.95, 1.05), rand(-0.1, 0.1));
    clack(c, t + rand(0.035, 0.06), 0.25 * gain, rand(0.95, 1.05), rand(-0.1, 0.1));
  },

  /** Bets swept into the middle at the end of a street. */
  collect(delay = 0) {
    const c = ac(); if (!c) return;
    const t = c.currentTime + 0.05 + delay;
    slide(c, t, 0.3, 0.45);
    for (let i = 0; i < 6; i++) clack(c, t + rand(0.05, 0.3), rand(0.2, 0.4), rand(0.9, 1.1), rand(-0.3, 0.3));
  },

  /** Winner rakes in the pot. */
  rake(amount: number, bigBlind: number, delay = 0) {
    const c = ac(); if (!c) return;
    const ratio = Math.max(1, amount / Math.max(1, bigBlind));
    const n = Math.round(Math.min(30, 6 + Math.log2(ratio) * 3));
    const t = c.currentTime + 0.02 + delay;
    slide(c, t, 0.65, Math.min(1.1, 0.5 + Math.log2(ratio) * 0.08));
    for (let i = 0; i < n; i++) clack(c, t + rand(0.05, 0.6), rand(0.2, 0.55), rand(0.88, 1.1), rand(-0.4, 0.4));
    handful(c, t + 0.62, 5, 0.6);
  },

  /** Knuckle double-tap on the table. */
  check() {
    const c = ac(); if (!c) return;
    const t = c.currentTime + 0.01;
    for (const dt of [0, 0.13]) {
      const s = noiseSrc(c, t + dt, 0.08);
      const lp = c.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 520;
      s.connect(lp).connect(env(c, t + dt, 0.9, 0.002, 0.06)).connect(out(c, 0));
      const o = c.createOscillator();
      o.frequency.value = 150;
      o.connect(env(c, t + dt, 0.25, 0.002, 0.07)).connect(out(c, 0));
      o.start(t + dt);
      o.stop(t + dt + 0.12);
    }
  },

  card() { swish(0.07, 0.12); },
  fold() { swish(0.08, 0.2); },

  turn() {
    const c = ac(); if (!c) return;
    const o = c.createOscillator();
    o.frequency.value = 880;
    const t = c.currentTime;
    o.connect(env(c, t, 0.05, 0.005, 0.15)).connect(out(c, 0));
    o.start(t);
    o.stop(t + 0.2);
  },
};

function swish(vol: number, dur: number) {
  const c = ac(); if (!c) return;
  const t = c.currentTime;
  const s = noiseSrc(c, t, dur);
  const f = c.createBiquadFilter();
  f.type = 'bandpass';
  f.frequency.setValueAtTime(5000, t);
  f.frequency.exponentialRampToValueAtTime(2200, t + dur);
  f.Q.value = 0.8;
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(vol, t + dur * 0.25);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(f).connect(g).connect(out(c, 0));
}
