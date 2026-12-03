// Realistic casino chips drawn in SVG: top-view chips for the betting tray,
// and perspective stacks (side bands with edge inserts + a top face) for the table.

export const ALL_DENOMS = [1, 5, 25, 100, 500, 1000, 5000, 25000, 100000];

interface ChipLook { base: string; side: string; stripe: string; inlay: string; text: string }

const LOOKS: Record<number, ChipLook> = {
  1: { base: '#ecebe6', side: '#cfcdc4', stripe: '#2f6fb5', inlay: '#ffffff', text: '#2f6fb5' },
  5: { base: '#c42b2b', side: '#9c1f1f', stripe: '#f4f1ea', inlay: '#f6f1e6', text: '#b02424' },
  25: { base: '#23864a', side: '#196a39', stripe: '#f4f1ea', inlay: '#f6f1e6', text: '#1d7440' },
  100: { base: '#262626', side: '#141414', stripe: '#f4f1ea', inlay: '#f6f1e6', text: '#222' },
  500: { base: '#6c2a9c', side: '#521f78', stripe: '#f4f1ea', inlay: '#f6f1e6', text: '#5d2388' },
  1000: { base: '#e3a51c', side: '#b98312', stripe: '#2a2a2a', inlay: '#fff8e4', text: '#8a5d00' },
  5000: { base: '#a0522d', side: '#7c3e20', stripe: '#f4f1ea', inlay: '#f6f1e6', text: '#8a4524' },
  25000: { base: '#1a7f8e', side: '#13636f', stripe: '#f4f1ea', inlay: '#f6f1e6', text: '#156a77' },
  100000: { base: '#8d8d8d', side: '#6c6c6c', stripe: '#1f1f1f', inlay: '#ffffff', text: '#444' },
};

export function chipLabel(d: number) {
  return d >= 1000 ? `${d / 1000}K` : String(d);
}

/** Denominations used at a table: the largest chip that can make the small blind, and up to five above it. */
export function tableDenoms(smallBlind: number): number[] {
  let start = 0;
  for (let i = 0; i < ALL_DENOMS.length; i++) if (ALL_DENOMS[i] <= Math.max(1, smallBlind)) start = i;
  return ALL_DENOMS.slice(start, start + 6);
}

/** Greedy breakdown into chips. Falls back to smaller chips so any amount is exact. */
export function breakdown(amount: number, denoms: number[]): number[] {
  const list = [...new Set([...denoms, ...ALL_DENOMS.filter((d) => d < denoms[0])])].sort((a, b) => b - a);
  const out: number[] = [];
  let rest = Math.round(amount);
  for (const d of list) {
    while (rest >= d) { out.push(d); rest -= d; }
  }
  return out; // largest first
}

/** Group chips into stacks of one colour, at most `perStack` high. */
export function toStacks(chips: number[], perStack: number): { denom: number; count: number }[] {
  const counts = new Map<number, number>();
  for (const c of chips) counts.set(c, (counts.get(c) ?? 0) + 1);
  const stacks: { denom: number; count: number }[] = [];
  for (const [denom, n] of [...counts.entries()].sort((a, b) => b[0] - a[0])) {
    for (let left = n; left > 0; left -= perStack) stacks.push({ denom, count: Math.min(perStack, left) });
  }
  return stacks;
}

/**
 * How a player's stack sits in front of them: mostly one "main" colour so stacks are easy to
 * compare across the table, with the odd smaller chips beside them.
 */
export function playerStacks(stack: number, denoms: number[], startingStack: number, perStack = 15, maxMain = 75) {
  if (stack <= 0) return [];
  let mi = 0;
  for (let i = 0; i < denoms.length; i++) if (denoms[i] <= startingStack / 20) mi = i;
  while (Math.floor(stack / denoms[mi]) > maxMain && mi < denoms.length - 1) mi++;
  const main = denoms[mi];
  const mainCount = Math.floor(stack / main);
  const small = breakdown(stack - mainCount * main, denoms.slice(0, mi).length ? denoms.slice(0, mi) : [denoms[0]]);
  return [...toStacks(Array(mainCount).fill(main), perStack), ...toStacks(small, perStack)];
}

// Geometry in SVG units: chip diameter 100, perspective ellipse ry, edge thickness T.
const RY = 30;
const T = 10;
const STRIPES = [-62, -22, 22, 62].map((deg) => {
  const s = Math.sin((deg * Math.PI) / 180);
  return { x: 50 + 50 * s, w: 13 * Math.cos((deg * Math.PI) / 180) };
});

