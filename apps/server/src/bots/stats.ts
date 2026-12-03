// What a player has shown at this table, as the numbers poker players track (a "HUD").
// Every seated player has them, bots included, so Claude bots can read and exploit anyone.

export interface PlayerStats {
  hands: number;
  /** Put money in voluntarily preflop / raised preflop (hands). */
  vpip: number;
  pfr: number;
  /** Faced exactly one open raise preflop / re-raised it. */
  threeBetSpots: number;
  threeBets: number;
  /** Opened, then faced a 3-bet / folded to it. */
  facedThreeBet: number;
  foldedToThreeBet: number;
  /** Raised preflop and was first to act on an unbet flop... / bet it. */
  cbetSpots: number;
  cbets: number;
  /** Faced the preflop raiser's flop bet / folded to it. */
  facedCbet: number;
  foldedToCbet: number;
  sawFlop: number;
  wentToShowdown: number;
  wonAtShowdown: number;
}

export const newPlayerStats = (): PlayerStats => ({
  hands: 0, vpip: 0, pfr: 0, threeBetSpots: 0, threeBets: 0, facedThreeBet: 0, foldedToThreeBet: 0,
  cbetSpots: 0, cbets: 0, facedCbet: 0, foldedToCbet: 0, sawFlop: 0, wentToShowdown: 0, wonAtShowdown: 0,
});

/** Below this many hands the numbers mean little. */
export const MIN_HANDS = 5;

const pct = (n: number, d: number) => `${Math.round((n / d) * 100)}%`;
/** A rate with its sample size, or nothing when it has never come up. */
const rate = (label: string, n: number, d: number) => (d > 0 ? `${label} ${pct(n, d)} (n=${d})` : null);

/** "42 hands · VPIP 38% · PFR 22% · 3-bet 12% (n=17) · …" */
export function formatStats(s: PlayerStats): string {
  if (s.hands < MIN_HANDS) return `${s.hands} hands — not enough history yet; assume a typical player`;
  return [
    `${s.hands} hands`,
    `VPIP ${pct(s.vpip, s.hands)}`,
    `PFR ${pct(s.pfr, s.hands)}`,
    rate('3-bet', s.threeBets, s.threeBetSpots),
    rate('fold to 3-bet', s.foldedToThreeBet, s.facedThreeBet),
    rate('c-bet', s.cbets, s.cbetSpots),
    rate('fold to c-bet', s.foldedToCbet, s.facedCbet),
    s.sawFlop ? `went to showdown ${pct(s.wentToShowdown, s.sawFlop)} of flops seen` : null,
    s.wentToShowdown ? `won at showdown ${pct(s.wonAtShowdown, s.wentToShowdown)}` : null,
  ].filter(Boolean).join(' · ');
}
