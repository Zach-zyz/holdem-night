import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { account, useAccount, VOICE_CALLS, type History } from '../net/account';
import { startRecording, MAX_SECONDS, type Recorder } from '../recording';
import { voice, ownVoiceUrl } from '../voice';
import { formatChips } from '../components/Chips';

/** Log in / sign up, or — once logged in — your game history and your recorded calls. */
export function Profile({ onBack }: { onBack: () => void }) {
  const { user, ready } = useAccount();
  const [tab, setTab] = useState<'history' | 'voice'>('history');

  return (
    <div className="center-screen">
      <motion.div className={`panel profile ${user ? 'wide' : ''}`} initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}>
        <button className="back" onClick={onBack}>← Back</button>
        {!ready ? (
          <div className="muted">Loading…</div>
        ) : !user ? (
          <AuthForm />
        ) : (
          <>
            <div className="profile-head">
              <div className="avatar big">{user.username[0]?.toUpperCase()}</div>
              <div>
                <h2>{user.username}</h2>
                <button className="link" onClick={() => account.logout()}>Log out</button>
              </div>
            </div>
            <div className="segmented">
              <button className={tab === 'history' ? 'on' : ''} onClick={() => setTab('history')}>Game history</button>
              <button className={tab === 'voice' ? 'on' : ''} onClick={() => setTab('voice')}>My voice</button>
            </div>
            {tab === 'history' ? <HistoryList /> : <VoiceEditor />}
          </>
        )}
      </motion.div>
    </div>
  );
}

function AuthForm() {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (mode === 'login') await account.login(username, password);
      else await account.signup(username, password);
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  };
  return (
    <form onSubmit={submit} className="auth-form">
      <h2>{mode === 'login' ? 'Log in' : 'Create an account'}</h2>
      <p className="muted small">Save your game history and record your own voice for the table.</p>
      <label className="field">
        <span>Username</span>
        <input value={username} autoComplete="username" maxLength={20} onChange={(e) => setUsername(e.target.value)} autoFocus />
      </label>
      <label className="field">
        <span>Password</span>
        <input type="password" value={password} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} onChange={(e) => setPassword(e.target.value)} />
      </label>
      {mode === 'signup' && <p className="muted small">3–20 letters, numbers or _ · password at least 6 characters</p>}
      <button className="btn primary big" disabled={busy || !username || !password}>{mode === 'login' ? 'Log in' : 'Sign up'}</button>
      {error && <div className="error">{error}</div>}
      <p className="muted small switch">
        {mode === 'login' ? 'New here? ' : 'Have an account? '}
        <button type="button" className="link" onClick={() => { setMode(mode === 'login' ? 'signup' : 'login'); setError(''); }}>
          {mode === 'login' ? 'Create an account' : 'Log in'}
        </button>
      </p>
    </form>
  );
}

