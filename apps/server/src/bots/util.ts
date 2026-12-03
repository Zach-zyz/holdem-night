import { estimateEquity, preflopStrength, type Action, type LegalActions } from '@poker/engine';
import type { BotContext } from './types';

export function info(ctx: BotContext) {
  const { game, seat } = ctx;
  const p = game.seats[seat]!;
  const legal = game.legalActions(seat)!;
  const bets = game.seats.reduce((a, s) => a + (s?.bet ?? 0), 0);
  const pot = game.pot + bets;
  const opponents = game.livePlayers().filter((i) => i !== seat);
  const bb = game.config.bigBlind;
  const potOdds = legal.callAmount > 0 ? legal.callAmount / (pot + legal.callAmount) : 0;
  // Position: 0 = first to act, 1 = last (button)
  const live = game.livePlayers();
  const n = game.seats.length;
  const order = live
    .map((i) => ({ i, d: (((i - game.button - 1) % n) + n) % n }))
    .sort((a, b) => a.d - b.d)
    .map((x) => x.i);
  const position = live.length > 1 ? order.indexOf(seat) / (live.length - 1) : 1;
  return { p, legal, pot, opponents, bb, potOdds, position, preflop: game.phase === 'preflop' };
}

export function equity(ctx: BotContext, iterations: number) {
  const { game, seat } = ctx;
  const p = game.seats[seat]!;
  const opps = game.livePlayers().length - 1;
  return estimateEquity(p.hole, game.board, opps, iterations);
}

export { preflopStrength };

export function roundChips(x: number, bb: number) {
  const unit = Math.max(1, Math.floor(bb / 2));
  return Math.round(x / unit) * unit;
}

/** Make a raise to `to` legal, or fall back to check/call. */
export function raiseTo(legal: LegalActions, to: number, bb: number): Action {
  if (!legal.canRaise) return passive(legal);
  let amt = roundChips(to, bb);
  amt = Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, amt));
  // If we'd leave a tiny stack behind, just shove.
  if (legal.maxRaiseTo - amt < bb * 2) amt = legal.maxRaiseTo;
  return { type: 'raise', amount: amt };
}

export function passive(legal: LegalActions): Action {
  return legal.canCheck ? { type: 'check' } : { type: 'call' };
}

export function checkOrFold(legal: LegalActions): Action {
  return legal.canCheck ? { type: 'check' } : { type: 'fold' };
}
