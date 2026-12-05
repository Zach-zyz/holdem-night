import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import type { Difficulty } from '@poker/engine';
import { api, reasoningLangPref, type ReasoningLang, type Stakes } from '../net/socket';
import { StakesPicker, defaultStakes, stakesError } from '../components/StakesPicker';
import { useName } from '../useName';
import { ModelPicker, BotModelSelect, claudeModelPref } from '../components/ModelPicker';
import { FormatPicker, formatPref } from '../components/FormatPicker';

const LEVELS: { id: Difficulty; title: string; desc: string }[] = [
  { id: 'easy', title: 'Easy', desc: 'Loose and passive. Calls too much, rarely bluffs.' },
  { id: 'medium', title: 'Medium', desc: 'Solid fundamentals: good starting hands, respects pot odds.' },
  { id: 'hard', title: 'Hard', desc: 'Runs the odds every hand, plays position, bluffs smartly.' },
  { id: 'llm', title: 'Claude', desc: 'Reads the table and thinks like a player. Review its reasoning after each hand.' },
];


interface LlmInfo {
  available: boolean;
  provider?: 'api-key' | 'subscription' | 'mock';
  model?: string;
  state?: 'ready' | 'checking' | 'needs-login' | 'error' | 'public';
  message?: string;
}

function llmLine(llm: LlmInfo | null) {
  if (!llm || llm.state === 'checking') return 'Checking your Claude login…';
  if (llm.available && llm.provider === 'mock') return 'Test mode: canned reasoning, no Claude calls';
  if (llm.available) return llm.provider === 'api-key' ? "Uses the server's API key" : 'Uses your Claude subscription';
  if (llm.state === 'public') return 'Only available when you run the game on your own computer';
  if (llm.state === 'needs-login') return 'Not logged in to Claude on this computer';
  return "Claude isn't reachable right now";
}

export function AiSetup({ onBack, onEntered }: { onBack: () => void; onEntered: (code: string, id: string) => void }) {
  const [name] = useName();
  const [bots, setBots] = useState(3);
  const [difficulty, setDifficulty] = useState<Difficulty>('medium');
  const [lang, setLang] = useState<ReasoningLang>(reasoningLangPref.get());
  const [format, setFormat] = useState(formatPref.get());
  const [stakes, setStakes] = useState<Stakes>(() => {
    try { return JSON.parse(localStorage.getItem('poker.stakes') || '') as Stakes; } catch { return defaultStakes(); }
  });
  const [llm, setLlm] = useState<LlmInfo | null>(null);
  const [model, setModel] = useState<string>(claudeModelPref.get() ?? '');
  /** A model for each opponent; '' = the one picked above. */
  const [botModels, setBotModels] = useState<string[]>([]);
  const [rechecking, setRechecking] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const loadLlm = (recheck = false) => {
    setRechecking(recheck);
    return fetch(`/api/config${recheck ? '?recheck=1' : ''}`)
      .then((r) => r.json())
      .then((c) => {
        setLlm(c.llm ?? { available: !!c.llmAvailable });
        setModel((m) => m || c.defaultModel || 'claude-sonnet-5-5');
      })
      .catch(() => setLlm({ available: false, state: 'error', message: 'Could not reach the server' }))
      .finally(() => setRechecking(false));
  };
  useEffect(() => { loadLlm(); }, []);

  const start = async () => {
    const err = stakesError(stakes);
    if (err) { setError(err); return; }
    localStorage.setItem('poker.stakes', JSON.stringify(stakes));
    setBusy(true);
    reasoningLangPref.set(lang);
    const res = await api.createRoom({ name, mode: 'ai', bots, difficulty, reasoningLang: lang, claudeModel: model || undefined, botModels: difficulty === 'llm' ? Array.from({ length: bots }, (_, i) => botModels[i] || model || '') : undefined, format, ...stakes });
    setBusy(false);
    if (res.ok) onEntered(res.code!, res.playerId!);
    else setError(res.error ?? 'Could not start game');
  };

  return (
    <div className="center-screen">
      <motion.div className="panel setup" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}>
        <button className="back" onClick={onBack}>← Back</button>
        <h2>Play vs AI</h2>

        <div className="section-label">Opponents</div>
        <div className="segmented">
          {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
            <button key={n} className={n === bots ? 'on' : ''} onClick={() => setBots(n)}>{n}</button>
          ))}
        </div>

        <div className="section-label">Difficulty</div>
        <div className="levels">
          {LEVELS.map((l) => {
            const disabled = l.id === 'llm' && !llm?.available;
            return (
              <button
                key={l.id}
                className={`level ${difficulty === l.id ? 'on' : ''}`}
                disabled={disabled}
                onClick={() => setDifficulty(l.id)}
                title={disabled ? 'Log in to Claude on the computer running the server to enable' : ''}
              >
                <strong>{l.title}</strong>
                <span>{l.desc}</span>
                {l.id === 'llm' && <small className="llm-status">{llmLine(llm)}</small>}
              </button>
            );
          })}
        </div>

        {llm && !llm.available && llm.state !== 'checking' && llm.state !== 'public' && (
          <div className="llm-help">
            <div>
              To play against Claude with your Claude subscription, log in once in Terminal (from the project folder):
            </div>
            <code>npm run claude:login</code>
            <button className="btn small" disabled={rechecking} onClick={() => loadLlm(true)}>
              {rechecking ? 'Checking…' : "I've logged in — check again"}
            </button>
          </div>
        )}

        {difficulty === 'llm' && (
          <>
            <ModelPicker value={model} onChange={(m) => { setModel(m); setBotModels([]); }} />
            {bots > 1 && (
              <>
                <div className="section-label">Or a model for each opponent</div>
                <div className="bot-models">
                  {Array.from({ length: bots }, (_, i) => (
                    <label key={i} className="bot-model-row">
                      <span>Opponent {i + 1}</span>
                      <BotModelSelect
                        value={botModels[i] ?? ''}
                        allowDefault="Same as above"
                        onChange={(m) => setBotModels((all) => { const next = [...all]; next[i] = m; return next; })}
                      />
                    </label>
                  ))}
                </div>
              </>
            )}
            <div className="section-label">Claude's reasoning language</div>
            <div className="segmented">
              <button className={lang === 'en' ? 'on' : ''} onClick={() => setLang('en')}>English</button>
              <button className={lang === 'zh' ? 'on' : ''} onClick={() => setLang('zh')}>中文</button>
            </div>
          </>
        )}

        <FormatPicker value={format} onChange={setFormat} />

        <StakesPicker value={stakes} onChange={(s) => { setStakes(s); setError(''); }} />

        <button className="btn primary big" disabled={busy || !!stakesError(stakes)} onClick={start}>Deal Me In</button>
        {error && <div className="error">{error}</div>}
      </motion.div>
    </div>
  );
}
