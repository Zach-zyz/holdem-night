// One-time generator: all-in preflop equity of each of the 169 starting-hand classes against each other.
// Writes packages/engine/src/data/preflopEquity.ts. Run: npx tsx scripts/gen-preflop-equity.ts [samples]
//
// Cards are ints 0..51 (rank = c >> 2, 0 = deuce .. 12 = ace; suit = c & 3) with a fast 7-card evaluator.

import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const SAMPLES = Number(process.argv[2] ?? 3000);
const RANKS = 'AKQJT98765432';

/** The 169 classes in grid order: row i, column j; pairs on the diagonal, suited above it, offsuit below. */
const classes: { name: string; hi: number; lo: number; suited: boolean; pair: boolean }[] = [];
for (let i = 0; i < 13; i++)
  for (let j = 0; j < 13; j++) {
    const a = 12 - i, b = 12 - j;
    if (i === j) classes.push({ name: RANKS[i] + RANKS[j], hi: a, lo: a, suited: false, pair: true });
    else if (j > i) classes.push({ name: RANKS[i] + RANKS[j] + 's', hi: a, lo: b, suited: true, pair: false });
    else classes.push({ name: RANKS[j] + RANKS[i] + 'o', hi: b, lo: a, suited: false, pair: false });
  }

function combos(k: (typeof classes)[number]): [number, number][] {
  const out: [number, number][] = [];
  for (let s1 = 0; s1 < 4; s1++)
    for (let s2 = 0; s2 < 4; s2++) {
      if (k.pair ? s2 <= s1 : k.suited ? s1 !== s2 : s1 === s2) continue;
      out.push([k.hi * 4 + s1, k.lo * 4 + s2]);
    }
  return out;
}

function straightHigh(mask: number): number {
  // Ace also plays low.
  const bits = (mask << 1) | ((mask >> 12) & 1); // bit 0 = ace-low, bit r+1 = rank r
  for (let top = 13; top >= 4; top--) {
    const w = 0b11111 << (top - 4);
    if ((bits & w) === w) return top - 1; // rank of the top card (ace-low wheel → 3, the five)
  }
  return -1;
}

function topBits(mask: number, n: number): number {
  let v = 0;
  for (let r = 12; r >= 0 && n > 0; r--) if (mask & (1 << r)) { v = v * 16 + r; n--; }
  while (n-- > 0) v *= 16;
  return v;
}

const counts = new Int8Array(13);
const suitMask = new Int32Array(4);
/** Comparable hand score for 7 cards. */
function score7(cards: number[]): number {
  counts.fill(0);
  suitMask.fill(0);
  let mask = 0;
  for (const c of cards) {
    const r = c >> 2;
    counts[r]++;
    suitMask[c & 3] |= 1 << r;
    mask |= 1 << r;
  }
  for (let s = 0; s < 4; s++) {
    const sm = suitMask[s];
    let n = 0;
    for (let x = sm; x; x &= x - 1) n++;
    if (n >= 5) {
      const sf = straightHigh(sm);
      if (sf >= 0) return (8 << 20) | sf;
      return (5 << 20) | topBits(sm, 5);
    }
  }
  let quad = -1, trips = -1, trips2 = -1, pair1 = -1, pair2 = -1;
  for (let r = 12; r >= 0; r--) {
    const k = counts[r];
    if (k === 4) quad = r;
    else if (k === 3) { if (trips < 0) trips = r; else if (trips2 < 0) trips2 = r; }
    else if (k === 2) { if (pair1 < 0) pair1 = r; else if (pair2 < 0) pair2 = r; }
  }
  if (quad >= 0) return (7 << 20) | (quad << 4) | topBits(mask & ~(1 << quad), 1);
  if (trips >= 0 && (trips2 >= 0 || pair1 >= 0)) return (6 << 20) | (trips << 4) | Math.max(trips2, pair1);
  const st = straightHigh(mask);
  if (st >= 0) return (4 << 20) | st;
  if (trips >= 0) return (3 << 20) | (trips << 8) | topBits(mask & ~(1 << trips), 2);
  if (pair1 >= 0 && pair2 >= 0) return (2 << 20) | (pair1 << 8) | (pair2 << 4) | topBits(mask & ~(1 << pair1) & ~(1 << pair2), 1);
  if (pair1 >= 0) return (1 << 20) | (pair1 << 12) | topBits(mask & ~(1 << pair1), 3);
  return topBits(mask, 5);
}

// Small fast RNG (deterministic so the table is reproducible).
let seed = 0x9e3779b9;
const rnd = () => {
  seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
  return (seed >>> 0) / 4294967296;
};

const allCombos = classes.map(combos);
const n = classes.length;
const out = new Uint16Array((n * (n + 1)) / 2);
const deck = new Int32Array(52);
const seven = [0, 0, 0, 0, 0, 0, 0];
const seven2 = [0, 0, 0, 0, 0, 0, 0];
let idx = 0;
const t0 = Date.now();
for (let a = 0; a < n; a++) {
  for (let b = a; b < n; b++) {
    const ca = allCombos[a], cb = allCombos[b];
    // Every non-conflicting pair of combos, each weighted equally (that's how they're dealt).
    const pairs: [number, number, number, number][] = [];
    for (const x of ca) for (const y of cb) if (x[0] !== y[0] && x[0] !== y[1] && x[1] !== y[0] && x[1] !== y[1]) pairs.push([x[0], x[1], y[0], y[1]]);
    let win = 0;
    for (let it = 0; it < SAMPLES; it++) {
      const p = pairs[it % pairs.length];
      let m = 0;
      for (let c = 0; c < 52; c++) if (c !== p[0] && c !== p[1] && c !== p[2] && c !== p[3]) deck[m++] = c;
      for (let k = 0; k < 5; k++) {
        const j = k + Math.floor(rnd() * (m - k));
        const t = deck[k]; deck[k] = deck[j]; deck[j] = t;
        seven[k + 2] = seven2[k + 2] = deck[k];
      }
      seven[0] = p[0]; seven[1] = p[1];
      seven2[0] = p[2]; seven2[1] = p[3];
      const s1 = score7(seven), s2 = score7(seven2);
      win += s1 > s2 ? 1 : s1 === s2 ? 0.5 : 0;
    }
    out[idx++] = Math.round((win / SAMPLES) * 1000);
  }
  if (a % 13 === 12) console.log(`${a + 1}/169 rows, ${((Date.now() - t0) / 1000).toFixed(0)}s`);
}

// Two base-36 characters per value (0..1000 fits in 36² = 1296).
let enc = '';
for (const v of out) enc += v.toString(36).padStart(2, '0');
const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, '../packages/engine/src/data');
mkdirSync(dir, { recursive: true });
writeFileSync(
  join(dir, 'preflopEquity.ts'),
  `// Generated by scripts/gen-preflop-equity.ts (${SAMPLES} samples per matchup). Do not edit.\n` +
    `// All-in preflop equity (×1000) of hand class a vs b, a <= b in grid order, upper triangle row by row; two base-36 digits each.\n` +
    `export const PREFLOP_EQUITY = '${enc}';\n`,
);
console.log('done', out.length, 'values');
