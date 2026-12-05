// Preflop charts for game assist.
//
// The 100bb charts are our own approximate baseline strategy, written from widely known range shapes
// (not solver output). Short stacks (20bb or less) use push/fold charts computed here from an
// all-in equity table, with a simple fictitious-play equilibrium.

import { Card, rankOf, suitOf } from './cards';
import { PREFLOP_EQUITY } from './data/preflopEquity';

// ───────── Hand classes ─────────

export const GRID_RANKS = 'AKQJT98765432';

/** The 169 hand classes in grid order (row by row): pairs on the diagonal, suited above it, offsuit below. */
export const HAND_CLASSES: string[] = [];
for (let i = 0; i < 13; i++)
  for (let j = 0; j < 13; j++)
    HAND_CLASSES.push(i === j ? GRID_RANKS[i] + GRID_RANKS[j] : j > i ? GRID_RANKS[i] + GRID_RANKS[j] + 's' : GRID_RANKS[j] + GRID_RANKS[i] + 'o');
const CLASS_INDEX = new Map(HAND_CLASSES.map((h, i) => [h, i]));

/** How many card combinations a class has: 6 for a pair, 4 suited, 12 offsuit. */
export const comboCount = (h: string) => (h.length === 2 ? 6 : h[2] === 's' ? 4 : 12);
const WEIGHTS = HAND_CLASSES.map(comboCount);

const RANK_CHAR = (r: number) => GRID_RANKS[14 - r];

/** "AKs", "QJo" or "77" for two hole cards. */
export function handClass(hole: Card[]): string {
  const [a, b] = [rankOf(hole[0]), rankOf(hole[1])].sort((x, y) => y - x);
  if (a === b) return RANK_CHAR(a) + RANK_CHAR(b);
  return RANK_CHAR(a) + RANK_CHAR(b) + (suitOf(hole[0]) === suitOf(hole[1]) ? 's' : 'o');
}

// ───────── Range notation ─────────

const ri = (c: string) => GRID_RANKS.indexOf(c); // 0 = ace

/** Parse "QQ+, TT-55, A9s+, A5s-A2s, KQo" into hand classes. */
export function parseRange(text: string): string[] {
  const out = new Set<string>();
  for (const raw of text.split(',')) {
    const t = raw.trim();
    if (!t) continue;
    let m: RegExpMatchArray | null;
    if ((m = t.match(/^([AKQJT2-9])\1\+$/))) {
      for (let i = ri(m[1]); i >= 0; i--) out.add(GRID_RANKS[i] + GRID_RANKS[i]);
    } else if ((m = t.match(/^([AKQJT2-9])\1-([AKQJT2-9])\2$/))) {
      const [a, b] = [ri(m[1]), ri(m[2])].sort((x, y) => x - y);
      for (let i = a; i <= b; i++) out.add(GRID_RANKS[i] + GRID_RANKS[i]);
    } else if ((m = t.match(/^([AKQJT2-9])\1$/))) {
      out.add(t);
    } else if ((m = t.match(/^([AKQJT2-9])([AKQJT2-9])([so])\+$/))) {
      const hi = ri(m[1]);
      for (let k = ri(m[2]); k > hi; k--) out.add(m[1] + GRID_RANKS[k] + m[3]);
    } else if ((m = t.match(/^([AKQJT2-9])([AKQJT2-9])([so])-\1([AKQJT2-9])\3$/))) {
      const [a, b] = [ri(m[2]), ri(m[4])].sort((x, y) => x - y);
      for (let k = a; k <= b; k++) out.add(m[1] + GRID_RANKS[k] + m[3]);
    } else if ((m = t.match(/^([AKQJT2-9])([AKQJT2-9])([so])$/))) {
      out.add(t);
    } else {
      throw new Error(`Bad range token: ${t}`);
    }
  }
  for (const h of out) if (!CLASS_INDEX.has(h)) throw new Error(`Bad hand in range: ${h}`);
  return [...out];
}

// ───────── Charts ─────────

export type ChartPos = 'UTG' | 'HJ' | 'CO' | 'BTN' | 'SB' | 'BB';
export type Scenario = 'open' | 'vsOpen' | 'vs3bet' | 'vs4bet' | 'push' | 'vsPush';

/** How often to raise, call and fold a hand (they add up to 1). */
export interface Freq {
  raise: number;
  call: number;
  fold: number;
}

export interface Chart {
  id: string;
  scenario: Scenario;
  title: string;
  /** What the chart is and where it comes from. */
  source: string;
  /** Names of the actions in this spot, e.g. raise: "3-bet". No call means raise-or-fold. */
  labels: { raise: string; call?: string };
  /** Frequencies for every hand class, in HAND_CLASSES order. */
  cells: Freq[];
}

type Line = [action: 'raise' | 'call', freq: number, range: string];
interface ChartDef {
  scenario: Scenario;
  title: string;
  labels: { raise: string; call?: string };
  lines: Line[];
}

const BASELINE = '6-max 100bb baseline strategy (approximate)';

