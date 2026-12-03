import type { Bot, BotContext } from './types';
import { bluffScale, styleShift } from './persona';
import { info, equity, raiseTo, passive, checkOrFold } from './util';

/**
 * Equity-driven player: Monte Carlo equity, discounted when facing aggression
 * from tight opponents, position-aware, value-bets thin, bluffs at a balanced rate.
 */
export const hardBot: Bot = {
  decide(ctx: BotContext) {
    const { game, seat } = ctx;
    const { p, legal, pot, bb, potOdds, position, preflop, opponents } = info(ctx);
    const r = Math.random();
    const sh = styleShift(ctx.persona, ctx.tilt);
    const slowPlay = ctx.persona?.archetype === 'trapper';
    let eq = equity(ctx, preflop ? 500 : 900);

    // Who is betting into us, and how aggressive are they usually?
    const aggressors = opponents.filter((i) => (game.seats[i]!.bet ?? 0) > p.bet);
    if (aggressors.length) {
      const agg = Math.max(...aggressors.map((i) => ctx.aggressionOf(game.seats[i]!.id)));
      const betRatio = legal.callAmount / Math.max(pot - legal.callAmount, bb);
      // Tight players' big bets mean strong ranges: shade our random-hand equity down.
      eq -= Math.min(0.18, 0.12 * betRatio * (1 - agg) + 0.02 * (aggressors.length - 1));
    }
    eq += (position - 0.5) * 0.04;

    const spr = p.stack / Math.max(pot, 1);
    const streetsLeft = preflop ? 3 : game.phase === 'flop' ? 2 : game.phase === 'turn' ? 1 : 0;
    const impliedBonus = streetsLeft > 0 && spr > 3 ? 0.04 : 0;
    const fair = 1 / (opponents.length + 1);

    if (preflop) {
      const strong = eq > fair * (1.9 - sh.aggr * 0.4);
      const good = eq > fair * (1.35 - sh.loose * 0.4);
      const playable = eq > fair * (1.05 - sh.loose * 0.3);
      if (strong) return { action: raiseTo(legal, game.currentBet * 3 + pot * 0.5, bb) };
      if (good && game.currentBet <= bb) return { action: raiseTo(legal, bb * (2.5 + position), bb) };
      if (good && eq > potOdds + 0.05) return { action: passive(legal) };
      if (playable && legal.callAmount <= bb * 2 * (1 + Math.max(0, sh.risk + sh.loose) * 3)) return { action: passive(legal) };
      if (legal.canCheck) return { action: { type: 'check' } };
      if (position > 0.8 && game.currentBet <= bb && r < 0.25 * bluffScale(sh)) return { action: raiseTo(legal, bb * 2.5, bb) }; // steal
      return { action: { type: 'fold' } };
    }

    if (legal.callAmount === 0) {
      if (slowPlay && eq > 0.75 && r < 0.6) return { action: { type: 'check' } }; // set a trap
      if (eq > 0.8) return { action: raiseTo(legal, pot * (r < 0.5 ? 0.75 : 1), bb) };
      if (eq > 0.62 - sh.aggr * 0.15) return { action: raiseTo(legal, pot * 0.55, bb) };
      // Bluff/semi-bluff more in position with fewer opponents.
      const bluffRate = 0.12 + position * 0.12 - (opponents.length - 1) * 0.05;
      if (eq < 0.35 && r < bluffRate * bluffScale(sh)) return { action: raiseTo(legal, pot * 0.6, bb) };
      return { action: { type: 'check' } };
    }

    if (eq > 0.82 - sh.aggr * 0.1) return { action: raiseTo(legal, game.currentBet * 2.75 + pot * 0.25, bb) };
    if (eq > 0.68 - sh.aggr * 0.1 && r < 0.4 + sh.aggr * 0.5) return { action: raiseTo(legal, game.currentBet * 2.5, bb) };
    if (eq + impliedBonus > potOdds + 0.03 - sh.loose * 0.06 - sh.risk * 0.03) return { action: passive(legal) };
    if (r < 0.03 * bluffScale(sh) && streetsLeft > 0 && legal.canRaise) return { action: raiseTo(legal, game.currentBet * 3, bb) }; // rare bluff-raise
    return { action: checkOrFold(legal) };
  },
};
