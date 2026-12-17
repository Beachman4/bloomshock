import { useEffect, useRef, useState, type PointerEvent } from 'react';
import {
  advanceDailyStorm, DAILY_STORM, dailyStormClientView, dailyStormTray, dailyStormWebDemo, dailyStormWebDemoDay,
  decideDailyStorm, EngineError, isFlora, pieceCell, revealDailyStorm, submitDailyStormPlacement,
  updateDailyStormPlacement, WEATHER, type DailyStormAttempt, type SeedKey, type StormDecision, type TrayPlacement, type Wind,
} from '@bloomshock/engine';
import { getYesterdayStorm } from './api';
import { art, label, pieceArt, pieceLabel, reactionLabel } from './art';
import { dailyLink, today } from './links';
import { BoardView, Forecast, windName } from './storm-board';
import { bedName, StormEvents, StormResult } from './storm-results';
import { Header, PageMessage, PlantPlate } from './ui';

const config = DAILY_STORM;
const ms = 1_000;
const archiveWaitMs = 3_000;
const tray = dailyStormTray();
const reasons: Record<string, string> = {
  INVALID_CELL: 'Choose a free bed. Titan needs four free cells.',
  INVALID_TITAN: 'Titan needs a clear 2×2 space.',
  MISSING_REDIRECT: 'Choose a Reed redirect first.',
  PLACEMENT_CLOSED: 'Placement has closed.',
  DECISION_UNAVAILABLE: 'That decision window has closed.',
};

interface RunState {
  attempt: DailyStormAttempt;
  now: number;
  placements: readonly TrayPlacement[];
}