/** Lines apply in order; each gives a hand up to `freq` of whatever is still left. The rest folds. */
const DEFS: Record<string, ChartDef> = {
  // ── Opening (first in) ──
  'open:UTG': {
    scenario: 'open', title: 'UTG open', labels: { raise: 'Raise' },
    lines: [
      ['raise', 1, '55+, A9s+, A5s-A4s, KTs+, QTs+, JTs, T9s, AJo+, KQo'],
      ['raise', 0.5, '44-22, A8s-A6s, A3s-A2s, K9s, 98s, 87s, ATo, KJo'],
    ],
  },
  'open:HJ': {
    scenario: 'open', title: 'HJ open', labels: { raise: 'Raise' },
    lines: [
      ['raise', 1, '33+, A8s+, A5s-A3s, K9s+, Q9s+, J9s+, T9s, 98s, AJo+, KJo+, QJo'],
      ['raise', 0.5, '22, A7s-A6s, A2s, K8s, T8s, 87s, 76s, ATo, KTo'],
    ],
  },
  'open:CO': {
    scenario: 'open', title: 'CO open', labels: { raise: 'Raise' },
    lines: [
      ['raise', 1, '22+, A2s+, K7s+, Q9s+, J9s+, T8s+, 97s+, 87s, 76s, ATo+, KTo+, QTo+, JTo'],
      ['raise', 0.5, 'K6s-K5s, Q8s, J8s, 86s, 65s, 54s, A9o, K9o, T9o'],
    ],
  },
  'open:BTN': {
    scenario: 'open', title: 'BTN open', labels: { raise: 'Raise' },
    lines: [
      ['raise', 1, '22+, A2s+, K2s+, Q5s+, J7s+, T7s+, 96s+, 86s+, 75s+, 64s+, 54s, A5o+, K9o+, Q9o+, J9o+, T9o'],
      ['raise', 0.5, 'Q4s-Q2s, J6s-J5s, T6s, 95s, 85s, 74s, 63s, 53s, 43s, A4o-A2o, K8o-K7o, Q8o, J8o, T8o, 98o, 87o'],
    ],
  },
  'open:SB': {
    scenario: 'open', title: 'SB open (raise or fold)', labels: { raise: 'Raise' },
    lines: [
      ['raise', 1, '22+, A2s+, K5s+, Q7s+, J7s+, T7s+, 97s+, 86s+, 75s+, 65s, 54s, A7o+, K9o+, QTo+, JTo'],
      ['raise', 0.5, 'K4s-K2s, Q6s-Q5s, J6s, 96s, 85s, 64s, 53s, A6o-A2o, K8o, Q9o, J9o, T9o'],
    ],
  },
  'open:HU': {
    scenario: 'open', title: 'Heads-up button open', labels: { raise: 'Raise' },
    lines: [
      ['raise', 1, '22+, A2s+, K2s+, Q2s+, J2s+, T2s+, 92s+, 82s+, 73s+, 62s+, 52s+, 42s+, 32s, A2o+, K2o+, Q2o+, J4o+, T5o+, 96o+, 86o+, 75o+, 65o, 54o'],
      ['raise', 0.5, 'J3o-J2o, T4o-T2o, 95o, 85o, 74o, 64o, 53o, 43o'],
    ],
  },

  // ── Facing an open ──
  'vsOpen:IP:EP': {
    scenario: 'vsOpen', title: 'In position vs an early open', labels: { raise: '3-bet', call: 'Call' },
    lines: [
      ['raise', 1, 'QQ+, AKs, AKo'],
      ['raise', 0.5, 'JJ, AQs, A5s-A4s'],
      ['raise', 0.3, 'KQs'],
      ['call', 1, 'JJ-55, AQs-ATs, KQs-KJs, QJs, JTs, T9s, AQo'],
      ['call', 0.5, '44-22, 98s, 87s, KTs, QTs, AJo'],
    ],
  },
  'vsOpen:IP:CO': {
    scenario: 'vsOpen', title: 'Button vs a CO open', labels: { raise: '3-bet', call: 'Call' },
    lines: [
      ['raise', 1, 'JJ+, AQs+, AKo'],
      ['raise', 0.5, 'TT, AJs, KQs, AQo, A5s-A3s, 76s, 65s'],
      ['call', 1, 'TT-22, AJs-A6s, KQs-KTs, QJs-QTs, JTs, T9s, 98s, 87s, AQo-AJo, KQo'],
      ['call', 0.5, 'K9s, Q9s, J9s, T8s, 97s, 86s, 54s, 76s, 65s, ATo, KJo'],
    ],
  },
  'vsOpen:SB:EP': {
    scenario: 'vsOpen', title: 'Small blind vs an early open', labels: { raise: '3-bet', call: 'Call' },
    lines: [
      ['raise', 1, 'QQ+, AKs, AKo'],
      ['raise', 0.5, 'JJ-TT, AQs-AJs, KQs, A5s-A4s'],
      ['call', 0.5, 'JJ-77, AQs-AJs, KQs'],
    ],
  },
  'vsOpen:SB:CO': {
    scenario: 'vsOpen', title: 'Small blind vs a CO open', labels: { raise: '3-bet', call: 'Call' },
    lines: [
      ['raise', 1, 'TT+, AJs+, KQs, AQo+'],
      ['raise', 0.5, '99-77, ATs, KJs, QJs, A5s-A2s, AJo, KQo, 76s, 65s'],
      ['call', 0.3, '99-22, ATs, KJs, QJs, JTs, T9s'],
    ],
  },
  'vsOpen:SB:BTN': {
    scenario: 'vsOpen', title: 'Small blind vs a button open', labels: { raise: '3-bet', call: 'Call' },
    lines: [
      ['raise', 1, '88+, ATs+, KTs+, QTs+, JTs, AJo+, KQo'],
      ['raise', 0.5, '77-55, A9s-A2s, K9s, Q9s, J9s, T9s, 98s, 87s, 76s, 65s, ATo, KJo, QJo'],
      ['call', 0.3, '77-22, A9s-A6s, K9s, T9s, 98s'],
    ],
  },
  'vsOpen:BB:EP': {
    scenario: 'vsOpen', title: 'Big blind vs an early open', labels: { raise: '3-bet', call: 'Call' },
    lines: [
      ['raise', 1, 'QQ+, AKs'],
      ['raise', 0.5, 'JJ, AKo, AQs, A5s-A4s'],
      ['call', 1, 'JJ-22, AQs-A2s, KTs+, QTs+, JTs, T9s, 98s, 87s, 76s, 65s, 54s, AKo-ATo, KQo, KJo'],
      ['call', 0.5, 'K9s, Q9s, J9s, T8s, 97s, 86s, QJo'],
    ],
  },
  'vsOpen:BB:CO': {
    scenario: 'vsOpen', title: 'Big blind vs a CO open', labels: { raise: '3-bet', call: 'Call' },
    lines: [
      ['raise', 1, 'JJ+, AQs+, AKo'],
      ['raise', 0.5, 'TT, AJs, KQs, A5s-A3s, AQo, 76s, 65s'],
      ['call', 1, 'TT-22, AJs-A2s, K6s+, Q8s+, J8s+, T8s+, 97s+, 86s+, 75s+, 64s+, 54s, AQo-A8o, KTo+, QTo+, JTo'],
      ['call', 0.5, 'K5s-K2s, Q7s-Q6s, J7s, T7s, 96s, 85s, 53s, A7o-A5o, K9o, Q9o, J9o, T9o'],
    ],
  },
  'vsOpen:BB:BTN': {
    scenario: 'vsOpen', title: 'Big blind vs a button open', labels: { raise: '3-bet', call: 'Call' },
    lines: [
      ['raise', 1, 'TT+, AJs+, KQs, AQo+'],
      ['raise', 0.5, '99-88, ATs, KJs, QJs, A5s-A2s, AJo, KQo, 76s, 65s, 54s'],
      ['call', 1, '99-22, A9s-A2s, ATs, K2s+, Q4s+, J6s+, T6s+, 96s+, 85s+, 74s+, 63s+, 53s+, 43s, AJo-A2o, K7o+, Q8o+, J8o+, T8o+, 97o+, 87o, 76o'],
      ['call', 0.5, 'Q3s-Q2s, J5s-J4s, T5s, 95s, 84s, 73s, 52s, 42s, K6o-K5o, Q7o, J7o, T7o, 96o, 86o, 65o'],
    ],
  },
  'vsOpen:BB:SB': {
    scenario: 'vsOpen', title: 'Big blind vs a small blind open', labels: { raise: '3-bet', call: 'Call' },
    lines: [
      ['raise', 1, '99+, ATs+, KTs+, QJs, AJo+, KQo'],
      ['raise', 0.5, '88-66, A9s-A2s, K9s, QTs, JTs, T9s, 98s, 87s, 76s, 65s, 54s, ATo, KJo, QJo'],
      ['call', 1, '22+, A2s+, K2s+, Q2s+, J4s+, T6s+, 95s+, 85s+, 74s+, 63s+, 52s+, 42s+, 32s, A2o+, K5o+, Q7o+, J7o+, T7o+, 97o+, 86o+, 76o, 65o'],
      ['call', 0.5, 'J3s-J2s, T5s-T2s, 94s, 84s, 73s, K4o-K2o, Q6o-Q5o, J6o, T6o, 96o, 85o, 75o, 54o'],
    ],
  },
  'vsOpen:HU': {
    scenario: 'vsOpen', title: 'Heads-up big blind vs a button open', labels: { raise: '3-bet', call: 'Call' },
    lines: [
      ['raise', 1, '77+, A8s+, KTs+, QJs, ATo+, KQo'],
      ['raise', 0.5, '66-44, A7s-A2s, K9s-K6s, QTs, JTs, T9s, 98s, 87s, 76s, 65s, A9o-A7o, KJo, QJo'],
      ['call', 1, '22+, A2s+, K2s+, Q2s+, J2s+, T2s+, 92s+, 82s+, 72s+, 62s+, 52s+, 42s+, 32s, A2o+, K2o+, Q2o+, J2o+, T3o+, 95o+, 85o+, 74o+, 64o+, 53o+, 43o'],
      ['call', 0.5, 'T2o, 94o-92o, 84o-82o, 73o, 63o, 52o, 42o, 32o'],
    ],
  },

  // ── The opener facing a 3-bet ──
  'vs3bet:EP:oop': {
    scenario: 'vs3bet', title: 'Early open, 3-bet from behind (out of position)', labels: { raise: '4-bet', call: 'Call' },
    lines: [
      ['raise', 1, 'KK+, AKs'],
      ['raise', 0.5, 'QQ, AKo, A5s'],
      ['call', 1, 'QQ-TT, AKo, AQs-AJs, KQs'],
      ['call', 0.5, '99-77, ATs, KJs, QJs, JTs, AQo'],
    ],
  },
  'vs3bet:EP:ip': {
    scenario: 'vs3bet', title: 'Early open, 3-bet from the blinds (in position)', labels: { raise: '4-bet', call: 'Call' },
    lines: [
      ['raise', 1, 'KK+, AKs'],
      ['raise', 0.5, 'QQ, AKo, A5s-A4s'],
      ['call', 1, 'QQ-77, AKo, AQs-ATs, KQs-KJs, QJs, JTs, T9s, AQo'],
      ['call', 0.5, '66-55, 98s, KTs'],
    ],
  },
  'vs3bet:CO:oop': {
    scenario: 'vs3bet', title: 'CO open, 3-bet from the button (out of position)', labels: { raise: '4-bet', call: 'Call' },
    lines: [
      ['raise', 1, 'QQ+, AKs, AKo'],
      ['raise', 0.5, 'JJ, AQs, A5s-A4s'],
      ['call', 1, 'JJ-77, AQs-ATs, KQs-KTs, QJs-QTs, JTs, T9s, 98s, AQo'],
      ['call', 0.5, '66-44, A9s, 87s, 76s, AJo, KQo'],
    ],
  },
  'vs3bet:CO:ip': {
    scenario: 'vs3bet', title: 'CO open, 3-bet from the blinds (in position)', labels: { raise: '4-bet', call: 'Call' },
    lines: [
      ['raise', 1, 'QQ+, AKs, AKo'],
      ['raise', 0.5, 'JJ, AQs, A5s-A3s'],
      ['call', 1, 'JJ-55, AQs-A8s, KTs+, QTs+, JTs, T9s, 98s, 87s, 76s, AQo-AJo, KQo'],
      ['call', 0.5, '44-22, A7s-A6s, K9s, Q9s, J9s, T8s, 65s, ATo, KJo'],
    ],
  },
  'vs3bet:BTN:ip': {
    scenario: 'vs3bet', title: 'Button open, 3-bet from the blinds', labels: { raise: '4-bet', call: 'Call' },
    lines: [
      ['raise', 1, 'QQ+, AKs, AKo'],
      ['raise', 0.5, 'JJ-TT, AQs-AJs, A5s-A2s, K9s'],
      ['call', 1, 'JJ-22, AQs-A6s, K8s+, Q9s+, J9s+, T8s+, 97s+, 87s, 76s, 65s, 54s, AQo-ATo, KQo-KJo, QJo'],
      ['call', 0.5, 'K7s-K5s, Q8s, J8s, 86s, 75s, 64s, A9o, KTo, QTo, JTo'],
    ],
  },
  'vs3bet:SB:oop': {
    scenario: 'vs3bet', title: 'Small blind open, 3-bet from the big blind', labels: { raise: '4-bet', call: 'Call' },
    lines: [
      ['raise', 1, 'QQ+, AKs, AKo'],
      ['raise', 0.5, 'JJ-TT, AQs-AJs, A5s-A3s'],
      ['call', 1, 'JJ-22, AQs-A2s, K9s+, Q9s+, J9s+, T9s, 98s, 87s, 76s, 65s, AQo-ATo, KQo-KJo'],
      ['call', 0.5, 'K8s-K6s, Q8s, J8s, T8s, 97s, 54s, A9o, KTo, QJo'],
    ],
  },

  // ── The 3-bettor facing a 4-bet ──
  'vs4bet:early': {
    scenario: 'vs4bet', title: 'Facing a 4-bet (early opener)', labels: { raise: 'All-in', call: 'Call' },
    lines: [
      ['raise', 1, 'KK+, AKs'],
      ['raise', 0.5, 'QQ, AKo'],
      ['call', 1, 'QQ-JJ, AKo, AQs'],
      ['call', 0.5, 'TT'],
    ],
  },
  'vs4bet:late': {
    scenario: 'vs4bet', title: 'Facing a 4-bet (late opener)', labels: { raise: 'All-in', call: 'Call' },
    lines: [
      ['raise', 1, 'QQ+, AKs, AKo'],
      ['raise', 0.5, 'JJ'],
      ['raise', 0.3, 'A5s-A4s'],
      ['call', 1, 'JJ-TT, AQs-AJs, KQs, AQo'],
      ['call', 0.5, '99, KJs'],
    ],
  },
};

