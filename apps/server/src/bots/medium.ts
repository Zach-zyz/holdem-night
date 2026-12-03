import type { Bot, BotContext } from './types';
import { info, equity, preflopStrength, raiseTo, passive, checkOrFold } from './util';

/** Solid tight-ish player: hand chart preflop, equity vs pot odds postflop. */
export const mediumBot: Bot = {
  decide(ctx: BotContext) {
    const { p, legal, pot, bb, potOdds, position, preflop, opponents } = info(ctx);
    const r = Math.random();

    if (preflop) {
      const s = preflopStrength(p.hole) + position * 0.05 - (opponents.length - 1) * 0.015;
      const facingRaise = ctx.game.currentBet > bb;
      if (s > 0.72) return { action: raiseTo(legal, ctx.game.currentBet * 3 + (facingRaise ? pot * 0.3 : 0), bb) };
      if (s > 0.55 && !facingRaise) return { action: raiseTo(legal, bb * 3, bb) };
      if (s > 0.42 && legal.callAmount <= Math.max(bb * 3, p.stack * 0.08)) return { action: passive(legal) };
      if (legal.canCheck) return { action: { type: 'check' } };
      if (r < 0.04) return { action: passive(legal) };
      return { action: { type: 'fold' } };
    }

    const eq = equity(ctx, 300);
    if (legal.callAmount === 0) {
      if (eq > 0.65) return { action: raiseTo(legal, pot * 0.66, bb) };
      if (eq > 0.5 && r < 0.4) return { action: raiseTo(legal, pot * 0.5, bb) };
      if (r < 0.08) return { action: raiseTo(legal, pot * 0.5, bb) }; // occasional bluff
      return { action: { type: 'check' } };
    }
    if (eq > 0.78 && r < 0.6) return { action: raiseTo(legal, ctx.game.currentBet * 2.5, bb) };
    if (eq > potOdds + 0.08) return { action: passive(legal) };
    return { action: checkOrFold(legal) };
  },
};
