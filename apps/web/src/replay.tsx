import { useEffect, useRef, useState } from 'react';
import { applyStrike, CURRENCIES, dailyStormBoard, isFlora, planStrike, plantAppraisal, REACTIONS,
  type ReactionId, type StrikeWeather } from '@bloomshock/engine';
import { getPoll, getReplay, safeMediaUrl, type ReplayView } from './api';
import { art, label, reactionLabel, specimenArt } from './art';
import { SurviveOrShatter, type Round } from './dare';
import { GeneBadge, GeneSvgImage } from './gene-art';
import { installLink } from './links';
import { emit, useOpenEvent } from './telemetry';
import { Arch, Header, NotFound, PageMessage } from './ui';

const sampleStrikes = ['rain', 'lightning', 'blood_moon', 'aurora'] as const;
function sample(code: string): ReplayView {
  const bed = dailyStormBoard([{ pieceId: 'flora-1', cell: 0 }]).pieces.find(isFlora)!;
  const reactions: ReactionId[] = [];
  const plant = sampleStrikes.reduce((current, strike) => {
    const plan = planStrike(current, strike, 0)!;
    if (plan.reaction.id) reactions.push(plan.reaction.id);
    return applyStrike(current, plan, { nowMs: 0, failed: false, random: () => 0.35 }).plant;
  }, bed.plant);
  return {
    code, speciesId: 'stormvein_orchid', speciesName: 'Stormvein Orchid', outcome: 'harvest',
    appraisal: plantAppraisal(plant), weightGrams: plant.weightGrams, strikes: [...plant.strikes], reactions,
  };
}

