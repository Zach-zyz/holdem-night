import { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import {
  HAND_CLASSES, chartIndex, chartWidth, getChart, pushPosName,
  type AssistResult, type AssistView, type Chart, type Freq, type PreflopAdvice,
} from '@poker/engine';

const pct = (x: number) => `${Math.round(x * 100)}%`;

/** The chart's play in words: "3-bet 50% · Call 50%". */
export function freqText(f: Freq, labels: { raise: string; call?: string }): string {
  const parts: string[] = [];
  if (f.raise > 0.005) parts.push(`${labels.raise} ${pct(f.raise)}`);
  if (f.call > 0.005) parts.push(`${labels.call ?? 'Call'} ${pct(f.call)}`);
  if (f.fold > 0.005) parts.push(`Fold ${pct(f.fold)}`);
  return parts.join(' · ');
}

/** A cell's colours: raise (red), call (green), fold (dark), side by side by frequency. */
function cellBg(f: Freq): string {
  const r = f.raise * 100, c = (f.raise + f.call) * 100;
  return `linear-gradient(to right, var(--g-raise) 0 ${r}%, var(--g-call) ${r}% ${c}%, var(--g-fold) ${c}% 100%)`;
}

export function RangeGrid({ chart, highlight }: { chart: Chart; highlight?: string }) {
  return (
    <div className="range-grid" role="grid" aria-label={chart.title}>
      {HAND_CLASSES.map((h, i) => {
        const f = chart.cells[i];
        return (
          <div
            key={h}
            className={`cell ${h === highlight ? 'hl' : ''}`}
            style={{ background: cellBg(f) }}
            title={`${h}: ${freqText(f, chart.labels)}`}
          >
            {h.length === 3 ? h.slice(0, 2) : h}
            {h.length === 3 && <small>{h[2]}</small>}
          </div>
        );
      })}
    </div>
  );
}

function Legend({ chart }: { chart: Chart }) {
  const w = chartWidth(chart);
  return (
    <div className="grid-legend">
      <span><i className="sw raise" />{chart.labels.raise}{w.raise > 0 && ` ${(w.raise * 100).toFixed(0)}%`}</span>
      {chart.labels.call && <span><i className="sw call" />{chart.labels.call}{w.call > 0 && ` ${(w.call * 100).toFixed(0)}%`}</span>}
      <span><i className="sw fold" />Fold</span>
      <span className="muted">of all hands</span>
    </div>
  );
}

type Tab = 'open' | 'vsOpen' | 'vs3bet' | 'vs4bet' | 'short';

/** Every chart, to study away from the table. */
export function ChartBrowser({ startId, highlight, onClose }: { startId?: string | null; highlight?: string; onClose: () => void }) {
  const groups = useMemo(() => chartIndex(), []);
  const startTab: Tab = !startId ? 'open' : startId.startsWith('push') || startId.startsWith('vsPush') ? 'short' : (startId.split(':')[0] as Tab);
  const [tab, setTab] = useState<Tab>(startTab);
  const [ids, setIds] = useState<Record<string, string>>(() => {
    const first = Object.fromEntries(groups.map((g) => [g.scenario, g.ids[0]]));
    if (startId && startTab !== 'short') first[startTab] = startId;
    return first;
  });
  // Short stacks: the shover's seat (players behind), the stack, and who's looking (the shover or a caller).
  const sp = startId?.split(':').map(Number) ?? [];
  const [behind, setBehind] = useState(startTab === 'short' ? sp[1] : 1);
  const [stack, setStack] = useState(startTab === 'short' ? sp[startId!.startsWith('push') ? 2 : 3] : 10);
  const [caller, setCaller] = useState<number>(startId?.startsWith('vsPush') ? sp[2] : -1);

  const id = tab === 'short' ? (caller < 0 ? `push:${behind}:${stack}` : `vsPush:${behind}:${Math.min(caller, behind - 1)}:${stack}`) : ids[tab];
  const chart = getChart(id);
  const group = groups.find((g) => g.scenario === tab);

  return (
    <motion.div className="overlay review-overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
      <motion.div className="panel charts" initial={{ y: 20 }} animate={{ y: 0 }} onClick={(e) => e.stopPropagation()}>
        <div className="review-head">
          <div><h2>Preflop charts</h2></div>
          <button className="btn small ghost close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="segmented tabs">
          {([['open', 'Open'], ['vsOpen', 'vs open'], ['vs3bet', 'vs 3-bet'], ['vs4bet', 'vs 4-bet'], ['short', '≤20bb']] as [Tab, string][]).map(([t, l]) => (
            <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{l}</button>
          ))}
        </div>
        {group && (
          <select className="chart-select" value={ids[tab]} onChange={(e) => setIds({ ...ids, [tab]: e.target.value })}>
            {group.ids.map((x) => <option key={x} value={x}>{getChart(x)?.title ?? x}</option>)}
          </select>
        )}
        {tab === 'short' && (
          <div className="short-controls">
            <label>All-in from
              <select value={behind} onChange={(e) => setBehind(Number(e.target.value))}>
                {[5, 4, 3, 2, 1].map((b) => <option key={b} value={b}>{pushPosName(b, b + 1)}</option>)}
              </select>
            </label>
            <label>Stack
              <select value={stack} onChange={(e) => setStack(Number(e.target.value))}>
                {[3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 18, 20].map((s) => <option key={s} value={s}>{s}bb</option>)}
              </select>
            </label>
            <label>Showing
              <select value={caller} onChange={(e) => setCaller(Number(e.target.value))}>
                <option value={-1}>the shove</option>
                {Array.from({ length: behind }, (_, j) => <option key={j} value={j}>{pushPosName(behind - 1 - j, behind + 1)} calling</option>)}
              </select>
            </label>
          </div>
        )}
        {chart && (
          <>
            <div className="chart-title">{chart.title}</div>
            <RangeGrid chart={chart} highlight={highlight} />
            <Legend chart={chart} />
            <div className="muted small chart-source">{chart.source}. Mixed colours mean the hand is played more than one way.</div>
          </>
        )}
      </motion.div>
    </motion.div>
  );
}

/** While it's your turn preflop: what the chart does with your hand. */
export function PreflopHint({ advice, onOpen }: { advice: PreflopAdvice; onOpen: () => void }) {
  if (!advice.freq || !advice.labels) {
    return (
      <div className="preflop-hint none">
        <span className="spot">{advice.spot}</span>
        <span className="muted">{advice.source}</span>
      </div>
    );
  }
  return (
    <div className="preflop-hint">
      <button className="hint-main" onClick={onOpen} title="Open the chart">
        <span className="spot">{advice.spot}</span>
        <b className="hand">{advice.hand}</b>
        <span className="bar" style={{ background: cellBg(advice.freq) }} />
        <span className="play">{freqText(advice.freq, advice.labels)}</span>
        <span className="open">Chart ▸</span>
      </button>
      {advice.note && <div className="muted small">{advice.note}</div>}
    </div>
  );
}

const playedText = { fold: 'You folded', check: 'You checked', call: 'You called', raise: 'You raised' };

/** After acting: your play against the chart. */
export function AssistResultStrip({ last, onOpen }: { last: AssistResult; onOpen: () => void }) {
  const a = last.advice;
  if (!a.freq || !a.labels) return null;
  return (
    <button className={`assist-result ${last.inLine ? 'good' : 'off'}`} onClick={onOpen} title="Open the chart">
      <span>{last.inLine ? '✓' : '✗'} {playedText[last.played]} with <b>{a.hand}</b></span>
      <span className="muted">· {a.spot}: {freqText(a.freq, a.labels)}</span>
    </button>
  );
}

/** Preflop decisions this game against the charts. */
export function AssistReport({ report }: { report: AssistView['report'] }) {
  if (!report.decisions) return <div className="muted small">No charted preflop decisions yet.</div>;
  return (
    <div className="assist-report">
      <div>
        Preflop: <b>{report.inLine}</b> of <b>{report.decisions}</b> decisions in line with the charts ({pct(report.inLine / report.decisions)})
      </div>
      {report.leaks.length > 0 && (
        <ul>
          {report.leaks.slice(0, 3).map((l) => <li key={l.text}>{l.text} <span className="muted">×{l.count}</span></li>)}
        </ul>
      )}
    </div>
  );
}

