import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  applyStrike, dailyStormBoard, isFlora, planStrike, type GenePattern, type GeneVariant,
} from '@bloomshock/engine';
import { getPoll, votePoll, type PollResult, type PollView, type Prediction } from './api';
import { specimenArt } from './art';
import { applyGenePixels, GeneBadge } from './gene-art';
import { installLink } from './links';
import { anonymousId, emit } from './telemetry';
import { Arch, Header, NotFound } from './ui';

/** The dramatic strike replay plays for 4 seconds after a guess locks in. */
export const STRIKE_REPLAY_MS = 4_000;

export interface Round {
  poll: PollView;
  /** Example rounds resolve locally and never touch the server. */
  example?: (prediction: Prediction) => PollResult;
}

const examples: readonly { artId: string; plantName: string; gene?: GeneVariant; genePattern?: GenePattern }[] = [
  { artId: 'stormvein_orchid', plantName: 'Stormvein Orchid', gene: 'half_moon', genePattern: 2 },
  { artId: 'red_maw', plantName: 'Red Maw', gene: 'ghost' },
  { artId: 'rainspoon', plantName: 'Rainspoon' },
];

function exampleRound(index: number): Round {
  const sample = examples[index % examples.length]!;
  const base = dailyStormBoard([{ pieceId: 'flora-1', cell: 0 }]).pieces.find(isFlora)!.plant;
  const plant = (['rain', 'lightning'] as const).reduce((current, weather) =>
    applyStrike(current, planStrike(current, weather, 0)!, { nowMs: 0, failed: false, fixedWeight: true }).plant,
  { ...base, ...(sample.gene ? { gene: sample.gene } : {}) });
  const plan = planStrike(plant, 'blood_moon', 0)!;
  const shatterPercent = Math.round(plan.shatterProbability * 100);
  const poll: PollView = {
    code: 'demo', source: 'dare', artId: sample.artId, plantName: sample.plantName, shatterPercent,
    surviveCount: 0, shatterCount: 0, totalVotes: 0, survivePct: 0, shatterPct: 0,
    ...(sample.gene ? { gene: sample.gene } : {}), ...(sample.genePattern !== undefined ? { genePattern: sample.genePattern } : {}),
  };
  return {
    poll,
    example(prediction) {
      const outcome: Prediction = Math.random() < plan.shatterProbability ? 'shatter' : 'survive';
      return { ...poll, prediction, outcome, correct: prediction === outcome, sameGuessPct: 100,
        surviveCount: Number(prediction === 'survive'), shatterCount: Number(prediction === 'shatter'), totalVotes: 1,
        survivePct: prediction === 'survive' ? 100 : 0, shatterPct: prediction === 'shatter' ? 100 : 0 };
    },
  };
}

export function Specimen({ poll }: { poll: Pick<PollView, 'artId' | 'gene' | 'genePattern'> }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  return <Arch className="dare-plant">
    <div className="plate-orbit" aria-hidden="true" />
    <canvas ref={canvas} width="640" height="640" aria-hidden="true" data-gene={poll.gene} />
    <img src={specimenArt(poll.artId)} alt="" fetchPriority="high" className={poll.gene ? 'gene-' + poll.gene : undefined}
      onLoad={event => {
        const ctx = canvas.current?.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(event.currentTarget, 0, 0, 640, 640);
        if (poll.gene) applyGenePixels(ctx, 640, 640, poll.gene, poll.genePattern);
        event.currentTarget.hidden = true;
      }} />
  </Arch>;
}

const failures: Record<string, string> = {
  OWN_POLL: 'This is your specimen. Send it to a friend so they can guess.',
  POLL_ALREADY_VOTED: 'Your first guess is locked in.',
  POLL_NOT_FOUND: 'This specimen is no longer available.',
  DARE_NOT_FOUND: 'This specimen is no longer available.',
};

const upper = (prediction: Prediction) => prediction === 'shatter' ? 'SHATTER' : 'SURVIVE';

export function crowdLine(result: Pick<PollResult, 'prediction' | 'correct' | 'sameGuessPct' | 'totalVotes'>) {
  const verdict = result.correct ? 'you called it!' : 'the storm had other plans.';
  return `${result.sameGuessPct}% guessed ${upper(result.prediction)} — ${verdict}`;
}