/** Charts that share one strategy: (hero, opener) → definition. */
const VS_OPEN_KEYS: [string, string][] = [];
for (const hero of ['HJ', 'CO', 'BTN', 'SB', 'BB'] as ChartPos[]) {
  const order: ChartPos[] = ['UTG', 'HJ', 'CO', 'BTN', 'SB'];
  for (const op of order.slice(0, order.indexOf(hero as ChartPos) < 0 ? order.length : order.indexOf(hero as ChartPos))) VS_OPEN_KEYS.push([hero, op]);
}
export function vsOpenDef(hero: ChartPos, opener: ChartPos): string {
  const grp = opener === 'UTG' || opener === 'HJ' ? 'EP' : opener;
  if (hero === 'BB') return `vsOpen:BB:${grp}`;
  if (hero === 'SB') return `vsOpen:SB:${grp}`;
  return grp === 'EP' ? 'vsOpen:IP:EP' : 'vsOpen:IP:CO';
}

function buildCells(lines: Line[]): Freq[] {
  const cells: Freq[] = HAND_CLASSES.map(() => ({ raise: 0, call: 0, fold: 1 }));
  for (const [action, freq, range] of lines)
    for (const h of parseRange(range)) {
      const c = cells[CLASS_INDEX.get(h)!];
      const give = Math.min(freq, c.fold);
      c[action] += give;
      c.fold = Math.max(0, c.fold - give);
    }
  return cells;
}

