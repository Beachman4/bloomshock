import { useEffect, useRef, useState } from 'react';
import { completeDailyStorm, CURRENCIES, dailyStormEmoji, dailyStormMedal, dailyStormShare,
  type DailyStormAttempt, type RealizedStorm } from '@bloomshock/engine';
import { reactionLabel } from './art';
import type { Opponent } from './ghost';
import { installLink } from './links';
import { emit } from './telemetry';

export type StormScore = ReturnType<typeof completeDailyStorm>;
export const number = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 1 });
export const bedName = (cell: number) => 'Bed ' + (cell + 1);

export function StormEvents({ storm }: { storm: RealizedStorm }) {
  const events = storm.events.flatMap(event => {
    if (event.kind === 'resolution') {
      const { cell, plan } = event.candidate;
      const outcome = event.result.outcome;
      return [{
        text: bedName(cell) + ' · ' + (outcome === 'shattered' ? 'Shattered'
          : outcome === 'intercepted' ? 'Glass shell broke' : plan.reaction.id ? reactionLabel(plan.reaction.id) : 'Survived'),
        danger: outcome === 'shattered',
      }];
    }
    if (event.kind === 'shield') return [{ text: bedName(event.cell) + ' · Canopy blocked it', danger: false }];
    if (event.kind === 'bolt' && event.redirect !== undefined) {
      return [{ text: bedName(event.cell) + ' · Reed sent it to ' + bedName(event.redirect), danger: false }];
    }
    return [];
  });
  return <div className="storm-events">
    {storm.harvested.length > 0 && <p>Harvested {storm.harvested.map(bedName).join(', ')} · {number(storm.appraisal)} ✦</p>}
    {events.length > 0 && <ul>{events.map(({ text, danger }, index) =>
      <li key={index} className={danger ? 'danger' : undefined}>{text}</li>)}</ul>}
    {events.length === 0 && storm.harvested.length === 0 && <p>No beds were hit.</p>}
  </div>;
}