function PracticeRun({ initial, dayNumber, referral, restart }: {
  initial: RunState;
  dayNumber: number;
  referral: string | undefined;
  restart: () => void;
}) {
  const latest = useRef(initial);
  const [run, setRun] = useState(initial);
  const [selected, setSelected] = useState<string>();
  const [redirect, setRedirect] = useState<Wind>();
  const [error, setError] = useState('');
  const phaseHeading = useRef<HTMLHeadingElement>(null);
  const drag = useRef<{ id: string; pointer: number; x: number; y: number; moved: boolean }>(undefined);
  const suppressClick = useRef<string>(undefined);

  function publish(next: RunState) {
    latest.current = next;
    setRun(next);
  }

  useEffect(() => {
    function tick() {
      const previous = latest.current;
      if (previous.attempt.finishedAtMs !== undefined) return;
      const now = Math.max(Date.now(), previous.now);
      const placementEnd = previous.attempt.revealedAtMs + config.placementSeconds * ms;
      const attempt = previous.attempt.submittedAtMs === undefined && now >= placementEnd
        ? submitDailyStormPlacement(previous.attempt, now) : advanceDailyStorm(previous.attempt, now);
      publish({ ...previous, attempt, now });
    }
    const timer = setInterval(tick, 125);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, []);

  const { attempt, now, placements } = run;
  const view = dailyStormClientView(attempt, now);
  const placementEnd = attempt.revealedAtMs + config.placementSeconds * ms;
  const elapsed = Math.max(0, now - placementEnd);
  const index = Math.floor(elapsed / (config.stormSeconds * ms));
  const selectedPlacement = placements.find(entry => entry.pieceId === selected);
  const selectedKind = tray.find(piece => piece.id === selected)?.kind;
  const placing = view.phase === 'placement';
  const deciding = view.phase === 'decision';
  const activeWeather = view.forecast[index]?.weather;

  useEffect(() => {
    if (view.phase === 'decision' || view.phase === 'resolution') phaseHeading.current?.focus();
  }, [index, view.phase]);

  function edit(next: readonly TrayPlacement[]) {
    const current = latest.current;
    const timestamp = Math.max(Date.now(), current.now);
    try {
      publish({ attempt: updateDailyStormPlacement(current.attempt, next, timestamp), placements: next, now: timestamp });
      setError('');
      return true;
    } catch (cause) {
      setError(cause instanceof EngineError ? reasons[cause.code] ?? cause.message : 'This piece cannot be placed here.');
      return false;
    }
  }

  function select(id: string | undefined) {
    setSelected(id);
    setRedirect(latest.current.placements.find(entry => entry.pieceId === id)?.redirect);
    setError('');
  }

  function chooseCell(cell: number) {
    const occupant = attempt.board.pieces.find(piece => isFlora(piece) ? piece.cells.includes(cell) : piece.cell === cell);
    if (!selected) {
      const at = occupant && placements.find(entry => entry.cell === pieceCell(occupant));
      if (at) select(at.pieceId);
      else setError('Choose a tray piece first.');
      return;
    }
    if (occupant && pieceCell(occupant) === selectedPlacement?.cell && cell === selectedPlacement.cell) {
      select(undefined);
      return;
    }
    place(selected, cell, redirect);
  }

  function place(id: string, cell: number, direction: Wind | undefined) {
    const next = latest.current.placements.filter(entry => entry.pieceId !== id);
    const entry = { pieceId: id, cell, ...(direction ? { redirect: direction } : {}) };
    if (edit([...next, entry])) select(undefined);
  }

  function startDrag(event: PointerEvent<HTMLButtonElement>, id: string) {
    if (event.button !== 0 || !event.isPrimary) return;
    suppressClick.current = undefined;
    drag.current = { id, pointer: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveDrag(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId || current.moved ||
        Math.hypot(event.clientX - current.x, event.clientY - current.y) < 8) return;
    current.moved = true;
    if (selected !== current.id) select(current.id);
  }

  function endDrag(event: PointerEvent<HTMLButtonElement>, dropped: boolean) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    drag.current = undefined;
    if (!dropped || !current.moved) return;
    suppressClick.current = current.id;
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLButtonElement>('[data-bed]');
    if (!target?.dataset.bed) return;
    const direction = selected === current.id ? redirect : latest.current.placements.find(entry => entry.pieceId === current.id)?.redirect;
    place(current.id, Number(target.dataset.bed), direction);
  }

  function chooseWind(wind: Wind) {
    setRedirect(wind);
    setError('');
    if (selectedPlacement) edit(latest.current.placements.map(entry =>
      entry.pieceId === selected ? { ...entry, redirect: wind } : entry));
  }

  function decide(cell: number, choice: StormDecision) {
    const current = latest.current;
    const timestamp = Math.max(Date.now(), current.now);
    try {
      publish({ ...current, attempt: decideDailyStorm(current.attempt, cell, choice, timestamp), now: timestamp });
      setError('');
    } catch (cause) {
      setError(cause instanceof EngineError ? reasons[cause.code] ?? cause.message : 'That decision is unavailable.');
    }
  }

  if (view.phase === 'complete') return <StormResult attempt={attempt} dayNumber={dayNumber} referral={referral} restart={restart} />;
  const remaining = placing ? placementEnd - now : deciding ? view.remainingDecisionMs
    : config.stormSeconds * ms - elapsed % (config.stormSeconds * ms);
  const live = view.board.pieces.filter(isFlora);
  const resolved = view.storms[index];
  const threats = new Map(view.threats.map(threat => [threat.cell, threat]));

  return <div className={'gameplay ' + view.phase}>
    <div className="phase-bar">
      <div><h2 ref={phaseHeading} tabIndex={-1}>{placing ? 'Place your specimens' :
        'Storm ' + (index + 1) + ' · ' + (activeWeather ? label(activeWeather) : '')}</h2>
        <p>{placing ? 'Select a piece, then a bed.' : deciding ? 'No choice = Hold' : 'Storm resolving'}</p></div>
      <span role="timer" aria-label={placing ? 'Placement time' : deciding ? 'Decision time' : 'Resolution time'}>
        {Math.ceil(remaining / ms)}<small>s</small>
      </span>
    </div>
    <div className="play-surface">
      <BoardView board={view.board} selected={placing ? selectedPlacement?.cell : undefined} choose={placing ? chooseCell : undefined} />
      <Forecast forecast={view.forecast} attempt={attempt} {...(placing ? {} : { current: index })} />
    </div>
    {placing && <section className="placement-tools" aria-label="Placement controls">
      <div className="tray" aria-label="Specimen tray">
        {tray.map(piece => {
          const used = placements.some(entry => entry.pieceId === piece.id);
          const name = pieceLabel[piece.kind] + ' ' + piece.id.split('-').at(-1);
          return <button key={piece.id} className={used ? 'placed' : undefined} aria-pressed={selected === piece.id}
            aria-label={name + (used ? ', on board' : '')} title={name}
            onPointerDown={event => startDrag(event, piece.id)} onPointerMove={moveDrag}
            onPointerUp={event => endDrag(event, true)} onPointerCancel={event => endDrag(event, false)}
            onLostPointerCapture={event => endDrag(event, false)}
            onClick={event => {
              if (event.detail > 0 && suppressClick.current === piece.id) {
                suppressClick.current = undefined;
                return;
              }
              select(piece.id === selected ? undefined : piece.id);
            }}>
            <img src={art(pieceArt[piece.kind])} alt="" />
            <span>{piece.kind === 'titan' ? '2×2' : piece.id.split('-').at(-1)}</span>
          </button>;
        })}
      </div>
      <div className="placement-actions">
        {selectedKind && <span>{pieceLabel[selectedKind]}</span>}
        {selectedKind === 'copper_reed' && <div className="redirect" role="group" aria-label="Reed redirect">
          {WEATHER.winds.map(wind => <button key={wind} aria-pressed={redirect === wind} aria-label={'Redirect ' + windName[wind]}
            onClick={() => chooseWind(wind)}>{wind}</button>)}
        </div>}
        {selectedPlacement && <button className="text-button" onClick={() => {
          if (edit(latest.current.placements.filter(entry => entry.pieceId !== selected))) select(undefined);
        }}>Remove</button>}
      </div>
    </section>}
    {deciding && <section className="decision-grid" aria-label="Harvest or hold">
      {live.length === 0 && <p>No live beds to decide.</p>}
      {live.map(piece => {
        const cell = pieceCell(piece);
        const threat = threats.get(cell);
        const reaction = threat?.reaction.id;
        return <div key={cell} className="decision-cell" role="group" aria-label={bedName(cell)}>
          <div><strong>{bedName(cell)}</strong> <span className={threat?.shatterPercent ? 'danger' : 'subtle'}>{threat?.shatterPercent ?? 0}%</span></div>
          <small>{reaction ? reactionLabel(reaction) : threat ? 'No reaction' : 'No strike'}</small>
          <div className="decision-buttons">
            {(['harvest', 'hold'] as const).map(choice => <button key={choice} aria-pressed={view.pending[cell] === choice}
              onClick={() => decide(cell, choice)}>{label(choice)}</button>)}
          </div>
        </div>;
      })}
    </section>}
    {view.phase === 'resolution' && resolved && <section aria-label="Storm resolution"><StormEvents storm={resolved} /></section>}
    <p className="error placement-error" role="alert">{error}</p>
  </div>;
}

export function Daily({ day, code }: { day: number; code: string | undefined }) {
  const currentDay = today();
  if (!Number.isSafeInteger(day) || day < 2 || day > currentDay) return <PageMessage title="Storm unavailable">
    <p>{day > currentDay ? 'That UTC day has not arrived yet.' : 'This link does not name a playable UTC day.'}</p>
    <a className="button primary" href={dailyLink()}>Open today’s practice</a>
  </PageMessage>;
  return <DailyPractice key={day} day={day} code={code} fetchArchive={day === currentDay} />;
}

interface PracticeStorm {
  day: number;
  seed: SeedKey;
  dayNumber: number;
  source: 'archive' | 'offline' | 'local';
}

function localStorm(day: number, source: 'offline' | 'local'): PracticeStorm {
  const demo = dailyStormWebDemo(day);
  return { day: demo.day, seed: demo.seed, dayNumber: demo.day, source };
}

function DailyPractice({ day, code, fetchArchive }: { day: number; code: string | undefined; fetchArchive: boolean }) {
  const [initial, setInitial] = useState<RunState>();
  const [loadArchive] = useState(fetchArchive);
  const [storm, setStorm] = useState<PracticeStorm | undefined>(() => loadArchive ? undefined : localStorm(day, 'local'));
  useEffect(() => {
    if (!loadArchive) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
      setStorm(localStorm(day, 'offline'));
    }, archiveWaitMs);
    void getYesterdayStorm(dailyStormWebDemoDay(day), controller.signal).then(answer => {
      if (controller.signal.aborted) return;
      clearTimeout(timeout);
      if (answer.kind === 'ok') {
        const archived = answer.data;
        setStorm({ ...archived, dayNumber: archived.dayNumber ?? archived.day, source: 'archive' });
      } else setStorm(localStorm(day, 'offline'));
    });
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [day, loadArchive]);

  const practiceLabel = storm?.source === 'offline' ? 'Unranked Practice (Offline Demo Seed)'
    : storm?.source === 'local' ? 'Unranked Practice (Local Demo Seed)' : "Unranked Practice (Yesterday's Seed)";

  return <><Header /><main className={'wrap daily ' + (initial ? 'daily-active' : 'daily-intro')}>
    <div className="daily-heading">
      <h1>Daily Storm</h1>
      <p className="practice-label">{practiceLabel}</p>
    </div>
    {initial && storm ? <PracticeRun initial={initial} dayNumber={storm.dayNumber} referral={code} restart={() => setInitial(undefined)} />
      : <div className="daily-start">
        <section>
          <h2>Same storm. Same odds. Same luck.</h2>
          <p>Build a layout in {config.placementSeconds} seconds. Then choose when to harvest through {config.stormCount} storms.</p>
          <p className="subtle">Your decisions set the score. The weather decides what survives.</p>
          <button className="button primary" disabled={!storm} onClick={() => {
            if (!storm) return;
            const now = Date.now();
            const { attempt } = revealDailyStorm('practice', storm.day, storm.seed, now);
            setInitial({ attempt, placements: [], now });
          }}>Start practice <span aria-hidden="true">↗</span></button>
          {storm ? <small className="seed-note">
            {storm.source === 'archive' ? 'Archived storm' : 'Demo storm'} #{storm.dayNumber} · {config.totalSeconds} seconds
          </small> : <small className="seed-note" role="status">Loading yesterday’s storm…</small>}
        </section>
        <PlantPlate species="starfruit_titan" caption="Starfruit Titan · 2×2 footprint" />
      </div>}
  </main></>;
}