const cache = new Map<string, Chart>();

/** Look up a chart by id. Ids: "open:CO", "vsOpen:BB:BTN", "vs3bet:CO:ip", "vs4bet:late", "push:3:12", "vsPush:3:2:12". */
export function getChart(id: string): Chart | null {
  const hit = cache.get(id);
  if (hit) return hit;
  let chart: Chart | null = null;
  const parts = id.split(':');
  if (parts[0] === 'vsOpen' && parts.length === 3 && parts[1] !== 'IP' && ['UTG', 'HJ', 'CO', 'BTN', 'SB'].includes(parts[2])) {
    // "vsOpen:CO:UTG" → the shared definition, titled for these two seats.
    const def = DEFS[vsOpenDef(parts[1] as ChartPos, parts[2] as ChartPos)];
    if (def) chart = { id, scenario: 'vsOpen', title: `${parts[1]} vs ${parts[2]} open`, source: BASELINE, labels: def.labels, cells: buildCells(def.lines) };
  } else if (parts[0] === 'push' || parts[0] === 'vsPush') {
    chart = pushChart(id);
  } else if (DEFS[id]) {
    const def = DEFS[id];
    chart = { id, scenario: def.scenario, title: def.title, source: id.endsWith('HU') ? 'Heads-up 100bb baseline strategy (approximate)' : BASELINE, labels: def.labels, cells: buildCells(def.lines) };
  }
  if (chart) cache.set(id, chart);
  return chart;
}

