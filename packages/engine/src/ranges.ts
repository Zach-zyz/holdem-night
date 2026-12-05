// Opponent ranges and equity against them, for the coach. Computed in code so the coach never guesses numbers.

import { Card, newDeck, shuffle, type Rng } from './cards';
import { scoreHand } from './evaluator';
import {
  HAND_CLASSES, chartPos, comboCount, getChart, parseRange, preflopEquity, vsOpenDef,
  type ChartPos, type PreflopSpotInput,
} from './preflop';

const N = HAND_CLASSES.length;
const IDX = new Map(HAND_CLASSES.map((h, i) => [h, i]));

/** Every hand class ranked from strongest to weakest by all-in equity against a random hand. */
let ORDER: number[] | null = null;
function strengthOrder(): number[] {
  if (ORDER) return ORDER;
  const vsAll = HAND_CLASSES.map((h) => HAND_CLASSES.reduce((s, x) => s + preflopEquity(h, x) * comboCount(x), 0) / 1326);
  ORDER = HAND_CLASSES.map((_, i) => i).sort((a, b) => vsAll[b] - vsAll[a]);
  return ORDER;
}

/** The strongest `share` (0..1) of all starting hands, as a range. */
export function topRange(share: number): number[] {
  const r = new Array(N).fill(0);
  let combos = 0;
  for (const i of strengthOrder()) {
    if (combos >= share * 1326) break;
    r[i] = 1;
    combos += comboCount(HAND_CLASSES[i]);
  }
  return r;
}

/** Share of all 1326 starting hands in a range. */
export function rangeWidth(r: number[]): number {
  return r.reduce((s, f, i) => s + f * comboCount(HAND_CLASSES[i]), 0) / 1326;
}

/** A range from text: standard notation ("JJ+, AQs+, AK, 76s"), or "random". */
export function rangeFromText(text: string): number[] {
  const t = text.trim().toLowerCase();
  if (!t || t === 'random' || t === 'any' || t === 'any two') return new Array(N).fill(1);
  const r = new Array(N).fill(0);
  // "AK" means both AKs and AKo; "AK+" too, kicker upward.
  const tokens = text.split(',').flatMap((raw) => {
    const s = raw.trim();
    const m = s.match(/^([AKQJT2-9])([AKQJT2-9])(\+?)$/);
    if (m && m[1] !== m[2]) return [`${m[1]}${m[2]}s${m[3]}`, `${m[1]}${m[2]}o${m[3]}`];
    return [s];
  });
  for (const h of parseRange(tokens.join(','))) r[IDX.get(h)!] = 1;
  return r;
}

const RANKS = 'AKQJT98765432';

/** Standard notation for a set of hand classes: "77+, A2s+, KTs+, K5s-K3s, AJo+, 65s". Nothing is left out. */
export function notation(hands: Set<string>): string {
  const parts: string[] = [];
  // Pairs: runs, with "+" when a run reaches aces.
  const pairs = [...RANKS].map((c) => hands.has(c + c));
  for (let i = 0; i < 13; ) {
    if (!pairs[i]) { i++; continue; }
    let j = i;
    while (j + 1 < 13 && pairs[j + 1]) j++;
    const hi = RANKS[i] + RANKS[i], lo = RANKS[j] + RANKS[j];
    parts.push(i === 0 && j > 0 ? `${lo}+` : i === j ? hi : `${hi}-${lo}`);
    i = j + 1;
  }
  // Suited, then offsuit: for each high card, runs of kickers; "+" when a run starts just below the high card.
  for (const kind of ['s', 'o']) {
    for (let h = 0; h < 12; h++) {
      const has = (k: number) => hands.has(RANKS[h] + RANKS[k] + kind);
      for (let k = h + 1; k < 13; ) {
        if (!has(k)) { k++; continue; }
        let e = k;
        while (e + 1 < 13 && has(e + 1)) e++;
        const top = RANKS[h] + RANKS[k] + kind, bottom = RANKS[h] + RANKS[e] + kind;
        parts.push(k === h + 1 && e > k ? `${bottom}+` : k === e ? top : `${top}-${bottom}`);
        k = e + 1;
      }
    }
  }
  return parts.join(', ');
}

/** A range written out in full: the hands played at least half the time, then the ones played sometimes. */
export function rangeText(r: number[]): string {
  if (r.every((f) => f >= 0.5)) return 'any two cards';
  const main = new Set(HAND_CLASSES.filter((_, i) => r[i] >= 0.5));
  const some = new Set(HAND_CLASSES.filter((_, i) => r[i] >= 0.15 && r[i] < 0.5));
  const a = notation(main) || '(none)';
  return some.size ? `${a}; sometimes ${notation(some)}` : a;
}

