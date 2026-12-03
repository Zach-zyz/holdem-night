import type { GameFormat } from '@poker/engine';

const KEY = 'poker.format';
export const formatPref = {
  get: (): GameFormat => (localStorage.getItem(KEY) === 'knockout' ? 'knockout' : 'cash'),
  set: (f: GameFormat) => localStorage.setItem(KEY, f),
};

const DESC: Record<GameFormat, string> = {
  cash: 'Rebuy any time. Bots that go broke buy back in, choosing how much from their losses and the stacks at the table.',
  knockout: 'No rebuys. Lose your chips and you’re out; last player with chips wins.',
};

/** Cash table or knockout. */
export function FormatPicker({ value, onChange, disabled }: { value: GameFormat; onChange: (f: GameFormat) => void; disabled?: boolean }) {
  return (
    <>
      <div className="section-label">Game type</div>
      <div className="segmented">
        {(['cash', 'knockout'] as const).map((f) => (
          <button key={f} className={value === f ? 'on' : ''} disabled={disabled} onClick={() => { formatPref.set(f); onChange(f); }}>
            {f === 'cash' ? 'Cash table' : 'Knockout'}
          </button>
        ))}
      </div>
      <div className="muted small format-desc">{DESC[value]}</div>
    </>
  );
}
