// Spoken table calls ("Check", "Raise", "Three-bet"…). The clips are recorded ahead of time with a
// neural voice (see scripts/make-voices.py), ten voices in all, and each seat gets its own.
import { sound } from './sound';

const KEY = 'poker.voice';
const VOICE_COUNT = 10;
// Seat order alternates women's (0–4) and men's (5–9) voices so neighbours sound different.
const SEAT_VOICES = [0, 5, 1, 6, 2, 7, 3, 8, 4, 9];

export type CallKey = 'check' | 'call' | 'fold' | 'allin' | 'bet' | 'raise' | '3bet' | '4bet' | '5bet';

let enabled = localStorage.getItem(KEY) !== 'off';
let ctx: AudioContext | null = null;
const buffers = new Map<string, Promise<AudioBuffer | null>>();

function audio(): AudioContext | null {
  if (!ctx) {
    try { ctx = new AudioContext(); } catch { return null; }
  }
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}
// Browsers only start audio after a user gesture: get the context going on the first tap.
window.addEventListener('pointerdown', () => audio(), { once: true });

function clip(voiceNo: number, key: CallKey): Promise<AudioBuffer | null> {
  return load(`/voices/v${voiceNo}/${key}.m4a`);
}

function load(url: string): Promise<AudioBuffer | null> {
  let p = buffers.get(url);
  if (!p) {
    const ac = audio();
    p = ac
      ? fetch(url)
          .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
          .then((b) => ac.decodeAudioData(b))
          .catch(() => null)
      : Promise.resolve(null);
    buffers.set(url, p);
  }
  return p;
}

/** Which recorded call goes with an action. */
export function callout(action: string): CallKey | null {
  switch (action) {
    case 'Check': return 'check';
    case 'Call': return 'call';
    case 'Fold': return 'fold';
    case 'All-in': return 'allin';
    case 'Bet': return 'bet';
    case 'Raise': return 'raise';
  }
  const m = /^(\d+)-Bet$/.exec(action);
  if (m) return Number(m[1]) <= 5 ? (`${m[1]}bet` as CallKey) : 'raise';
  return null;
}

let playing: AudioBufferSourceNode | null = null;

function play(buf: AudioBuffer) {
  const ac = audio();
  if (!ac) return;
  playing?.stop();
  const src = ac.createBufferSource();
  src.buffer = buf;
  const gain = ac.createGain();
  gain.gain.value = 0.9;
  src.connect(gain).connect(ac.destination);
  src.start();
  playing = src;
  src.onended = () => { if (playing === src) playing = null; };
}

/** A player's own recorded calls (see SeatVoice in the engine). */
export interface OwnVoice { userId: string; keys: Record<string, number> }

// When a player hasn't recorded a call, the nearest one they have stands in: a 5-bet uses their
// 4-bet, a 3-bet their raise, and so on. Failing that, the seat's built-in voice says it.
const STAND_INS: Partial<Record<CallKey, CallKey[]>> = {
  '5bet': ['4bet', '3bet', 'raise'], '4bet': ['3bet', 'raise'], '3bet': ['raise'], bet: ['raise'], raise: ['bet'],
};
const ownKey = (key: CallKey) => (key === '5bet' ? '4bet' : key);
export const ownVoiceUrl = (v: OwnVoice, key: string) => `/api/voices/${v.userId}/${key}?v=${v.keys[key]}`;

function pickOwn(v: OwnVoice | undefined, key: CallKey): string | null {
  if (!v) return null;
  for (const k of [ownKey(key), ...(STAND_INS[key] ?? [])]) if (v.keys[k]) return ownVoiceUrl(v, k);
  return null;
}

export const voice = {
  supported: typeof AudioContext !== 'undefined',
  get enabled() { return enabled; },
  setEnabled(on: boolean) {
    enabled = on;
    localStorage.setItem(KEY, on ? 'on' : 'off');
    if (!on) playing?.stop();
  },
  voiceFor(seat: number) {
    return SEAT_VOICES[seat % VOICE_COUNT];
  },
  /** Load a seat's calls ahead of time so the first one isn't late. */
  preload(seat: number, own?: OwnVoice) {
    if (!enabled) return;
    if (own) for (const k of Object.keys(own.keys)) void load(ownVoiceUrl(own, k));
    const v = this.voiceFor(seat);
    for (const k of ['check', 'call', 'fold', 'bet', 'raise'] as CallKey[]) void clip(v, k);
  },
  /** Say a call: in the player's own recording if they made one, else in this seat's voice. */
  async say(seat: number, key: CallKey, own?: OwnVoice) {
    if (!enabled || sound.muted) return;
    const url = pickOwn(own, key);
    const buf = (url && (await load(url))) || (await clip(this.voiceFor(seat), key));
    if (buf) play(buf);
  },
  /** Play a clip by URL (to listen back to a recording). Works even with table sounds off. */
  async preview(url: string) {
    buffers.delete(url);
    const buf = await load(url);
    if (buf) play(buf);
  },
  async previewBlob(blob: Blob) {
    const ac = audio();
    if (!ac) return;
    play(await ac.decodeAudioData(await blob.arrayBuffer()));
  },
};