/** The charts to browse, grouped by scenario. */
export function chartIndex(): { scenario: Scenario; label: string; ids: string[] }[] {
  return [
    { scenario: 'open', label: 'Open', ids: ['open:UTG', 'open:HJ', 'open:CO', 'open:BTN', 'open:SB', 'open:HU'] },
    { scenario: 'vsOpen', label: 'Facing an open', ids: [...VS_OPEN_KEYS.map(([h, o]) => `vsOpen:${h}:${o}`), 'vsOpen:HU'] },
    { scenario: 'vs3bet', label: 'Facing a 3-bet', ids: ['vs3bet:EP:oop', 'vs3bet:EP:ip', 'vs3bet:CO:oop', 'vs3bet:CO:ip', 'vs3bet:BTN:ip', 'vs3bet:SB:oop'] },
    { scenario: 'vs4bet', label: 'Facing a 4-bet', ids: ['vs4bet:early', 'vs4bet:late'] },
  ];
}

/** Share of all 1326 starting hands that the chart plays (raises or calls), weighted by frequency. */
export function chartWidth(chart: Chart): { raise: number; call: number } {
  let r = 0, c = 0;
  chart.cells.forEach((f, i) => { r += f.raise * WEIGHTS[i]; c += f.call * WEIGHTS[i]; });
  return { raise: r / 1326, call: c / 1326 };
}

// ───────── All-in equity and push/fold ─────────

const N = 169;
const triIndex = (a: number, b: number) => a * N - (a * (a - 1)) / 2 + (b - a);
let EQ: Float32Array | null = null;
function eqTable(): Float32Array {
  if (EQ) return EQ;
  EQ = new Float32Array(N * N);
  for (let a = 0; a < N; a++)
    for (let b = a; b < N; b++) {
      const v = parseInt(PREFLOP_EQUITY.substr(triIndex(a, b) * 2, 2), 36) / 1000;
      EQ[a * N + b] = v;
      EQ[b * N + a] = 1 - v;
    }
  return EQ;
}