/** One perspective stack of `count` chips of one colour. Width follows CSS `--chip-d`. */
export function ChipStackSvg({ denom, count, label = true }: { denom: number; count: number; label?: boolean }) {
  const look = LOOKS[denom] ?? LOOKS[1];
  const H = RY * 2 + count * T + 2;
  const chips = [];
  for (let i = 0; i < count; i++) {
    const cyB = H - RY - 1 - i * T; // bottom ellipse centre
    const cyT = cyB - T; // top ellipse centre
    chips.push(
      <g key={i}>
        <path d={`M0,${cyT} L0,${cyB} A50,${RY} 0 0 0 100,${cyB} L100,${cyT} Z`} fill={look.side} />
        {STRIPES.map((s, k) => {
          const u = (s.x - 50) / 50;
          const y = cyT + RY * Math.sqrt(Math.max(0, 1 - u * u));
          return <rect key={k} x={s.x - s.w / 2} y={y} width={s.w} height={T} fill={look.stripe} opacity={0.92} />;
        })}
        <path d={`M0,${cyB} A50,${RY} 0 0 0 100,${cyB}`} fill="none" stroke="rgba(0,0,0,0.35)" strokeWidth={1.2} />
      </g>,
    );
  }
  const cy = H - RY - 1 - count * T;
  return (
    <svg className="chip-stack-svg" viewBox={`0 0 100 ${H}`} aria-hidden>
      {chips}
      <ChipFace cx={50} cy={cy} rx={50} ry={RY} look={look} denom={denom} label={label} />
    </svg>
  );
}

function ChipFace({ cx, cy, rx, ry, look, denom, label }: { cx: number; cy: number; rx: number; ry: number; look: ChipLook; denom: number; label: boolean }) {
  const k = ry / rx;
  return (
    <g>
      <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill={look.base} />
      {/* edge inserts */}
      <ellipse cx={cx} cy={cy} rx={rx * 0.86} ry={ry * 0.86} fill="none" stroke={look.stripe} strokeWidth={rx * 0.22 * Math.max(k, 0.45)} pathLength={60} strokeDasharray="5 5" />
      {/* inlay */}
      <ellipse cx={cx} cy={cy} rx={rx * 0.6} ry={ry * 0.6} fill={look.inlay} />
      <ellipse cx={cx} cy={cy} rx={rx * 0.6} ry={ry * 0.6} fill="none" stroke={look.base} strokeWidth={rx * 0.035} pathLength={48} strokeDasharray="3 1" />
      {label && (
        <text
          x={cx}
          y={cy / k}
          transform={`scale(1 ${k})`}
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={rx * (chipLabel(denom).length > 2 ? 0.42 : 0.52)}
          fontWeight={800}
          fill={look.text}
          fontFamily="ui-sans-serif, system-ui, sans-serif"
        >
          {chipLabel(denom)}
        </text>
      )}
      {/* soft sheen */}
      <ellipse cx={cx - rx * 0.2} cy={cy - ry * 0.25} rx={rx * 0.55} ry={ry * 0.35} fill="#fff" opacity={0.08} />
    </g>
  );
}

/** A chip seen from above (the betting tray). */
export function ChipTop({ denom, size = 52 }: { denom: number; size?: number }) {
  const look = LOOKS[denom] ?? LOOKS[1];
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" className="chip-top" aria-hidden>
      <circle cx={50} cy={50} r={49} fill={look.side} />
      <ChipFace cx={50} cy={48} rx={47} ry={47} look={look} denom={denom} label />
    </svg>
  );
}

/** A pile of chips: several single-colour stacks side by side. */
export function ChipPile({
  amount, denoms, perStack = 10, maxStacks = 5, className = '', stacks,
}: {
  amount: number;
  denoms: number[];
  perStack?: number;
  maxStacks?: number;
  className?: string;
  stacks?: { denom: number; count: number }[];
}) {
  const all = stacks ?? toStacks(breakdown(amount, denoms), perStack);
  const shown = all.slice(0, maxStacks);
  if (!shown.length) return null;
  return (
    <div className={`chip-pile ${className}`}>
      {shown.map((s, i) => (
        <ChipStackSvg key={`${s.denom}-${i}`} denom={s.denom} count={s.count} />
      ))}
    </div>
  );
}