function useScore(attempt: DailyStormAttempt) {
  const [score, setScore] = useState<StormScore>();
  useEffect(() => {
    if (typeof Worker === 'undefined') {
      setScore(completeDailyStorm(attempt));
      return;
    }
    let worker: Worker | undefined;
    const fallback = () => {
      worker?.terminate();
      setScore(completeDailyStorm(attempt));
    };
    try {
      worker = new Worker(new URL('./score.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent<StormScore>) => {
        worker?.terminate();
        setScore(event.data);
      };
      worker.onerror = event => { event.preventDefault(); fallback(); };
      worker.onmessageerror = fallback;
      worker.postMessage(attempt);
    } catch {
      fallback();
    }
    return () => worker?.terminate();
  }, [attempt]);
  return score;
}

function comparison(score: StormScore, opponent: Opponent) {
  const target = opponent.score ?? score.par;
  const difference = score.score - target;
  if (Math.abs(difference) < 1e-8) return 'You tied ' + opponent.name;
  const won = difference > 0;
  const margin = target > 0 ? Math.round(Math.abs(difference) / target * 100) : 0;
  const result = won ? 'You beat ' + opponent.name : 'You lost to ' + opponent.name;
  return margin ? result + ' by ' + (won ? '+' : '−') + margin + '%' : result;
}

export function StormResult({ attempt, dayNumber, referral, restart, opponent }: {
  attempt: DailyStormAttempt;
  dayNumber: number;
  referral: string | undefined;
  opponent: Opponent | undefined;
  restart: () => void;
}) {
  const score = useScore(attempt);
  const sent = useRef(false);
  const [code] = useState(() => 'practice-' + Array.from(crypto.getRandomValues(new Uint8Array(8)), byte =>
    byte.toString(16).padStart(2, '0')).join(''));
  const [copy, setCopy] = useState<'ready' | 'copied' | 'manual'>('ready');
  const [replay, setReplay] = useState<number>();
  const fallback = useRef<HTMLTextAreaElement>(null);
  const copyBusy = useRef(false);
  const resultTitle = useRef<HTMLHeadingElement>(null);

  useEffect(() => { resultTitle.current?.focus(); }, [score]);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    emit('daily_storm', referral ?? code, { event: 'daily_storm_web_played', properties: { day: attempt.day } });
  }, [attempt.day, code, referral]);

  useEffect(() => {
    if (copy !== 'manual') return;
    fallback.current?.focus();
    fallback.current?.select();
  }, [copy]);

  if (!score) return <p className="notice" role="status">Tallying your score…</p>;
  const { medal, parDelta } = dailyStormMedal(score.score, score.par);
  const shareCode = opponent?.score !== undefined && referral ? referral : code;
  const result = dailyStormShare(dayNumber, shareCode, attempt.storms, score.score, score.par);
  const share = opponent ? '30-second Ghost Dare · ' + result : result;
  const emoji = attempt.storms.map(storm => dailyStormEmoji(storm));
  const round = replay === undefined ? undefined : attempt.storms[replay];

  async function copyShare() {
    if (copyBusy.current) return;
    copyBusy.current = true;
    try {
      await navigator.clipboard.writeText(share);
      setCopy('copied');
    } catch {
      setCopy('manual');
      fallback.current?.focus();
      fallback.current?.select();
    } finally {
      copyBusy.current = false;
    }
  }

  return <section className="storm-result" aria-labelledby="result-title">
    <div className="result-top">
      <div className="medal-emblem" aria-hidden="true">✦</div>
      <p className="kicker">Storm #{dayNumber} complete</p>
      {opponent && <p className="ghost-comparison">{comparison(score, opponent)}</p>}
      <h2 ref={resultTitle} tabIndex={-1} id="result-title">{medal === 'No Medal' ? 'No medal' : medal + ' medal'}</h2>
      <dl className="measurements">
        <div><dt>{opponent ? 'Decision score' : 'Score'}</dt><dd>{number(score.score)} {CURRENCIES.appraisal.glyph}</dd><small>Rates your choices</small></div>
        {opponent && <div><dt>{opponent.name}</dt><dd>{number(opponent.score ?? score.par)} {CURRENCIES.appraisal.glyph}</dd><small>Decision score</small></div>}
        <div><dt>Par</dt><dd>{100 + parDelta}%</dd><small>100% earns a Storm medal</small></div>
        <div><dt>Your harvest</dt><dd>{number(score.realizedAppraisal)} {CURRENCIES.appraisal.glyph}</dd><small>What you brought home</small></div>
      </dl>
      <p className="emoji-row" aria-label={'Storm outcomes ' + emoji.join(' ')}>{emoji.join(' ')}</p>
      <div className="button-row">
        <button className="button secondary" onClick={() => void copyShare()}>Copy result</button>
        <button className="button secondary" onClick={() => setReplay(replay === undefined ? 0 : undefined)}>
          {replay === undefined ? 'Replay storms' : 'Close replay'}
        </button>
      </div>
      {copy === 'manual' && <label className="copy-fallback">Select and copy your result
        <textarea ref={fallback} readOnly value={share} rows={3} />
      </label>}
      <p role="status" className="action-status">{copy === 'copied' ? 'Copied!' : ''}</p>
    </div>
    {round && replay !== undefined && <section className="storm-log" aria-label="Storm replay">
      <h3>Storm {replay + 1} · {emoji[replay]}</h3>
      <StormEvents storm={round} />
      <div className="button-row">
        <button className="button secondary" disabled={replay === 0} onClick={() => setReplay(replay - 1)}>Previous storm</button>
        <button className="button secondary" disabled={replay === attempt.storms.length - 1} onClick={() => setReplay(replay + 1)}>Next storm</button>
      </div>
    </section>}
    <div className="result-cta">
      <a className="button primary" href={installLink('daily_storm', referral)}
        onClick={() => emit('daily_storm', referral ?? code, { event: 'install_from_share' })}>Play Ranked in App <span aria-hidden="true">↗</span></a>
      <button className="text-button" onClick={restart}>Practice again</button>
    </div>
  </section>;
}
