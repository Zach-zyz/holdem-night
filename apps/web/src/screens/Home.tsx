import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { api, reasoningLangPref } from '../net/socket';
import { claudeModelPref } from '../components/ModelPicker';
import { formatPref } from '../components/FormatPicker';
import { useName } from '../useName';
import { Card } from '../components/Card';
import { useAccount } from '../net/account';

export function Home({ onPlayAi, onEntered, onProfile }: { onPlayAi: () => void; onEntered: (code: string, id: string) => void; onProfile: () => void }) {
  const [name, setName] = useName();
  const { user } = useAccount();
  // Logged in with no table name yet: use the username.
  useEffect(() => { if (user && !name.trim()) setName(user.username.slice(0, 16)); }, [user]); // eslint-disable-line react-hooks/exhaustive-deps
  const [code, setCode] = useState(() => new URLSearchParams(location.search).get('join')?.toUpperCase() ?? '');
  const [joining, setJoining] = useState(() => !!new URLSearchParams(location.search).get('join'));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const needName = () => {
    if (!name.trim()) { setError('Enter your name first'); return true; }
    return false;
  };

  const host = async () => {
    if (needName()) return;
    setBusy(true);
    const res = await api.createRoom({ name, mode: 'human', reasoningLang: reasoningLangPref.get(), claudeModel: claudeModelPref.get() ?? undefined, format: formatPref.get() });
    setBusy(false);
    if (res.ok) onEntered(res.code!, res.playerId!);
    else setError(res.error ?? 'Could not create room');
  };

  const join = async () => {
    if (needName()) return;
    if (code.trim().length < 5) { setError('Enter the 5-character room code'); return; }
    setBusy(true);
    const res = await api.joinRoom({ code, name });
    setBusy(false);
    if (res.ok) {
      history.replaceState(null, '', location.pathname);
      onEntered(res.code!, res.playerId!);
    } else setError(res.error ?? 'Could not join');
  };

  return (
    <div className="center-screen">
      <button className="account-chip" onClick={onProfile}>
        {user ? <><span className="avatar sm">{user.username[0]?.toUpperCase()}</span>{user.username}</> : 'Log in / Sign up'}
      </button>
      <motion.div className="panel home" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}>
        <div className="logo-cards">
          <motion.div initial={{ rotate: 0 }} animate={{ rotate: -10 }} transition={{ delay: 0.2 }}><Card card="As" /></motion.div>
          <motion.div initial={{ rotate: 0 }} animate={{ rotate: 10 }} transition={{ delay: 0.2 }}><Card card="Kh" /></motion.div>
        </div>
        <h1>Hold'em Night</h1>
        <p className="muted">No-Limit Texas Hold'em with friends or bots</p>

        <label className="field">
          <span>Your name</span>
          <input value={name} maxLength={16} placeholder="e.g. Alex" onChange={(e) => { setName(e.target.value); setError(''); }} />
        </label>

        {!joining ? (
          <div className="stack">
            <button className="btn primary big" onClick={() => !needName() && onPlayAi()}>Play vs AI</button>
            <button className="btn big" disabled={busy} onClick={host}>Host a Game</button>
            <button className="btn big ghost" onClick={() => { setJoining(true); setError(''); }}>Join with Code</button>
          </div>
        ) : (
          <div className="stack">
            <input
              className="code-input"
              value={code}
              maxLength={5}
              placeholder="ROOM CODE"
              autoFocus
              onChange={(e) => { setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '')); setError(''); }}
              onKeyDown={(e) => e.key === 'Enter' && join()}
            />
            <button className="btn primary big" disabled={busy} onClick={join}>Join Table</button>
            <button className="btn ghost" onClick={() => setJoining(false)}>Back</button>
          </div>
        )}
        {error && <div className="error">{error}</div>}
      </motion.div>
    </div>
  );
}
