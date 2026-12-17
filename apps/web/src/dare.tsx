import { useEffect, useRef, useState } from 'react';
import {
  applyStrike, dailyStormBoard, isFlora, planStrike, plantAppraisal, spendableSuncoins,
  type Plant, type StormDecision,
} from '@bloomshock/engine';
import { chooseDare, getDare, type DarePreview, type DareResult } from './api';
import { label, specimenArt } from './art';
import { installLink } from './links';
import { anonymousId, emit } from './telemetry';
import { Arch, Header, NotFound } from './ui';

const coins = (plant: Plant) =>
  spendableSuncoins(plant.baseValue, plant.strikes.length, plant.goodReactions, plant.weightGrams);

interface Round {
  preview: DarePreview;
  example?: (choice: StormDecision) => DareResult;
}

function exampleRound(index: number): Round {
  const base = dailyStormBoard([{ pieceId: 'flora-1', cell: 0 }]).pieces.find(isFlora)!.plant;
  const strikes = index % 2 ? ['rain', 'lightning'] as const : ['rain', 'lightning', 'blood_moon'] as const;
  const plant = strikes.reduce((current, weather) =>
    applyStrike(current, planStrike(current, weather, 0)!, { nowMs: 0, failed: false, fixedWeight: true }).plant, base);
  const plan = planStrike(plant, 'frost', 0)!;
  const bankSuncoins = coins(plant);
  const artId = index % 2 ? 'red_maw' : 'stormvein_orchid';
  return {
    preview: { code: 'demo', artId, plantName: index % 2 ? 'Red Maw' : 'Stormvein Orchid',
      bankSuncoins, appraisal: plantAppraisal(plant), weather: plan.weather,
      shatterPercent: Math.round(plan.shatterProbability * 100) },
    example(choice) {
      const strike = applyStrike(plant, plan, { nowMs: 0, failed: Math.random() < plan.shatterProbability });
      const shattered = strike.outcome === 'shattered';
      const netSuncoins = shattered ? strike.defenderSuncoins : coins(strike.plant);
      return { outcome: shattered ? 'shattered' : 'accepted', netSuncoins,
        choiceSuncoins: choice === 'hold' ? netSuncoins : bankSuncoins };
    },
  };
}

function Specimen({ preview }: { preview: DarePreview }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  return <Arch className="dare-plant">
    <div className="plate-orbit" aria-hidden="true" />
    <canvas ref={canvas} width="640" height="640" aria-hidden="true" />
    <img src={specimenArt(preview.artId)} alt="" fetchPriority="high" onLoad={event => {
      const ctx = canvas.current?.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(event.currentTarget, 0, 0, 640, 640);
      event.currentTarget.hidden = true;
    }} />
  </Arch>;
}

const failures: Record<string, string> = {
  OWN_DARE: 'This is your dare. Send it to a friend to play.',
  DARE_ALREADY_PLAYED: 'Your first choice is final. You’ve already played this dare.',
  DARE_NOT_FOUND: 'This dare is no longer available.',
};