// ───────── Equity against ranges ─────────

const SUITS = 'shdc';
function combosOf(h: string): [Card, Card][] {
  const out: [Card, Card][] = [];
  const [a, b] = [h[0], h[1]];
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 4; j++) {
      if (h.length === 2 ? j <= i : h[2] === 's' ? i !== j : i === j) continue;
      out.push([a + SUITS[i], b + SUITS[j]]);
    }
  return out;
}
const COMBOS = HAND_CLASSES.map(combosOf);

/**
 * Monte Carlo equity of `hole` against opponents holding hands from the given ranges (one range each),
 * with the rest of the board dealt at random. Ties count fractionally.
 */
export function equityVsRanges(hole: Card[], board: Card[], ranges: number[][], iterations = 2000, rng: Rng = Math.random): number {
  if (!ranges.length) return 1;
  const dead = new Set([...hole, ...board]);
  const pools = ranges.map((r) => {
    const combos: [Card, Card][] = [];
    const cum: number[] = [];
    let total = 0;
    r.forEach((f, i) => {
      if (f <= 0) return;
      for (const c of COMBOS[i]) {
        if (dead.has(c[0]) || dead.has(c[1])) continue;
        total += f;
        combos.push(c);
        cum.push(total);
      }
    });
    return { combos, cum, total };
  });
  if (pools.some((p) => p.total <= 0)) return NaN;
  const pick = (p: (typeof pools)[number]) => {
    const x = rng() * p.total;
    let lo = 0, hi = p.cum.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (p.cum[mid] < x) lo = mid + 1;
      else hi = mid;
    }
    return p.combos[lo];
  };
  const deck = newDeck().filter((c) => !dead.has(c));
  let total = 0;
  let done = 0;
  for (let it = 0; it < iterations; it++) {
    const used = new Set<Card>();
    const opp: [Card, Card][] = [];
    let ok = true;
    for (const p of pools) {
      let c: [Card, Card] | null = null;
      for (let tries = 0; tries < 20 && !c; tries++) {
        const t = pick(p);
        if (!used.has(t[0]) && !used.has(t[1])) c = t;
      }
      if (!c) { ok = false; break; }
      used.add(c[0]);
      used.add(c[1]);
      opp.push(c);
    }
    if (!ok) continue;
    const rest = shuffle(deck.filter((c) => !used.has(c)), rng);
    const full = [...board, ...rest.slice(0, 5 - board.length)];
    const mine = scoreHand([...hole, ...full]);
    let lost = false;
    let ties = 0;
    for (const o of opp) {
      const s = scoreHand([...o, ...full]);
      if (s > mine) { lost = true; break; }
      if (s === mine) ties++;
    }
    if (!lost) total += 1 / (ties + 1);
    done++;
  }
  return done ? total / done : NaN;
}

// ───────── An opponent's likely range from their preflop actions ─────────

export interface RangeEstimate {
  range: number[];
  /** How the range was built, e.g. "CO open, called a 3-bet". */
  label: string;
  width: number;
}

const cellsOf = (id: string, key: 'raise' | 'call') => getChart(id)?.cells.map((f) => f[key]) ?? null;
const times = (a: number[], b: number[] | null) => (b ? a.map((x, i) => x * b[i]) : a);

/**
 * The range an opponent's preflop actions suggest, built from the baseline charts, then widened or
 * narrowed toward their observed VPIP when there's enough history (15+ hands). Postflop actions
 * aren't modelled here; the coach reasons about them.
 */
