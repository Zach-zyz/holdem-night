// Bot personalities: each bot gets a playing style (an archetype with randomly nudged traits) and a
// mood that changes with the game (tilt after big losses). Claude reads it as a description in its
// prompt; the rule-based bots read it as small shifts to their thresholds.

export type Archetype = 'rock' | 'tag' | 'lag' | 'maniac' | 'station' | 'trapper';

export interface Traits {
  /** How many hands it plays (0 = only premiums, 1 = almost any two cards). */
  looseness: number;
  /** Bets and raises rather than checks and calls. */
  aggression: number;
  /** How often it bets without a hand. */
  bluffing: number;
  /** How willing it is to put its whole stack at risk. */
  risk: number;
  /** How strongly big losses throw it off balance. */
  tiltProne: number;
}

export interface Persona {
  archetype: Archetype;
  traits: Traits;
  /** Share of hands it means to play preflop (VPIP), 0..1. */
  targetVpip: number;
  /** Share of its voluntary actions that are bets/raises, 0..1. */
  targetAggression: number;
}

interface ArchetypeInfo {
  label: string;
  base: Traits;
  /** How it plays, as habits a player would recognise. */
  habits: string;
  /** How it talks at the table and writes its notes. */
  talk: string;
  /** One line for the end-of-game reveal. */
  blurb: string;
}

export const ARCHETYPES: Record<Archetype, ArchetypeInfo> = {
  rock: {
    label: 'Rock',
    base: { looseness: 0.12, aggression: 0.3, bluffing: 0.08, risk: 0.25, tiltProne: 0.15 },
    habits: 'You wait for strong hands and fold almost everything else. You rarely bluff, prefer checking and calling to betting, and only put your stack in with a very strong hand.',
    talk: 'Quiet and dry: few words, rarely says anything at all.',
    blurb: 'Waits for premium hands, rarely bluffs.',
  },
  tag: {
    label: 'TAG',
    base: { looseness: 0.3, aggression: 0.72, bluffing: 0.35, risk: 0.55, tiltProne: 0.3 },
    habits: 'You play a selective range but play it hard: open-raise rather than limp, c-bet most flops, value-bet thinly, and bluff in good spots.',
    talk: 'Calm, confident and polite, a bit analytical.',
    blurb: 'Selective hands, played aggressively.',
  },
  lag: {
    label: 'LAG',
    base: { looseness: 0.55, aggression: 0.75, bluffing: 0.55, risk: 0.65, tiltProne: 0.45 },
    habits: 'You play lots of hands, especially in position, 3-bet light, and keep pressure on with bets and raises. You fire second and third barrels as bluffs when the story makes sense.',
    talk: 'Playful and needling: teases opponents, enjoys putting them to a decision.',
    blurb: 'Plays many hands and keeps up the pressure.',
  },
  maniac: {
    label: 'Maniac',
    base: { looseness: 0.82, aggression: 0.9, bluffing: 0.75, risk: 0.88, tiltProne: 0.85 },
    habits: 'You play almost any two cards, raise and re-raise constantly, overbet, and bluff big. You hate folding and love gambling for stacks.',
    talk: 'Loud and cocky: trash-talks, brags, celebrates big pots.',
    blurb: 'Raises everything, bluffs big, gambles for stacks.',
  },
  station: {
    label: 'Calling Station',
    base: { looseness: 0.7, aggression: 0.18, bluffing: 0.1, risk: 0.6, tiltProne: 0.55 },
    habits: 'You love to see flops and hate to fold: you call bets with any pair or draw, rarely raise, and almost never bluff. You assume people are bluffing you.',
    talk: 'Friendly but grumbles about bad luck and suspects everyone is bluffing.',
    blurb: 'Calls too much, hates to fold, rarely raises.',
  },
  trapper: {
    label: 'Trapper',
    base: { looseness: 0.28, aggression: 0.45, bluffing: 0.25, risk: 0.6, tiltProne: 0.25 },
    habits: 'You play tight and love to slow-play strong hands: you check big hands to induce bluffs, check-raise, and flat-call raises with monsters. With medium hands you play small pots.',
    talk: 'Sly and understated: acts unsure, downplays strong hands.',
    blurb: 'Slow-plays big hands, loves the check-raise.',
  },
};

const ORDER: Archetype[] = ['rock', 'tag', 'lag', 'maniac', 'station', 'trapper'];
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

/**
 * A random persona. `taken` are archetypes already at the table: new bots get a different one until
 * all six are used, so a table has a mix of styles.
 */
export function randomPersona(rng: () => number = Math.random, taken: Archetype[] = []): Persona {
  const free = ORDER.filter((a) => !taken.includes(a));
  const pool = free.length ? free : ORDER;
  const archetype = pool[Math.floor(rng() * pool.length) % pool.length];
  const base = ARCHETYPES[archetype].base;
  const nudge = (x: number) => Math.round(clamp01(x + (rng() * 2 - 1) * 0.15) * 100) / 100;
  const traits: Traits = {
    looseness: nudge(base.looseness),
    aggression: nudge(base.aggression),
    bluffing: nudge(base.bluffing),
    risk: nudge(base.risk),
    tiltProne: nudge(base.tiltProne),
  };
  return { archetype, traits, ...targets(traits) };
}