/** Lock a free prediction, then watch the 4-second strike replay resolve with the live community split. */
export function SurviveOrShatter({ round: { poll, example }, onReplay, onResolved, children }: {
  round: Round; onReplay?: (() => void) | undefined; onResolved?: (() => void) | undefined; children?: ReactNode;
}) {
  const [prediction, setPrediction] = useState<Prediction>();
  const [replayDone, setReplayDone] = useState(false);
  const [result, setResult] = useState<PollResult>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!prediction) return;
    setReplayDone(false);
    onReplay?.();
    const timer = setTimeout(() => setReplayDone(true), STRIKE_REPLAY_MS);
    return () => clearTimeout(timer);
  }, [prediction]);
  useEffect(() => {
    if (!prediction) return;
    if (example) { setResult(example(prediction)); return; }
    const controller = new AbortController();
    const timeout = setTimeout(() => { controller.abort(); setError('offline'); }, 8_000);
    void votePoll(poll.code, prediction, anonymousId(), controller.signal).then(answer => {
      if (controller.signal.aborted) return;
      clearTimeout(timeout);
      if (answer.kind === 'ok') setResult(answer.data);
      else setError(answer.kind === 'error' ? answer.error : 'offline');
    });
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [prediction, example, poll.code, retry]);

  const resolved = result && replayDone ? result : undefined;
  useEffect(() => { if (resolved) onResolved?.(); }, [resolved]);
  const shattered = resolved?.outcome === 'shatter';
  const replaying = Boolean(prediction && !resolved && !error);
  return <section className={'poll' + (replaying ? ' striking' : shattered ? ' broken' : resolved ? ' survived-state' : ' trembling')}
    aria-label="Survive or shatter">
    {children}
    <p className="poll-odds"><strong>{poll.shatterPercent === null ? '?' : poll.shatterPercent}%</strong> SHATTER</p>
    <GeneBadge gene={poll.gene} />
    {!prediction && <>
      <p className="poll-question">Will it survive the next strike?</p>
      <div className="dare-choices poll-choices">
        <button className="button primary" onClick={() => setPrediction('survive')}>IT SURVIVES</button>
        <button className="button secondary" onClick={() => setPrediction('shatter')}>IT SHATTERS</button>
      </div>
      <p className="subtle">Free guess · nothing to spend · one guess per link</p>
    </>}
    {replaying && <p role="status">Locked in: {upper(prediction!)}. The storm hits…</p>}
    {error && <div role="alert">
      <p>{failures[error] ?? 'Couldn’t reach the storm. Retry with the same guess.'}</p>
      {!failures[error] && <button className="button secondary" onClick={() => { setError(''); setRetry(retry + 1); }}>Retry</button>}
    </div>}
    {resolved && <div aria-live="polite" className="poll-result">
      <h2 className={shattered ? 'danger' : 'survived'}>{shattered ? 'It shattered!' : 'It survived!'}</h2>
      <p className="poll-verdict">{example ? 'Example · ' : ''}{crowdLine(resolved)}</p>
      {!example && <div className="poll-split" role="img"
        aria-label={`${resolved.survivePct}% guessed survive, ${resolved.shatterPct}% guessed shatter`}>
        <span style={{ width: resolved.survivePct + '%' }}>SURVIVE {resolved.survivePct}%</span>
        <span style={{ width: resolved.shatterPct + '%' }}>SHATTER {resolved.shatterPct}%</span>
      </div>}
      {!example && <p className="subtle">{resolved.totalVotes.toLocaleString('en-US')} {resolved.totalVotes === 1 ? 'guess' : 'guesses'} so far</p>}
    </div>}
  </section>;
}

function PlayPoll({ round, another }: { round: Round; another: () => void }) {
  const [done, setDone] = useState(false);
  return <main className="wrap dare">
    <p className="kicker">{round.example && <strong>Example · </strong>}Community guess</p>
    <h1>SURVIVE or SHATTER?</h1>
    <SurviveOrShatter round={round} onResolved={() => setDone(true)}>
      <Specimen poll={round.poll} />
      <h2>{round.poll.plantName}</h2>
    </SurviveOrShatter>
    {done && <div className="result-cta">
      <a className="button primary" href={installLink('dare', round.example ? undefined : round.poll.code)}
        onClick={() => emit('hold_dare', round.poll.code, { event: 'install_from_share' })}>Grow your own in Bloomshock ↗</a>
      <button className="text-button" onClick={another}>Try another specimen</button>
    </div>}
  </main>;
}

export function Dare({ code }: { code: string }) {
  const demo = code === 'demo' || code === 'example';
  const [round, setRound] = useState<Round | null | undefined>(() => demo ? exampleRound(0) : undefined);
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (demo) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => { controller.abort(); setRound(exampleRound(0)); }, 1_500);
    void getPoll(code, controller.signal).then(answer => {
      if (controller.signal.aborted) return;
      clearTimeout(timeout);
      setRound(answer.kind === 'ok' ? { poll: answer.data } : answer.kind === 'error' ? null : exampleRound(0));
    });
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [code, demo]);
  if (round === null) return <NotFound title="Specimen unavailable" />;
  // Keep the preview request ahead of the header's display fonts on a cold connection.
  if (!round) return <main className="wrap dare dare-loading" role="status">Loading the specimen…</main>;
  return <><Header /><PlayPoll key={index} round={round} another={() => {
    setIndex(index + 1);
    setRound(exampleRound(index + 1));
  }} /></>;
}
