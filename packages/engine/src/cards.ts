export type Card = string; // e.g. "As", "Td", "2c"

export const RANKS = '23456789TJQKA';
export const SUITS = 'shdc';

export function rankOf(card: Card): number {
  return RANKS.indexOf(card[0]) + 2; // 2..14
}

export function suitOf(card: Card): string {
  return card[1];
}

export function newDeck(): Card[] {
  const deck: Card[] = [];
  for (const r of RANKS) for (const s of SUITS) deck.push(r + s);
  return deck;
}

export type Rng = () => number; // returns [0, 1)

export function shuffle<T>(arr: T[], rng: Rng = Math.random): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

const RANK_NAMES: Record<number, [string, string]> = {
  2: ['Two', '2s'], 3: ['Three', '3s'], 4: ['Four', '4s'], 5: ['Five', '5s'],
  6: ['Six', '6s'], 7: ['Seven', '7s'], 8: ['Eight', '8s'], 9: ['Nine', '9s'],
  10: ['Ten', '10s'], 11: ['Jack', 'Jacks'], 12: ['Queen', 'Queens'],
  13: ['King', 'Kings'], 14: ['Ace', 'Aces'],
};

export function rankName(rank: number, plural = false): string {
  return RANK_NAMES[rank][plural ? 1 : 0];
}