const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : '±'}${formatChips(Math.abs(n))}`;

function HistoryList() {
  const [h, setH] = useState<History | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => { account.history().then(setH, (e) => setError(e.message)); }, []);
  if (error) return <div className="error">{error}</div>;
  if (!h) return <div className="muted pad">Loading…</div>;
  const t = h.totals;
  return (
    <div className="history">
      <div className="stats-row">
        <div><b>{t.games}</b><span>games</span></div>
        <div><b className={t.net > 0 ? 'up' : t.net < 0 ? 'down' : ''}>{signed(t.net)}</b><span>total</span></div>
        <div><b>{t.games ? Math.round((t.winningGames / t.games) * 100) : 0}%</b><span>games won</span></div>
        <div><b>{t.handsWon}/{t.hands}</b><span>hands won</span></div>
        <div><b>{formatChips(t.biggestPot)}</b><span>biggest pot</span></div>
      </div>
      {h.games.length === 0 ? (
        <p className="muted pad">No games yet. Games you finish (or leave) while logged in show up here.</p>
      ) : (
        <ul className="game-list">
          {h.games.map((g) => {
            const net = g.finalStack - g.buyIn;
            return (
              <li key={g.id} className={open === g.id ? 'open' : ''} onClick={() => setOpen(open === g.id ? null : g.id)}>
                <div className="game-line">
                  <span className="when">{when(g.endedAt)}</span>
                  <span className="what">{g.mode === 'ai' ? 'vs AI' : `Room ${g.roomCode}`} · {g.smallBlind}/{g.bigBlind} · {g.handsPlayed} {g.handsPlayed === 1 ? 'hand' : 'hands'}</span>
                  <b className={net > 0 ? 'up' : net < 0 ? 'down' : ''}>{signed(net)}</b>
                </div>
                {open === g.id && (
                  <div className="game-detail">
                    <div className="muted small">
                      Bought in {formatChips(g.buyIn)} · finished with {formatChips(g.finalStack)} · won {g.handsWon} hands · biggest pot {formatChips(g.biggestPot)}
                    </div>
                    <ul>
                      {[...g.players].sort((a, b) => b.net - a.net).map((p, i) => (
                        <li key={i} className={p.me ? 'me' : ''}>
                          <span>{p.isBot ? '🤖 ' : ''}{p.name}{p.me ? ' (you)' : ''}</span>
                          <b className={p.net > 0 ? 'up' : p.net < 0 ? 'down' : ''}>{signed(p.net)}</b>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function VoiceEditor() {
  const { user, voices } = useAccount();
  const [recording, setRecording] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ key: string; blob: Blob } | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [level, setLevel] = useState(0);
  const rec = useRef<Recorder | null>(null);

  useEffect(() => () => rec.current?.stop(), []);

  const record = async (key: string) => {
    setError('');
    setDraft(null);
    try {
      const r = await startRecording();
      rec.current = r;
      setRecording(key);
      const tick = () => { if (rec.current === r) { setLevel(r.level()); requestAnimationFrame(tick); } };
      tick();
      const blob = await r.done;
      setDraft({ key, blob });
      void voice.previewBlob(blob);
    } catch (e) {
      setError((e as Error).message);
    }
    rec.current = null;
    setRecording(null);
    setLevel(0);
  };

  const save = async () => {
    if (!draft) return;
    setBusy(draft.key);
    try {
      await account.saveVoice(draft.key, draft.blob);
      setDraft(null);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy('');
  };

  const remove = async (key: string) => {
    setBusy(key);
    try { await account.deleteVoice(key); } catch (e) { setError((e as Error).message); }
    setBusy('');
  };

  return (
    <div className="voice-editor">
      <p className="muted small">
        Record each call in your own voice (up to {MAX_SECONDS} seconds). Other players hear it when you act.
        Calls you skip use the table voice; a missing 3-bet or 4-bet uses your raise.
      </p>
      <ul className="voice-list">
        {VOICE_CALLS.map((c) => {
          const saved = !!voices[c.key];
          const isDraft = draft?.key === c.key;
          const isRec = recording === c.key;
          return (
            <li key={c.key} className={isRec ? 'rec' : isDraft ? 'draft' : ''}>
              <div className="call-name">
                <b>{c.label}</b>
                <span className="muted small">{isRec ? 'Recording… say ' + c.say : isDraft ? 'Listen back, then save' : saved ? 'Your recording' : 'Table voice'}</span>
              </div>
              {isRec && <div className="meter"><i style={{ width: `${Math.round(level * 100)}%` }} /></div>}
              <div className="row gap">
                {isRec ? (
                  <button className="btn small primary" onClick={() => rec.current?.stop()}>■ Stop</button>
                ) : isDraft ? (
                  <>
                    <button className="btn small ghost" onClick={() => voice.previewBlob(draft.blob)}>▶</button>
                    <button className="btn small primary" disabled={busy === c.key} onClick={save}>Save</button>
                    <button className="btn small ghost" onClick={() => setDraft(null)}>Discard</button>
                  </>
                ) : (
                  <>
                    {saved && user && (
                      <button className="btn small ghost" onClick={() => voice.preview(ownVoiceUrl({ userId: user.id, keys: voices }, c.key))} title="Play">▶</button>
                    )}
                    <button className="btn small" disabled={!!recording || !!busy} onClick={() => record(c.key)}>
                      ● {saved ? 'Re-record' : 'Record'}
                    </button>
                    {saved && <button className="btn small ghost" disabled={busy === c.key} onClick={() => remove(c.key)} title="Delete">✕</button>}
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {error && <div className="error">{error}</div>}
    </div>
  );
}