export function estimateRange(spot: Omit<PreflopSpotInput, 'hero' | 'hole'>, seat: number, hud?: { hands: number; vpip: number } | null): RangeEstimate {
  const fb = spot.fromButton;
  const hu = fb.length === 2;
  const pos = (s: number): ChartPos => (hu ? (fb[0] === s ? 'SB' : 'BB') : chartPos(fb, s));
  let range = new Array(N).fill(1);
  const parts: string[] = [];
  let raises = 0;
  let opener = -1;
  let threeBettor = -1;
  let limped = false;
  let voluntary = false;
  for (const a of spot.actions) {
    if (a.seat === seat && a.kind !== 'fold' && a.kind !== 'check') {
      voluntary = true;
      const me = pos(seat);
      if (a.kind === 'raise' && raises === 0) {
        if (a.allIn && (spot.stacks[seat] ?? 0) / spot.bigBlind <= 20) {
          range = times(range, topRange(0.35));
          parts.push(`${me} all-in`);
        } else {
          range = times(range, cellsOf(hu ? 'open:HU' : `open:${me === 'BB' ? 'SB' : me}`, 'raise'));
          parts.push(limped ? `${me} raised over limpers` : `${me} open`);
        }
      } else if (a.kind === 'call' && raises === 0) {
        // A limper rarely has a premium hand (most players raise those), but sometimes slowplays one.
        const premium = topRange(0.04);
        range = times(range, cellsOf('open:BTN', 'raise')).map((f, i) => (premium[i] ? f * 0.25 : f));
        parts.push(`${me} limped (no chart; assumed a wide range with few premium hands)`);
      } else if (raises === 1) {
        const id = hu ? 'vsOpen:HU' : me === 'UTG' && pos(opener) === 'UTG' ? vsOpenDef('HJ', 'UTG') : `vsOpen:${me}:${pos(opener)}`;
        range = times(range, cellsOf(id, a.kind === 'raise' ? 'raise' : 'call'));
        parts.push(`${a.kind === 'raise' ? '3-bet' : 'called'} vs ${pos(opener)} open`);
      } else if (raises === 2 && seat === opener) {
        // Postflop order: SB, BB, … BTN last (heads-up: the big blind first).
        const rank = (x: number) => (hu ? (fb.indexOf(x) === 0 ? 1 : 0) : fb.indexOf(x) === 0 ? fb.length : fb.indexOf(x));
        const ip = rank(seat) > rank(threeBettor);
        const grp = hu || me === 'BTN' ? 'BTN' : me === 'UTG' || me === 'HJ' ? 'EP' : me;
        const id = grp === 'BTN' ? 'vs3bet:BTN:ip' : grp === 'SB' ? 'vs3bet:SB:oop' : `vs3bet:${grp}:${ip ? 'ip' : 'oop'}`;
        range = times(range, cellsOf(id, a.kind === 'raise' ? 'raise' : 'call'));
        parts.push(a.kind === 'raise' ? '4-bet' : 'called a 3-bet');
      } else if (raises === 3 && seat === threeBettor) {
        const early = !hu && ['UTG', 'HJ'].includes(pos(opener));
        range = times(range, cellsOf(early ? 'vs4bet:early' : 'vs4bet:late', a.kind === 'raise' ? 'raise' : 'call'));
        parts.push(a.kind === 'raise' ? 'went all-in over a 4-bet' : 'called a 4-bet');
      } else {
        range = times(range, topRange(a.kind === 'raise' ? 0.03 : 0.06));
        parts.push(a.kind === 'raise' ? 'raised again (very strong)' : 'called a big re-raise');
      }
    }
    if (a.kind === 'raise') {
      raises++;
      if (raises === 1) opener = a.seat;
      if (raises === 2) threeBettor = a.seat;
    } else if (a.kind === 'call' && raises === 0) limped = true;
  }
  if (!voluntary) {
    const checkedBB = pos(seat) === 'BB' && spot.actions.some((a) => a.seat === seat && a.kind === 'check');
    if (checkedBB) {
      // With a free option, the big blind would usually raise its best hands.
      const premium = topRange(0.06);
      range = range.map((f, i) => (premium[i] ? f * 0.3 : f));
      parts.push('BB checked its option (any hand, few premium ones)');
    } else parts.push('no voluntary action yet (any hand)');
  }

  // Lean toward what they've actually shown, when there's enough history.
  if (hud && hud.hands >= 15 && voluntary) {
    const vpip = hud.vpip / hud.hands;
    const w = rangeWidth(range);
    if (vpip > 0.35 && w > 0) {
      const wider = topRange(Math.min(0.9, w * Math.min(2.5, vpip / 0.25)));
      range = range.map((f, i) => Math.max(f, wider[i] * 0.7));
      parts.push(`widened: they play ${Math.round(vpip * 100)}% of hands`);
    } else if (vpip < 0.15 && w > 0) {
      const narrow = topRange(Math.max(0.03, w * (vpip / 0.25)));
      range = range.map((f, i) => f * (narrow[i] ? 1 : 0.3));
      parts.push(`narrowed: they play only ${Math.round(vpip * 100)}% of hands`);
    }
  }
  return { range, label: parts.join(', '), width: rangeWidth(range) };
}
