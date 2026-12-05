import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { Difficulty, TableView } from '@poker/engine';
import { api, reasoningLangPref, type Stakes } from '../net/socket';
import { ModelPicker, BotModelSelect } from '../components/ModelPicker';
import { FormatPicker } from '../components/FormatPicker';
import { StakesPicker, stakesError } from '../components/StakesPicker';

export function Lobby({ view, onLeave }: { view: TableView; onLeave: () => void }) {
  const me = view.seats[view.mySeat];
  const isHost = me?.isHost ?? false;
  const players = view.seats.filter(Boolean);
  const [botLevel, setBotLevel] = useState<Difficulty>('medium');
  const [copied, setCopied] = useState('');
  const [error, setError] = useState('');
  const [stakes, setStakes] = useState<Stakes>({ startingStack: view.startingStack, smallBlind: view.smallBlind, bigBlind: view.bigBlind });

  // Host edits are sent to the server shortly after they stop changing.
  useEffect(() => {
    if (!isHost || stakesError(stakes)) return;
    if (stakes.startingStack === view.startingStack && stakes.smallBlind === view.smallBlind && stakes.bigBlind === view.bigBlind) return;
    const t = setTimeout(() => run(api.updateSettings(stakes)), 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stakes, isHost]);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(''), 1500);
    return () => clearTimeout(t);
  }, [copied]);

  const start = async () => {
    // Make sure the latest stakes reach the server before dealing.
    if (stakes.startingStack !== view.startingStack || stakes.smallBlind !== view.smallBlind || stakes.bigBlind !== view.bigBlind) {
      const r = await api.updateSettings(stakes);
      if (!r.ok) { setError(r.error ?? 'Invalid settings'); return; }
    }
    run(api.startGame());
  };

  const link = `${location.origin}/?join=${view.roomCode}`;
  const copy = async (text: string, what: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(what); } catch { /* ignore */ }
  };
  const run = async (p: Promise<{ ok: boolean; error?: string }>) => {
    const r = await p;
    setError(r.ok ? '' : r.error ?? 'Something went wrong');
  };

  return (
    <div className="center-screen">
      <motion.div className="panel lobby" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}>
        <button className="back" onClick={onLeave}>← Leave</button>
        <div className="muted small">Room code</div>
        <div className="room-code" onClick={() => copy(view.roomCode, 'code')}>
          {view.roomCode.split('').map((c, i) => <span key={i}>{c}</span>)}
        </div>
        <div className="row center gap">
          <button className="btn small" onClick={() => copy(view.roomCode, 'code')}>{copied === 'code' ? 'Copied!' : 'Copy code'}</button>
          <button className="btn small" onClick={() => copy(link, 'link')}>{copied === 'link' ? 'Copied!' : 'Copy invite link'}</button>
        </div>
        <p className="muted small">Friends open this site, tap <b>Join with Code</b>, and enter the code.</p>

        <div className="section-label">Players ({players.length}/9)</div>
        <ul className="player-list">
          <AnimatePresence>
            {players.map((p) => (
              <motion.li key={p!.id} initial={{ opacity: 0, x: -20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 20 }}>
                <span className={`avatar sm ${p!.isBot ? 'bot' : ''}`}>{p!.isBot ? '🤖' : p!.name[0]?.toUpperCase()}</span>
                <span className="grow">
                  {p!.name}
                  {p!.seat === view.mySeat && <em className="muted"> (you)</em>}
                  {p!.isHost && <span className="tag gold">Host</span>}
                  {p!.isBot && <span className="tag">{p!.difficulty === 'llm' ? 'Claude' : p!.difficulty}</span>}
                  {!p!.connected && <span className="tag red">offline</span>}
                </span>
                {p!.isBot && p!.difficulty === 'llm' && (
                  <BotModelSelect value={p!.model ?? view.claudeModel} disabled={!isHost} onChange={(m) => run(api.setBotModel(p!.id, m))} />
                )}
                {isHost && p!.seat !== view.mySeat && (
                  <button className="icon-btn" title="Remove" onClick={() => run(api.removeSeat(p!.seat))}>✕</button>
                )}
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>

        {isHost ? (
          <StakesPicker value={stakes} onChange={setStakes} />
        ) : (
          <div className="stakes-readonly">
            <div><span className="muted small">Starting chips</span><b>{view.startingStack.toLocaleString()}</b></div>
            <div><span className="muted small">Blinds</span><b>{view.smallBlind.toLocaleString()} / {view.bigBlind.toLocaleString()}</b></div>
          </div>
        )}

        <FormatPicker
          value={view.format}
          disabled={!isHost}
          onChange={(format) => run(api.updateSettings({ startingStack: view.startingStack, smallBlind: view.smallBlind, bigBlind: view.bigBlind, format }))}
        />

        {players.some((p) => p!.isBot && p!.difficulty === 'llm') && (
          <>
            <ModelPicker value={view.claudeModel} disabled={!isHost} onChange={(m) => run(api.setClaudeModel(m))} />
            <div className="muted small">Sets every Claude bot; pick one per bot in the list above.</div>
            <div className="section-label">Claude's reasoning language</div>
            <div className="segmented">
              {(['en', 'zh'] as const).map((l) => (
                <button key={l} className={view.reasoningLang === l ? 'on' : ''} disabled={!isHost} onClick={() => { reasoningLangPref.set(l); run(api.setReasoningLang(l)); }}>
                  {l === 'en' ? 'English' : '中文'}
                </button>
              ))}
            </div>
          </>
        )}

        {isHost ? (
          <>
            {players.length < 9 && (
              <div className="row gap">
                <select value={botLevel} onChange={(e) => setBotLevel(e.target.value as Difficulty)}>
                  <option value="easy">Easy bot</option>
                  <option value="medium">Medium bot</option>
                  <option value="hard">Hard bot</option>
                  {view.llmAvailable && <option value="llm">Claude bot</option>}
                </select>
                <button className="btn" onClick={() => run(api.addBot(botLevel))}>+ Add bot</button>
              </div>
            )}
            <button className="btn primary big" disabled={players.length < 2 || !!stakesError(stakes)} onClick={start}>
              {players.length < 2 ? 'Waiting for players…' : 'Start Game'}
            </button>
          </>
        ) : (
          <div className="waiting"><span className="dot-pulse" /> Waiting for the host to start…</div>
        )}
        {error && <div className="error">{error}</div>}
      </motion.div>
    </div>
  );
}
