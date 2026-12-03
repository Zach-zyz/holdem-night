import { useCallback, useEffect, useState } from 'react';
import type { TableView } from '@poker/engine';
import { api, session, socket } from './net/socket';
import { Home } from './screens/Home';
import { AiSetup } from './screens/AiSetup';
import { Lobby } from './screens/Lobby';
import { Table } from './screens/Table';
import { Summary } from './screens/Summary';
import { Profile } from './screens/Profile';
import { authSocket } from './net/account';

type Screen = 'home' | 'aiSetup' | 'room' | 'profile';

export default function App() {
  const [screen, setScreen] = useState<Screen>('home');
  const [view, setView] = useState<TableView | null>(null);
  const [connected, setConnected] = useState(socket.connected);
  const [everConnected, setEverConnected] = useState(socket.connected);
  // On first load, only mention the connection if it's slow (e.g. the free host waking up).
  const [slowStart, setSlowStart] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlowStart(true), 2500);
    return () => clearTimeout(t);
  }, []);
  const [restoring, setRestoring] = useState(() => !!session.get());

  // Try to reclaim a seat after refresh or network drop.
  const rejoin = useCallback(async () => {
    const s = session.get();
    if (!s) { setRestoring(false); return; }
    const res = await api.joinRoom({ code: s.code, playerId: s.playerId });
    if (res.ok) setScreen('room');
    else { session.clear(); setView(null); setScreen((sc) => (sc === 'room' ? 'home' : sc)); }
    setRestoring(false);
  }, []);

  useEffect(() => {
    const onState = (v: TableView) => setView(v);
    // Say who we are (if logged in) before taking a seat, so the table knows our account.
    const onConnect = () => { setConnected(true); setEverConnected(true); void authSocket().then(rejoin); };
    const onDisconnect = () => setConnected(false);
    socket.on('state', onState);
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    if (socket.connected) onConnect();
    return () => {
      socket.off('state', onState);
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
    };
  }, [rejoin]);

  const entered = (code: string, playerId: string) => {
    session.set({ code, playerId });
    setScreen('room');
  };

  const leave = async (next: Screen = 'home') => {
    await api.leave();
    session.clear();
    setView(null);
    setScreen(next);
  };

  let content;
  if (restoring) content = <div className="center-screen muted">Reconnecting…</div>;
  else if (screen === 'profile') content = <Profile onBack={() => setScreen('home')} />;
  else if (screen === 'aiSetup') content = <AiSetup onBack={() => setScreen('home')} onEntered={entered} />;
  else if (screen === 'room' && view) {
    if (view.ended) {
      content = <Summary view={view} onLeave={() => leave()} onPlayAgain={view.mode === 'ai' ? () => leave('aiSetup') : undefined} />;
    } else if (!view.started && view.mode === 'human') {
      content = <Lobby view={view} onLeave={() => leave()} />;
    } else {
      content = <Table view={view} onLeave={() => leave()} />;
    }
  } else if (screen === 'room') content = <div className="center-screen muted">Loading table…</div>;
  else content = <Home onPlayAi={() => setScreen('aiSetup')} onEntered={entered} onProfile={() => setScreen('profile')} />;

  return (
    <>
      {content}
      {!connected && everConnected && <div className="conn-banner">Connection lost — reconnecting…</div>}
      {!connected && !everConnected && slowStart && (
        <div className="conn-banner waking">Waking up the server… this can take up to a minute.</div>
      )}
    </>
  );
}