/** All-in preflop equity of one hand class against another (card removal between the two included). */
export function preflopEquity(a: string, b: string): number {
  return eqTable()[CLASS_INDEX.get(a)! * N + CLASS_INDEX.get(b)!];
}

/** Equity of a hand class against a weighted range (frequency per class, in HAND_CLASSES order). */
export function equityVsRange(hand: string, range: number[]): number {
  const t = eqTable();
  const h = CLASS_INDEX.get(hand)!;
  let num = 0, den = 0;
  for (let x = 0; x < N; x++) {
    const w = range[x] * WEIGHTS[x];
    if (!w) continue;
    num += w * t[h * N + x];
    den += w;
  }
  return den ? num / den : 0.5;
}

/** A seat's name by how many players act after it preflop (1 = SB … 5 = UTG). */
export function pushPosName(behind: number, players: number): string {
  if (players === 2) return behind === 1 ? 'SB' : 'BB';
  return behind === 0 ? 'BB' : behind === 1 ? 'SB' : behind === 2 ? 'BTN' : behind === 3 ? 'CO' : behind === 4 ? 'HJ' : behind === 5 ? 'UTG' : `UTG (${behind} behind)`;
}

interface PushSolution {
  push: number[];
  /** callers[j]: call frequency of the j-th player after the shover. */
  callers: number[][];
}
const pushCache = new Map<string, PushSolution>();

/**
 * Push/fold equilibrium for a shover with `behind` players still to act and `stack` big blinds effective
 * (blinds 0.5/1, no antes). Each caller calls as if they were the only one left; card removal across
 * players is ignored. Fictitious play: everyone best-responds to the others' average strategy.
 */
export function solvePushFold(behind: number, stack: number): PushSolution {
  const key = `${behind}:${stack}`;
  const hit = pushCache.get(key);
  if (hit) return hit;
  const t = eqTable();
  const heroPost = behind === 1 ? 0.5 : 0;
  const posts = behind === 1 ? [1] : [...Array(behind - 2).fill(0), 0.5, 1];
  const S = stack;
  let push = new Array(N).fill(0.5);
  const callers = posts.map(() => new Array(N).fill(0.2));
  const vsRange = (h: number, r: number[]) => {
    let num = 0, den = 0;
    for (let x = 0; x < N; x++) {
      const w = r[x] * WEIGHTS[x];
      if (w) { num += w * t[h * N + x]; den += w; }
    }
    return den ? num / den : 0.5;
  };
  const ITER = 300;
  for (let it = 1; it <= ITER; it++) {
    const rate = 1 / (it + 1);
    // Callers best-respond to the shover's range.
    posts.forEach((post, j) => {
      const dead = 1.5 - heroPost - post;
      for (let h = 0; h < N; h++) {
        const ev = vsRange(h, push) * (2 * S + dead) - (S - post);
        callers[j][h] += ((ev > 0 ? 1 : 0) - callers[j][h]) * rate;
      }
    });
    // The shover best-responds to the callers.
    const callShare = callers.map((c) => c.reduce((s, f, x) => s + f * WEIGHTS[x], 0) / 1326);
    const next = new Array(N);
    for (let h = 0; h < N; h++) {
      let reach = 1;
      let ev = 0;
      posts.forEach((post, j) => {
        const dead = 1.5 - heroPost - post;
        const p = reach * callShare[j];
        if (p > 0) ev += p * (vsRange(h, callers[j]) * (2 * S + dead) - (S - heroPost));
        reach *= 1 - callShare[j];
      });
      ev += reach * 1.5; // everyone folds: you win the blinds, your own included (folding would lose yours)
      next[h] = ev > 0 ? 1 : 0;
    }
    push = push.map((f, h) => f + (next[h] - f) * rate);
  }
  const round = (f: number) => (f > 0.92 ? 1 : f < 0.08 ? 0 : Math.round(f * 4) / 4);
  const sol = { push: push.map(round), callers: callers.map((c) => c.map(round)) };
  pushCache.set(key, sol);
  return sol;
}

function pushChart(id: string): Chart | null {
  const p = id.split(':').map(Number);
  const source = 'Computed push/fold (no antes, approximate)';
  if (id.startsWith('push:')) {
    const [, behind, stack] = p;
    if (!(behind >= 1 && behind <= 8 && stack >= 1 && stack <= 25)) return null;
    const sol = solvePushFold(behind, stack);
    return {
      id, scenario: 'push', title: `${pushPosName(behind, behind + 1)} all-in or fold, ${stack}bb`, source,
      labels: { raise: 'All-in' }, cells: sol.push.map((f) => ({ raise: f, call: 0, fold: 1 - f })),
    };
  }
  const [, behind, j, stack] = p;
  if (!(behind >= 1 && behind <= 8 && j >= 0 && j < behind && stack >= 1 && stack <= 25)) return null;
  const sol = solvePushFold(behind, stack);
  const me = pushPosName(behind - 1 - j, behind + 1);
  return {
    id, scenario: 'vsPush', title: `${me} vs ${pushPosName(behind, behind + 1)} all-in, ${stack}bb`, source,
    labels: { raise: 'Raise', call: 'Call' }, cells: sol.callers[j].map((f) => ({ raise: 0, call: f, fold: 1 - f })),
  };
}

