import type { Bot, BotContext } from './types';
import { bluffScale, styleShift } from './persona';
import { info, equity, preflopStrength, raiseTo, passive, checkOrFold } from './util';

/** Solid tight-ish player: hand chart preflop, equity vs pot odds postflop. */
export const mediumBot: Bot = {
  decide(ctx: BotContext) {
    const { p, legal, pot, bb, potOdds, position, preflop, opponents } = info(ctx);
    const r = Math.random();
    // The bot's personality (and tilt) moves its thresholds; with no persona every shift is 0.
    const sh = styleShift(ctx.persona, ctx.tilt);
    const slowPlay = ctx.persona?.archetype === 'trapper';

    if (preflop) {
      const s = preflopStrength(p.hole) + position * 0.05 - (opponents.length - 1) * 0.015;
      const facingRaise = ctx.game.currentBet > bb;
      if (s > 0.72 - sh.aggr * 0.15 - sh.loose * 0.05) return { action: raiseTo(legal, ctx.game.currentBet * 3 + (facingRaise ? pot * 0.3 : 0), bb) };
      if (s > 0.55 - sh.loose * 0.25 - sh.aggr * 0.05 && !facingRaise) return { action: raiseTo(legal, bb * 3, bb) };
      if (s > 0.42 - sh.loose * 0.3 && legal.callAmount <= Math.max(bb * 3, p.stack * 0.08) * (1 + sh.risk * 2)) return { action: passive(legal) };
      if (legal.canCheck) return { action: { type: 'check' } };
      if (r < 0.04 + Math.max(0, sh.loose) * 0.3) return { action: passive(legal) };
      return { action: { type: 'fold' } };
    }

    const eq = equity(ctx, 300);
    if (legal.callAmount === 0) {
      if (slowPlay && eq > 0.75 && r < 0.6) return { action: { type: 'check' } }; // set a trap
      if (eq > 0.65 - sh.aggr * 0.2) return { action: raiseTo(legal, pot * 0.66, bb) };
      if (eq > 0.5 - sh.aggr * 0.1 && r < 0.4 + sh.aggr) return { action: raiseTo(legal, pot * 0.5, bb) };
      if (r < 0.08 * bluffScale(sh)) return { action: raiseTo(legal, pot * 0.5, bb) }; // occasional bluff
      return { action: { type: 'check' } };
    }
    if (eq > 0.78 - sh.aggr * 0.15 && r < 0.6 + sh.aggr * 0.5) return { action: raiseTo(legal, ctx.game.currentBet * 2.5, bb) };
    if (eq > potOdds + 0.08 - sh.loose * 0.1 - sh.risk * 0.05) return { action: passive(legal) };
    return { action: checkOrFold(legal) };
  },
};