function PlayDare({ round: { preview, example }, another }: { round: Round; another: () => void }) {
  const [deadline, setDeadline] = useState(() => Date.now() + 5_000);
  const [seconds, setSeconds] = useState(5);
  const [choice, setChoice] = useState<StormDecision>();
  const [result, setResult] = useState<DareResult>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const pending = Boolean(choice && !result && !error);
  useEffect(() => {
    if (choice) return;
    function tick() { setSeconds(Math.max(0, Math.ceil((deadline - Date.now()) / 1000))); }
    const timer = setInterval(tick, 200);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [deadline, choice]);

  useEffect(() => {
    if (!choice) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
      setError('offline');
    }, 5_000);
    const beat = setTimeout(async () => {
      if (example) {
        clearTimeout(timeout);
        setResult(example(choice));
        return;
      }
      const answer = await chooseDare(preview.code, choice, anonymousId(), controller.signal);
      if (controller.signal.aborted) return;
      clearTimeout(timeout);
      if (answer.kind === 'ok') setResult(answer.data);
      else setError(answer.kind === 'error' ? answer.error : 'offline');
    }, 700);
    return () => { clearTimeout(beat); clearTimeout(timeout); controller.abort(); };
  }, [choice, example, preview.code, retry]);

  function commit(pick: StormDecision) {
    if (Date.now() >= deadline) return setSeconds(0);
    setChoice(pick);
  }
  const crowd = result?.crowd;
  const held = crowd && Math.round(100 * crowd.heldCount / (crowd.heldCount + crowd.cashedCount));
  const shattered = result?.outcome === 'shattered';
  return <main className={'wrap dare' + (pending ? ' heartbeat' : shattered ? ' broken' : '')}>
    <p className="kicker">{example && <strong>Example · </strong>}10-second dare · {label(preview.weather)}</p>
    <h1>Hold or cash out?</h1>
    <Specimen preview={preview} />
    <h2>{preview.plantName}</h2>
    <dl className="measurements">
      <div><dt>Value</dt><dd>{preview.appraisal.toLocaleString('en-US')} ✦</dd></div>
      <div><dt>Shatter risk</dt><dd className="danger">{preview.shatterPercent}%</dd></div>
    </dl>
    {!choice && (seconds ? <>
      <p>Cash out for {preview.bankSuncoins} ☀ or risk one more strike?</p>
      <div className="dare-choices">
        <button className="button primary" onClick={() => commit('harvest')}>CASH OUT</button>
        <button className="button secondary" onClick={() => commit('hold')}>HOLD</button>
      </div>
      <p role="timer" aria-label="Time to choose">{seconds}s</p>
    </> : <>
      <p role="status">Time’s up. No vote cast.</p>
      <button className="button primary" onClick={() => { setDeadline(Date.now() + 5_000); setSeconds(5); }}>Try again</button>
    </>)}
    {pending && <p role="status">{choice === 'hold' ? 'You held.' : 'You cashed out.'} Waiting for the strike…</p>}
    {error && <div role="alert">
      <p>{failures[error] ?? 'Couldn’t reveal the strike. Retry with the same choice.'}</p>
      {!failures[error] && <button className="button secondary" onClick={() => { setError(''); setRetry(retry + 1); }}>Retry</button>}
    </div>}
    {result && <section aria-live="polite">
      <h2 className={shattered ? 'danger' : 'survived'}>{shattered ? 'It shattered!' : 'It survived!'}</h2>
      <p>{example ? 'Example hold' : 'Your friend held'} · {result.netSuncoins} ☀</p>
      <p>You {choice === 'hold' ? 'held' : 'cashed out'} · {result.choiceSuncoins} ☀</p>
      {held !== undefined && <p className="subtle">Crowd · {held}% held · {100 - held}% cashed out</p>}
    </section>}
    {(result || error) && <div className="result-cta">
      <a className="button primary" href={installLink('dare', example ? undefined : preview.code)}
        onClick={() => emit('hold_dare', preview.code, { event: 'install_from_share' })}>Get Bloomshock ↗</a>
      <button className="text-button" onClick={another}>Try another dare</button>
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
    const timeout = setTimeout(() => { controller.abort(); setRound(exampleRound(0)); }, 1_000);
    void getDare(code, controller.signal).then(answer => {
      if (controller.signal.aborted) return;
      clearTimeout(timeout);
      setRound(answer.kind === 'ok' ? { preview: answer.data } : answer.kind === 'error' ? null : exampleRound(0));
    });
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [code, demo]);
  if (round === null) return <NotFound title="Dare unavailable" />;
  // Keep the preview request ahead of the header's display fonts on a cold connection.
  if (!round) return <main className="wrap dare dare-loading" role="status">Loading the dare…</main>;
  return <><Header /><PlayDare key={index} round={round} another={() => {
    setIndex(index + 1);
    setRound(exampleRound(index + 1));
  }} /></>;
}
