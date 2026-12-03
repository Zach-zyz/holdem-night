import { useEffect, useState } from 'react';
import type { Stakes } from '../net/socket';

const STACK_PRESETS = [500, 1000, 2000, 5000, 10000];
const NICE = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 25000, 50000, 100000];

function nice(x: number) {
  return NICE.reduce((best, v) => (Math.abs(v - x) < Math.abs(best - x) ? v : best), NICE[0]);
}

/** Blind levels that make sense for a stack: 200, 100, 50 and 25 big blinds deep. */
function blindPresets(stack: number) {
  const out: { sb: number; bb: number }[] = [];
  for (const depth of [200, 100, 50, 25]) {
    const bb = Math.max(2, nice(stack / depth));
    const sb = Math.max(1, Math.floor(bb / 2));
    if (!out.some((o) => o.bb === bb) && bb * 2 <= stack) out.push({ sb, bb });
  }
  return out;
}

export function stakesError(s: Stakes): string {
  if (!(s.startingStack >= 10)) return 'Starting chips must be at least 10';
  if (s.startingStack > 10_000_000) return 'Starting chips can be at most 10,000,000';
  if (!(s.smallBlind >= 1)) return 'Small blind must be at least 1';
  if (s.bigBlind < s.smallBlind) return 'Big blind must be at least the small blind';
  if (s.bigBlind * 2 > s.startingStack) return 'Starting chips must cover at least 2 big blinds';
  return '';
}

export function defaultStakes(stack = 1000): Stakes {
  return { startingStack: stack, smallBlind: stack / 100, bigBlind: stack / 50 };
}

export function StakesPicker({ value, onChange, disabled }: { value: Stakes; onChange: (s: Stakes) => void; disabled?: boolean }) {
  const [customStack, setCustomStack] = useState(!STACK_PRESETS.includes(value.startingStack));
  const presets = blindPresets(value.startingStack);
  const [customBlinds, setCustomBlinds] = useState(!presets.some((p) => p.bb === value.bigBlind && p.sb === value.smallBlind));

  useEffect(() => {
    if (!STACK_PRESETS.includes(value.startingStack)) setCustomStack(true);
  }, [value.startingStack]);

  const setStack = (stack: number) => {
    const p = blindPresets(stack)[1] ?? blindPresets(stack)[0];
    // Keep custom blinds if the player typed them; otherwise follow the stack.
    onChange(customBlinds || !p ? { ...value, startingStack: stack } : { startingStack: stack, smallBlind: p.sb, bigBlind: p.bb });
  };

  const depth = value.bigBlind > 0 ? Math.floor(value.startingStack / value.bigBlind) : 0;
  const error = stakesError(value);

  return (
    <fieldset className="stakes" disabled={disabled}>
      <div className="section-label">Starting chips</div>
      <div className="segmented wrap">
        {STACK_PRESETS.map((s) => (
          <button key={s} type="button" className={!customStack && s === value.startingStack ? 'on' : ''} onClick={() => { setCustomStack(false); setStack(s); }}>
            {s.toLocaleString()}
          </button>
        ))}
        <button type="button" className={customStack ? 'on' : ''} onClick={() => setCustomStack(true)}>Custom</button>
      </div>
      {customStack && (
        <input
          className="num"
          type="number"
          min={10}
          inputMode="numeric"
          placeholder="Starting chips"
          value={value.startingStack || ''}
          onChange={(e) => setStack(Math.round(Number(e.target.value)))}
        />
      )}

      <div className="section-label">Blinds (small / big)</div>
      <div className="segmented wrap">
        {presets.map((p) => (
          <button
            key={p.bb}
            type="button"
            className={!customBlinds && p.bb === value.bigBlind && p.sb === value.smallBlind ? 'on' : ''}
            onClick={() => { setCustomBlinds(false); onChange({ ...value, smallBlind: p.sb, bigBlind: p.bb }); }}
          >
            {p.sb.toLocaleString()}/{p.bb.toLocaleString()}
          </button>
        ))}
        <button type="button" className={customBlinds ? 'on' : ''} onClick={() => setCustomBlinds(true)}>Custom</button>
      </div>
      {customBlinds && (
        <div className="row gap">
          <label className="mini-field">
            <span>Small blind</span>
            <input className="num" type="number" min={1} value={value.smallBlind || ''}
              onChange={(e) => onChange({ ...value, smallBlind: Math.round(Number(e.target.value)) })} />
          </label>
          <label className="mini-field">
            <span>Big blind</span>
            <input className="num" type="number" min={1} value={value.bigBlind || ''}
              onChange={(e) => onChange({ ...value, bigBlind: Math.round(Number(e.target.value)) })} />
          </label>
        </div>
      )}
      <p className={`small ${error ? 'error' : 'muted'}`}>{error || `Everyone starts ${depth.toLocaleString()} big blinds deep`}</p>
    </fieldset>
  );
}