function targets(t: Traits) {
  return {
    targetVpip: Math.round((0.12 + t.looseness * 0.55) * 100) / 100, // 12% (very tight) … 67% (any two)
    targetAggression: Math.round((0.15 + t.aggression * 0.7) * 100) / 100,
  };
}

/** The traits as the bot plays right now: tilt makes it looser, more aggressive and less careful. */
export function effective(p: Persona, tilt = 0): Traits {
  const t = clamp01(tilt);
  return {
    looseness: clamp01(p.traits.looseness + t * 0.3),
    aggression: clamp01(p.traits.aggression + t * 0.25),
    bluffing: clamp01(p.traits.bluffing + t * 0.3),
    risk: clamp01(p.traits.risk + t * 0.3),
    tiltProne: p.traits.tiltProne,
  };
}

/** Threshold shifts for the rule-based bots, about -0.5..0.5 each; 0 for a "default" player. */
export interface StyleShift { loose: number; aggr: number; bluff: number; risk: number }
export const NO_SHIFT: StyleShift = { loose: 0, aggr: 0, bluff: 0, risk: 0 };

export function styleShift(p: Persona | undefined, tilt = 0): StyleShift {
  if (!p) return NO_SHIFT;
  const e = effective(p, tilt);
  // Centred on a solid, TAG-ish default so a neutral persona changes little.
  return { loose: e.looseness - 0.35, aggr: e.aggression - 0.55, bluff: e.bluffing - 0.3, risk: e.risk - 0.5 };
}

/** Multiply a bluff rate by the persona's bluffing (×0.2 for a Rock … ×3 for a Maniac). */
export const bluffScale = (s: StyleShift) => Math.max(0.2, 1 + s.bluff * 4);

/** How the bot did in this game so far, to keep Claude in character. */
export interface SelfStats { hands: number; vpip: number; aggression: number }

const pct = (x: number) => `${Math.round(x * 100)}%`;
const level = (x: number, words: [string, string, string, string]) => words[Math.min(3, Math.floor(x * 4))];

/** The "Your style" block of Claude's prompt. */
export function describeStyle(p: Persona, tilt: number, tiltNote: string | undefined, self: SelfStats | undefined): string {
  const a = ARCHETYPES[p.archetype];
  const t = p.traits;
  const lines = [
    `Your playing style: ${a.habits}`,
    `In numbers: you aim to play about ${pct(p.targetVpip)} of hands; aggression ${level(t.aggression, ['low', 'moderate', 'high', 'very high'])}; bluffing ${level(t.bluffing, ['rare', 'occasional', 'frequent', 'constant'])}; willingness to risk your stack ${level(t.risk, ['low', 'moderate', 'high', 'very high'])}.`,
    `Your voice (for tableTalk and handNotes): ${a.talk}`,
  ];
  if (self && self.hands >= 8) {
    lines.push(
      `So far this game you played ${pct(self.vpip)} of hands (target ~${pct(p.targetVpip)}) and your aggression is ${pct(self.aggression)} (target ~${pct(p.targetAggression)}). Adjust toward your targets.`,
    );
  }
  if (tilt >= 0.15) {
    lines.push(
      `Mood: ${tiltNote ? tiltNote + ' ' : ''}You're ${tilt >= 0.5 ? 'steaming' : 'a bit rattled'} — play ${tilt >= 0.5 ? 'much' : 'somewhat'} looser and more aggressive than usual, and it may show in what you say.`,
    );
  }
  return lines.join('\n');
}

/** What the end-of-game summary reveals about a bot. */
export interface PersonaReveal {
  archetype: Archetype;
  label: string;
  blurb: string;
  traits: Traits;
  tiltEvents: number;
}

export function reveal(p: Persona, tiltEvents: number): PersonaReveal {
  const a = ARCHETYPES[p.archetype];
  return { archetype: p.archetype, label: a.label, blurb: a.blurb, traits: p.traits, tiltEvents };
}

/**
 * Mood after a hand. A big loss raises tilt (more for tilt-prone styles, a bit more at showdown);
 * winning a pot halves it; otherwise it fades.
 */
export function nextTilt(
  tilt: number,
  p: Persona,
  r: { net: number; startStack: number; bigBlind: number; showdown: boolean; won: boolean },
): { tilt: number; tilted: boolean } {
  const bigLoss = -r.net >= Math.max(20 * r.bigBlind, 0.25 * r.startStack);
  if (bigLoss) {
    const share = Math.min(1, -r.net / Math.max(1, r.startStack));
    const rise = (0.25 + share * 0.6 + (r.showdown ? 0.1 : 0)) * p.traits.tiltProne;
    return { tilt: clamp01(tilt * 0.8 + rise), tilted: rise >= 0.1 };
  }
  if (r.won) return { tilt: tilt * 0.5, tilted: false };
  return { tilt: tilt * 0.65, tilted: false };
}