const weatherColors: Record<StrikeWeather, string> = {
  rain: '#78b8ee', lightning: '#e9fbff', frost: '#a9edfa', blood_moon: '#c497b8', aurora: '#22f3c5',
};
const weatherTrace: Record<StrikeWeather, string> = {
  rain: 'm186 350-31 76m138-105-32 77m259-46-30 76m68 8-31 77M166 512l-32 77',
  lightning: 'm535 280-53 114h47l-119 157 57-115h-47Z',
  frost: 'm208 355 28 49m0-49-28 49m-13-24h54m251-25 28 49m0-49-28 49m-13-24h54',
  blood_moon: 'M534 298a66 66 0 1 1-89 83 60 60 0 0 0 89-83Z',
  aurora: 'M100 450q110-146 241-76t278-74M111 469q110-146 241-76t268-61',
};
const clipMs = 7_000;
function Preview({ replay, playKey = 0, conceal = false }: { replay: ReplayView; playKey?: number; conceal?: boolean }) {
  const motion = '(prefers-reduced-motion: reduce)';
  const [reduced, setReduced] = useState(() => matchMedia(motion).matches);
  const [start, setStart] = useState<number>();
  const [step, setStep] = useState(-1);
  const stages = replay.strikes.length;

  useEffect(() => {
    if (!playKey) return;
    setStep(-1);
    setStart(performance.now());
  }, [playKey]);

  useEffect(() => {
    const query = matchMedia(motion);
    const change = () => { setReduced(query.matches); setStart(undefined); };
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);

  useEffect(() => {
    if (start === undefined) return;
    const interval = 5_300 / Math.max(1, stages);
    let timer: ReturnType<typeof setTimeout>;
    function tick() {
      const elapsed = performance.now() - start!;
      if (elapsed >= clipMs) {
        setStart(undefined);
        return;
      }
      const index = Math.min(stages, Math.floor((elapsed - 700) / interval));
      setStep(Math.max(-1, index));
      timer = setTimeout(tick, Math.max(1, (index >= stages ? clipMs : 700 + (Math.max(-1, index) + 1) * interval) - elapsed));
    }
    tick();
    return () => clearTimeout(timer);
  }, [stages, start]);

  const playing = start !== undefined && !reduced;
  // Before a guess locks in, hold on the trembling specimen just ahead of its final strike.
  const frame = playing ? step : conceal ? Math.max(-1, stages - 1) : stages;
  const strike = replay.strikes[frame];
  const final = frame >= stages;
  const overlay = final ? replay.reactions.at(-1) : replay.reactions.find(id =>
    strike === REACTIONS[id].pair[1] && replay.strikes[frame - 1] === REACTIONS[id].pair[0]);
  const frameTitle = strike ? label(strike) : final ? label(replay.outcome) : 'Before the storm';
  const artTitle = replay.speciesName + ' · ' + frameTitle;

  return <div className="preview">
    <svg viewBox="0 0 720 1280" role="img" aria-label={artTitle}>
      <defs>
        <radialGradient id="preview-light"><stop stopColor="#1b3530" /><stop offset="1" stopColor="#0a0d10" /></radialGradient>
      </defs>
      <path d="M0 0H720V1280H0Z" fill="url(#preview-light)" />
      <path d="M40 1174V432a320 320 0 0 1 640 0v742Z M58 1156V432a302 302 0 0 1 604 0v724Z"
        fill="none" stroke="#80673f" strokeWidth="2" />
      <circle cx="360" cy="600" r="235" stroke="#80673f" strokeWidth="2" strokeDasharray="3 13" fill="none" />
      <path d="M360 276V956M92 600H628M195 1004H525" stroke="#5c5748" strokeWidth="2" />
      <g key={frame} className={playing && frame >= 0 ? (final && replay.outcome === 'shatter' ? 'preview-shatter' : 'preview-strike')
        : conceal ? 'preview-tremble' : ''}>
        <GeneSvgImage id={'replay-gene-' + replay.code} href={specimenArt(replay.speciesId)} gene={replay.gene}
          pattern={replay.genePattern} x={-30} y={208} size={780} />
        {overlay && <image href={art(overlay)} x="102" y="320" width="510" height="510" opacity={final ? '.45' : '.75'} />}
      </g>
      {strike && <path key={strike} className="preview-flash" d={weatherTrace[strike]}
        fill={strike === 'lightning' || strike === 'blood_moon' ? weatherColors[strike] : 'none'}
        stroke={weatherColors[strike]} strokeWidth={strike === 'aurora' ? '11' : '5'} strokeLinecap="round" />}
      {final && replay.outcome === 'shatter' && <path d="m410 311-67 208 49 38-56 58 32 112-63 75"
        fill="none" stroke="#ff4d6d" strokeWidth="5" />}
      <text x="360" y="1100" textAnchor="middle" fill="#e9dfcb" fontSize="38">{frameTitle}</text>
    </svg>
    <button type="button" className="button secondary" disabled={reduced} onClick={() => {
      if (playing) setStart(undefined);
      else { setStep(-1); setStart(performance.now()); }
    }}>{reduced ? 'Motion is off' : playing ? 'Stop preview' : 'Play preview'}</button>
  </div>;
}

function ReplayMedia({ data, playKey = 0, conceal = false }: { data: ReplayView; playKey?: number; conceal?: boolean }) {
  const [failed, setFailed] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  const video = safeMediaUrl(data.videoUrl);
  useEffect(() => {
    if (!playKey || !player.current) return;
    player.current.currentTime = 0;
    void player.current.play?.()?.catch(() => undefined);
  }, [playKey]);
  // A hidden outcome cannot show the finished video poster; the animated preview holds the pre-strike frame.
  return video && !failed && !conceal
    ? <video ref={player} width="720" height="1280" playsInline controls preload="metadata" poster={safeMediaUrl(data.posterUrl)}
      src={video} onError={() => setFailed(true)} aria-label={data.speciesName + ' replay'} />
    : <Preview replay={data} playKey={playKey} conceal={conceal} />;
}

/** Friends lock in a free SURVIVE or SHATTER guess before the strike replay resolves. */
function ReplayPoll({ code, onReplay, onResolved }: { code: string; onReplay: () => void; onResolved: () => void }) {
  const [round, setRound] = useState<Round | null>();
  useEffect(() => {
    const controller = new AbortController();
    void getPoll(code, controller.signal).then(answer => {
      if (!controller.signal.aborted) setRound(answer.kind === 'ok' ? { poll: answer.data } : null);
    });
    return () => controller.abort();
  }, [code]);
  useEffect(() => { if (round === null) onResolved(); }, [round]);
  if (!round) return null;
  return <SurviveOrShatter round={round} onReplay={onReplay} onResolved={onResolved} />;
}

type State = { data: ReplayView; example: boolean } | 'loading' | 'missing';

export function Replay({ code }: { code: string }) {
  useOpenEvent('replay', code);
  const [playKey, setPlayKey] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [state, setState] = useState<State>(code === 'sample' ? { data: sample(code), example: true } : 'loading');
  useEffect(() => {
    if (code === 'sample') return;
    const controller = new AbortController();
    void getReplay(code, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      if (result.kind === 'error') setState('missing');
      else if (result.kind === 'ok') setState({ data: result.data, example: false });
      else setState({ data: sample(code), example: true });
    });
    return () => controller.abort();
  }, [code]);
  if (state === 'loading') return <PageMessage title="Loading replay"><p role="status">Finding the plant…</p></PageMessage>;
  if (state === 'missing') return <NotFound title="Replay not found" />;

  const { data } = state;
  const polled = !state.example && (data.outcome === 'harvest' || data.outcome === 'shatter');
  const conceal = polled && !revealed;
  return <><Header /><main className="wrap replay-layout">
    <div className="replay-stage"><Arch><ReplayMedia key={data.code} data={data} playKey={playKey} conceal={conceal && !playKey} /></Arch></div>
    <section className="replay-copy">
      <p className="kicker">{state.example ? 'Sample specimen' : 'Specimen replay'}</p>
      <h1>{data.speciesName}</h1>
      {data.ownerName && <p>Grown by {data.ownerName}</p>}
      {!polled && <GeneBadge gene={data.gene} />}
      {polled && <ReplayPoll code={data.code} onReplay={() => setPlayKey(key => key + 1)} onResolved={() => setRevealed(true)} />}
      {!conceal && <dl className="measurements">
        {data.appraisal !== undefined && <div><dt>Trophy value</dt><dd>{CURRENCIES.appraisal.glyph} {data.appraisal.toLocaleString('en-US')}</dd></div>}
        {data.weightGrams !== undefined && <div><dt>Weight</dt><dd>{(data.weightGrams / 1_000).toLocaleString('en-US', { maximumFractionDigits: 3 })} kg</dd></div>}
        <div><dt>Rank</dt><dd>{data.rank ? '#' + data.rank.position + ' of ' + data.rank.entrants.toLocaleString('en-US') : 'Not ranked'}</dd>
          {data.rank && <small>{data.rank.scope}</small>}</div>
      </dl>}
      {data.reactions.length > 0 && <ul className="reaction-list" aria-label="Reactions">
        {data.reactions.map((id, i) => <li key={id + i}><span aria-hidden="true">✧</span> {reactionLabel(id)}</li>)}
      </ul>}
      {state.example && <p className="notice">{code === 'sample' ? 'This is a sample replay.'
        : 'We couldn’t load this replay, so here’s a sample.'}</p>}
      <a className="button primary" href={installLink('replay', state.example ? undefined : code)}
        onClick={() => emit('replay', code, { event: 'install_from_share' })}>Get Bloomshock <span aria-hidden="true">↗</span></a>
      {!state.example && <p className="subtle">Harvest your first three-strike plant, and you and your friend both get a matching frame.</p>}
    </section>
  </main></>;
}