// ───────── The spot at the table → a chart ─────────

export interface PreflopSpotInput {
  hero: number;
  hole: Card[];
  /** Seats dealt in, from the button (button first). */
  fromButton: number[];
  /** Voluntary preflop actions so far, in order (blinds not included). */
  actions: { seat: number; kind: 'fold' | 'check' | 'call' | 'raise'; allIn?: boolean }[];
  /** Each seat's chips at the start of the hand (blinds included). */
  stacks: Record<number, number>;
  bigBlind: number;
}

export interface PreflopAdvice {
  /** The chart used, or null when no standard chart fits this spot. */
  chartId: string | null;
  hand: string;
  freq: Freq | null;
  labels: { raise: string; call?: string } | null;
  /** The spot in a few words, e.g. "BB vs BTN open". */
  spot: string;
  scenario: Scenario | null;
  /** Which chart and why, e.g. "6-max 100bb baseline strategy (approximate)". */
  source: string;
  /** A caution, e.g. about stack depth. */
  note?: string;
  /** Effective stack in big blinds. */
  effBB: number;
}

/** Map a seat to a chart position, by how many seats it is from the button. */
export function chartPos(fromButton: number[], seat: number): ChartPos {
  const n = fromButton.length;
  const i = fromButton.indexOf(seat);
  if (i === 0) return 'BTN';
  if (i === 1) return n === 2 ? 'BB' : 'SB';
  if (i === 2) return 'BB';
  const toButton = n - i;
  return toButton === 1 ? 'CO' : toButton === 2 ? 'HJ' : 'UTG';
}

/** Preflop acting order: UTG … BTN, SB, BB (heads-up: button/SB first). */
function preflopOrder(fromButton: number[]): number[] {
  return fromButton.length === 2 ? [...fromButton] : [...fromButton.slice(3), ...fromButton.slice(0, 3)];
}
/** Postflop acting order: SB, BB, … BTN last (heads-up: BB first). */
function postflopRank(fromButton: number[], seat: number): number {
  const i = fromButton.indexOf(seat);
  if (fromButton.length === 2) return i === 0 ? 1 : 0;
  return i === 0 ? fromButton.length : i;
}

