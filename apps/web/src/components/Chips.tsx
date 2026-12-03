const DENOMS: [number, string][] = [
  [5000, '#e67e22'], [1000, '#f1c40f'], [500, '#8e44ad'], [100, '#222'], [25, '#27ae60'], [5, '#c0392b'], [1, '#ecf0f1'],
];

/** A visual breakdown of an amount into at most `max` chips. */
export function chipColors(amount: number, max = 5): string[] {
  const out: string[] = [];
  let rest = amount;
  for (const [v, color] of DENOMS) {
    while (rest >= v && out.length < max) { out.push(color); rest -= v; }
  }
  if (!out.length) out.push(DENOMS[DENOMS.length - 1][1]);
  return out.reverse();
}

export function ChipStack({ amount, max = 5 }: { amount: number; max?: number }) {
  const colors = chipColors(amount, max);
  return (
    <div className="chip-stack" style={{ height: 16 + (colors.length - 1) * 4 }}>
      {colors.map((c, i) => (
        <div key={i} className="chip" style={{ background: c, bottom: i * 4 }} />
      ))}
    </div>
  );
}

export function formatChips(n: number) {
  if (n >= 100000) return `${Math.round(n / 1000)}k`;
  if (n >= 10000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return n.toLocaleString();
}

const TOWER_COLORS = ['#c0392b', '#1f1f1f', '#27ae60', '#7d3cab', '#2c6fbb', '#d68910'];
const PER_COLUMN = 10;
const MAX_COLUMNS = 5;

/**
 * Side view of a player's chips as towers. `unit` is how many chips one disc stands for,
 * shared by every seat so stacks can be compared at a glance.
 */
export function StackTower({ stack, unit }: { stack: number; unit: number }) {
  if (stack <= 0 || unit <= 0) return <div className="tower empty" />;
  const discs = Math.min(PER_COLUMN * MAX_COLUMNS, Math.max(1, Math.round(stack / unit)));
  const columns = Math.ceil(discs / PER_COLUMN);
  return (
    <div className="tower" title={`${stack.toLocaleString()} chips`}>
      {Array.from({ length: columns }, (_, c) => {
        const count = c === columns - 1 ? discs - c * PER_COLUMN : PER_COLUMN;
        const color = TOWER_COLORS[c % TOWER_COLORS.length];
        return (
          <div key={c} className="tower-col">
            {Array.from({ length: count }, (_, i) => (
              <div key={i} className="disc" style={{ ['--c' as string]: color }} />
            ))}
          </div>
        );
      })}
    </div>
  );
}
