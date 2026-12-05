import { CLAUDE_MODELS } from '@poker/engine';

const KEY = 'poker.claudeModel';
/** The player's preferred Claude model, remembered between games. */
export const claudeModelPref = {
  get: (): string | null => localStorage.getItem(KEY),
  set: (m: string) => localStorage.setItem(KEY, m),
};

const COACH_KEY = 'poker.coachModel';
/** The player's preferred model for the coach, remembered between games. */
export const coachModelPref = {
  get: (): string | null => localStorage.getItem(COACH_KEY),
  set: (m: string) => localStorage.setItem(COACH_KEY, m),
};

/** Which Claude model the Claude bots use. */
export function ModelPicker({ value, onChange, disabled }: { value: string; onChange: (m: string) => void; disabled?: boolean }) {
  const current = CLAUDE_MODELS.find((m) => m.id === value);
  return (
    <>
      <div className="section-label">Claude model</div>
      <div className="segmented wrap models">
        {CLAUDE_MODELS.map((m) => (
          <button key={m.id} className={value === m.id ? 'on' : ''} disabled={disabled} onClick={() => { claudeModelPref.set(m.id); onChange(m.id); }}>
            {m.label}
          </button>
        ))}
      </div>
      {current && <div className="muted small">{current.desc}</div>}
    </>
  );
}

/** A compact model choice for one Claude bot. `value` '' means "same as the rest". */
export function BotModelSelect({ value, onChange, disabled, allowDefault }: { value: string; onChange: (m: string) => void; disabled?: boolean; allowDefault?: string }) {
  return (
    <select className="model-select" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      {allowDefault !== undefined && <option value="">{allowDefault}</option>}
      {CLAUDE_MODELS.map((m) => (
        <option key={m.id} value={m.id}>{m.label}</option>
      ))}
    </select>
  );
}