export function preflopAdvice(s: PreflopSpotInput): PreflopAdvice {
  const hand = handClass(s.hole);
  const bb = s.bigBlind;
  const n = s.fromButton.length;
  const hu = n === 2;
  const pos = (seat: number) => chartPos(s.fromButton, seat);
  const heroPos = hu ? (s.fromButton[0] === s.hero ? 'SB' : 'BB') : pos(s.hero);
  const folded = new Set(s.actions.filter((a) => a.kind === 'fold').map((a) => a.seat));
  const live = s.fromButton.filter((x) => x !== s.hero && !folded.has(x));
  const effWith = (others: number[]) => Math.min(s.stacks[s.hero] ?? 0, Math.max(0, ...others.map((x) => s.stacks[x] ?? 0))) / bb;
  const none = (spot: string, why: string, eff: number): PreflopAdvice => ({ chartId: null, hand, freq: null, labels: null, spot, scenario: null, source: why, effBB: Math.round(eff) });
  const withChart = (id: string, spot: string, eff: number, note?: string): PreflopAdvice => {
    const c = getChart(id);
    if (!c) return none(spot, 'No standard chart for this spot', eff);
    return { chartId: id, hand, freq: c.cells[CLASS_INDEX.get(hand)!], labels: c.labels, spot, scenario: c.scenario, source: c.source, note, effBB: Math.round(eff) };
  };
  const depthNote = (eff: number) =>
    eff < 40 ? `You're ${Math.round(eff)}bb deep; these charts assume about 100bb, so play a little tighter and prefer raising or folding to calling.`
      : eff > 150 ? `You're ${Math.round(eff)}bb deep; these charts assume about 100bb, so suited and connected hands gain value.`
        : undefined;

  const raises = s.actions.filter((a) => a.kind === 'raise');
  const firstRaise = s.actions.findIndex((a) => a.kind === 'raise');
  const limped = s.actions.some((a, i) => a.kind === 'call' && (firstRaise < 0 || i < firstRaise));
  const eff = effWith(live);

  if (limped) return none('Limped pot', 'No standard chart for limped pots. Ask the coach.', eff);
  if (raises.length === 0) {
    if (heroPos === 'BB') return none('Big blind, no raise', 'No decision to chart: you can check.', eff);
    const order = preflopOrder(s.fromButton);
    const behind = order.length - 1 - order.indexOf(s.hero);
    if (eff <= 20) {
      const st = Math.max(1, Math.round(eff));
      return withChart(`push:${behind}:${st}`, `${pushPosName(behind, n)} first in, ${st}bb`, eff);
    }
    return withChart(hu ? 'open:HU' : `open:${heroPos}`, hu ? 'Heads-up button open' : `${heroPos} open`, eff, depthNote(eff));
  }

  const opener = raises[0].seat;
  const openerPos = hu ? 'SB' : pos(opener);
  const actedBefore = (from: number, until = s.actions.length) => s.actions.slice(from, until);

  if (raises.length === 1) {
    const after = actedBefore(firstRaise + 1);
    if (after.some((a) => a.kind === 'call')) return none(`${heroPos} vs ${openerPos} open and a call`, 'No standard chart for an open and a call (a squeeze spot). Ask the coach.', eff);
    if (s.actions.some((a) => a.seat === s.hero)) return none(`${heroPos} facing a raise`, 'No standard chart for this spot.', eff);
    const effOpen = effWith([opener]);
    if (raises[0].allIn && effOpen <= 20) {
      const order = preflopOrder(s.fromButton);
      const behind = order.length - 1 - order.indexOf(opener);
      const j = order.indexOf(s.hero) - order.indexOf(opener) - 1;
      const st = Math.max(1, Math.round(effOpen));
      return withChart(`vsPush:${behind}:${j}:${st}`, `${heroPos} vs ${pushPosName(behind, n)} all-in, ${st}bb`, effOpen);
    }
    if (effOpen <= 20) return none(`${heroPos} vs ${openerPos} open`, `No standard chart at ${Math.round(effOpen)}bb unless it's all-in or fold. Ask the coach.`, effOpen);
    if (hu) return withChart('vsOpen:HU', 'Heads-up big blind vs a button open', effOpen, depthNote(effOpen));
    return withChart(`vsOpen:${heroPos}:${openerPos}`, `${heroPos} vs ${openerPos} open`, effOpen, depthNote(effOpen));
  }

  if (raises.length === 2) {
    const threeBettor = raises[1].seat;
    if (opener !== s.hero) return none('Facing a 3-bet', 'No standard chart unless you opened. Ask the coach.', eff);
    const between = s.actions.slice(s.actions.indexOf(raises[0]) + 1);
    if (between.some((a) => a.kind === 'call')) return none('Facing a 3-bet with callers', 'No standard chart for a multiway 3-bet pot. Ask the coach.', eff);
    const ip = postflopRank(s.fromButton, s.hero) > postflopRank(s.fromButton, threeBettor);
    const grp = hu ? 'BTN' : heroPos === 'UTG' || heroPos === 'HJ' ? 'EP' : heroPos;
    const id = grp === 'BTN' ? 'vs3bet:BTN:ip' : grp === 'SB' ? 'vs3bet:SB:oop' : `vs3bet:${grp}:${ip ? 'ip' : 'oop'}`;
    const e = effWith([threeBettor]);
    return withChart(id, `${hu ? 'Button' : heroPos} open, 3-bet by ${hu ? 'BB' : pos(threeBettor)}`, e, depthNote(e));
  }

  if (raises.length === 3) {
    if (raises[1].seat !== s.hero) return none('Facing a 4-bet', 'No standard chart unless you made the 3-bet. Ask the coach.', eff);
    const early = !hu && (openerPos === 'UTG' || openerPos === 'HJ');
    const e = effWith([raises[2].seat]);
    return withChart(early ? 'vs4bet:early' : 'vs4bet:late', `Your 3-bet, 4-bet by ${hu ? 'the button' : pos(raises[2].seat)}`, e, depthNote(e));
  }
  return none('Facing a 5-bet or more', 'No standard chart this deep in a raising war. Ask the coach.', eff);
}

/** What the player did, against the chart: in line when the chart plays that action at least 20% of the time. */
export function judgePreflop(advice: PreflopAdvice, played: 'fold' | 'check' | 'call' | 'raise'): { inLine: boolean; chartAction: 'raise' | 'call' | 'fold'; leak: string | null } | null {
  const f = advice.freq;
  if (!f || !advice.scenario) return null;
  const act = played === 'check' ? 'call' : played;
  const share = f[act];
  const chartAction = (['raise', 'call', 'fold'] as const).reduce((a, b) => (f[b] > f[a] ? b : a));
  const inLine = share >= 0.2;
  if (inLine) return { inLine, chartAction, leak: null };
  const sc = advice.scenario;
  const where = { open: 'when first in', vsOpen: 'against opens', vs3bet: 'against 3-bets', vs4bet: 'against 4-bets', push: 'with a short stack', vsPush: 'against short-stack all-ins' }[sc];
  const raising = { open: 'Opening', vsOpen: '3-betting', vs3bet: '4-betting', vs4bet: 'Going all-in', push: 'Shoving', vsPush: 'Re-raising' }[sc];
  const leak =
    act === 'fold' ? `Folding too much ${where}`
      : act === 'call' ? (sc === 'open' || sc === 'push' ? 'Limping instead of raising or folding' : `Calling too wide ${where}`)
        : sc === 'open' || sc === 'push' ? `${raising} too wide` : `${raising} too wide ${where}`;
  return { inLine, chartAction, leak };
}
