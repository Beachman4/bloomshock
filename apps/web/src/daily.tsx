import { useEffect, useRef, useState, type PointerEvent } from 'react';
import {
  advanceDailyStorm, CURRENCIES, DAILY_STORM, dailyStormClientView, dailyStormTray,
  decideDailyStorm, EngineError, isFlora, pieceCell, plantAppraisal, resolveStorm, revealDailyStorm, submitDailyStormPlacement,
  updateDailyStormPlacement, WEATHER, type DailyStormAttempt, type StormDecision, type TrayKind, type TrayPlacement, type Wind,
} from '@bloomshock/engine';
import { GhostIntro, ghostSpeed, usePracticeStorm, type Opponent } from './ghost';
import { art, label, pieceArt, reactionLabel } from './art';
import { dailyLink, today } from './links';
import { BoardView, Forecast, windName } from './storm-board';
import { bedName, number, StormEvents, StormResult } from './storm-results';
import { Header, PageMessage } from './ui';

const pieceHelp: Record<TrayKind, string> = {
  flora: '1 bed · grows with each storm.',
  titan: '2×2 beds · 5× trophy value.',
  canopy: 'Shields 1 bed downwind from the storm.',
  copper_reed: 'Pick N/E/S/W to bend lightning into that neighbor.',
  mist_fern: 'Wets neighboring beds at storm start.',
};
const stackOrder: readonly TrayKind[] = ['flora', 'titan', 'canopy', 'mist_fern', 'copper_reed'];
const stackLabels: Record<TrayKind, string> = {
  flora: 'Plant',
  titan: 'Titan',
  canopy: 'Canopy',
  mist_fern: 'Mist Fern',
  copper_reed: 'Reed',
};

const config = DAILY_STORM;
const ms = 1_000;
const tray = dailyStormTray();
const reasons: Record<string, string> = {
  INVALID_CELL: 'Pick a free bed. Titan needs four.',
  INVALID_TITAN: 'Titan needs a clear 2×2 space.',
  MISSING_REDIRECT: 'Pick a direction for the Reed first.',
  PLACEMENT_CLOSED: 'Time’s up. Your beds are locked.',
  DECISION_UNAVAILABLE: 'Too late for that storm.',
};

interface RunState {
  attempt: DailyStormAttempt;
  now: number;
  placements: readonly TrayPlacement[];
  opponent?: Opponent;
}

// Keep engine deadlines, rolls and scoring identical. Only the presentation clock changes.
function runTime(run: RunState) {
  if (!run.opponent) return run.now;
  const start = run.attempt.revealedAtMs;
  const now = start + config.placementSeconds * ms + (Date.now() - start) * ghostSpeed;
  return Math.max(run.now, now);
}

function PracticeRun({ initial, dayNumber, referral, restart }: {
  initial: RunState;
  dayNumber: number;
  referral: string | undefined;
  restart: () => void;
}) {
  const latest = useRef(initial);
  const [run, setRun] = useState(initial);
  const [selected, setSelected] = useState<string | undefined>(() => initial.opponent ? undefined : tray[0]?.id);
  const [redirect, setRedirect] = useState<Wind | undefined>();
  const [error, setError] = useState('');
  const phaseHeading = useRef<HTMLHeadingElement>(null);
  const drag = useRef<{ id: string; pointer: number; x: number; y: number; moved: boolean }>(undefined);
  const suppressClick = useRef<string>(undefined);
  const untimed = !run.opponent;

  function publish(next: RunState) {
    latest.current = next;
    setRun(next);
  }

  useEffect(() => {
    if (!run.opponent) return;
    function tick() {
      const previous = latest.current;
      if (previous.attempt.finishedAtMs !== undefined) return;
      const now = runTime(previous);
      const placementEnd = previous.attempt.revealedAtMs + config.placementSeconds * ms;
      const attempt = previous.attempt.submittedAtMs === undefined && now >= placementEnd
        ? submitDailyStormPlacement(previous.attempt, now) : advanceDailyStorm(previous.attempt, now);
      publish({ ...previous, attempt, now });
    }
    const timer = setInterval(tick, 125);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [Boolean(run.opponent)]);

  const { attempt, now, placements } = run;
  const view = dailyStormClientView(attempt, now);
  const placementEnd = attempt.revealedAtMs + config.placementSeconds * ms;
  const elapsed = Math.max(0, now - placementEnd);
  const index = Math.floor(elapsed / (config.stormSeconds * ms));

  useEffect(() => {
    if (!untimed || view.phase !== 'resolution') return;
    const timer = setTimeout(() => {
      const current = latest.current;
      if (current.attempt.finishedAtMs !== undefined) return;
      const end = current.attempt.revealedAtMs + config.placementSeconds * ms + (index + 1) * config.stormSeconds * ms;
      const nextNow = Math.max(current.now, end);
      publish({ ...current, attempt: advanceDailyStorm(current.attempt, nextNow), now: nextNow });
    }, 2_200);
    return () => clearTimeout(timer);
  }, [untimed, view.phase, index]);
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
    const timestamp = runTime(current);
    try {
      publish({ attempt: updateDailyStormPlacement(current.attempt, next, timestamp), placements: next, now: timestamp });
      setError('');
      return true;
    } catch (cause) {
      setError(cause instanceof EngineError ? reasons[cause.code] ?? cause.message : 'That piece won’t fit there.');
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
    if (occupant) {
      const at = placements.find(entry => entry.cell === pieceCell(occupant));
      if (at) {
        select(at.pieceId === selected ? undefined : at.pieceId);
        return;
      }
    }
    if (!selected) {
      setError('Pick a piece first.');
      return;
    }
    place(selected, cell, redirect);
  }

  function place(id: string, cell: number, direction: Wind | undefined) {
    const wasPlaced = latest.current.placements.some(entry => entry.pieceId === id);
    const next = latest.current.placements.filter(entry => entry.pieceId !== id);
    const entry = { pieceId: id, cell, ...(direction ? { redirect: direction } : {}) };
    const updated = [...next, entry];
    if (edit(updated)) {
      if (wasPlaced) {
        select(undefined);
      } else {
        const kind = tray.find(piece => piece.id === id)?.kind;
        const placedIds = new Set(updated.map(item => item.pieceId));
        const sameKindNext = tray.find(piece => piece.kind === kind && !placedIds.has(piece.id))?.id;
        select(sameKindNext);
      }
    }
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
    const timestamp = runTime(current);
    try {
      publish({ ...current, attempt: decideDailyStorm(current.attempt, cell, choice, timestamp), now: timestamp });
      setError('');
    } catch (cause) {
      setError(cause instanceof EngineError ? reasons[cause.code] ?? cause.message : 'You can’t do that right now.');
    }
  }

  function decideAll(choice: StormDecision) {
    const current = latest.current;
    const timestamp = runTime(current);
    try {
      let nextAttempt = current.attempt;
      for (const piece of view.board.pieces.filter(isFlora)) {
        if (!piece.plant.terminal) nextAttempt = decideDailyStorm(nextAttempt, pieceCell(piece), choice, timestamp);
      }
      publish({ ...current, attempt: nextAttempt, now: timestamp });
      setError('');
    } catch (cause) {
      setError(cause instanceof EngineError ? reasons[cause.code] ?? cause.message : 'You can’t do that right now.');
    }
  }

  function startStorms() {
    const current = latest.current;
    const nextNow = Math.max(current.now, current.attempt.revealedAtMs + config.placementSeconds * ms);
    const submitted = current.attempt.submittedAtMs === undefined
      ? submitDailyStormPlacement(current.attempt, nextNow) : advanceDailyStorm(current.attempt, nextNow);
    publish({ ...current, attempt: submitted, now: nextNow });
    setError('');
  }

  function runCurrentStorm() {
    const current = latest.current;
    const decisionEnd = current.attempt.revealedAtMs + config.placementSeconds * ms + index * config.stormSeconds * ms + config.decisionSeconds * ms;
    const nextNow = Math.max(current.now, decisionEnd);
    publish({ ...current, attempt: advanceDailyStorm(current.attempt, nextNow), now: nextNow });
    setError('');
  }

  if (view.phase === 'complete') return <StormResult attempt={attempt} dayNumber={dayNumber} referral={referral}
    opponent={run.opponent} restart={restart} />;
  const remaining = placing ? placementEnd - now : deciding ? view.remainingDecisionMs
    : config.stormSeconds * ms - elapsed % (config.stormSeconds * ms);
  const live = view.board.pieces.filter(isFlora);
  const resolved = view.storms[index];
  const threats = new Map(view.threats.map(threat => [threat.cell, threat]));
  const simulatedNext = deciding && view.forecast[index]
    ? resolveStorm(view.board, view.forecast[index]!, { nowMs: 0, fixedWeight: true, decideShatter: () => false })
    : undefined;
  const nextAppraisals = new Map(
    (simulatedNext?.board.pieces.filter(isFlora) ?? []).map(piece => [pieceCell(piece), plantAppraisal(piece.plant)]),
  );
  const maxRisk = Math.max(0, ...view.threats.map(threat => threat.glassShell ? 0 : threat.shatterPercent));
  const placedIds = new Set(placements.map(entry => entry.pieceId));

  return <div className={'gameplay ' + view.phase}>
    <div className="phase-bar">
      <div><h2 ref={phaseHeading} tabIndex={-1}>{placing ? 'Place your plants' :
        'Storm ' + (index + 1) + ' · ' + (activeWeather ? label(activeWeather) : '')}</h2>
        <p>{placing ? 'Pick a piece, then tap or drag onto a bed.' : deciding ? (maxRisk === 0 ? 'All beds are safe this storm' : 'Plants hold unless you harvest') : 'Storm hitting…'}</p></div>
      {untimed
        ? <span className="pace-badge">{view.phase === 'resolution' ? 'Striking' : 'Your pace'}</span>
        : <span role="timer" aria-label={placing ? 'Placement time' : deciding ? 'Decision time' : 'Storm time left'}>
          {Math.ceil(remaining / ms / (run.opponent ? ghostSpeed : 1))}<small>s</small>
        </span>}
    </div>
    <div className="play-surface">
      <BoardView board={view.board} selected={placing ? selectedPlacement?.cell : undefined} choose={placing ? chooseCell : undefined} />
      <Forecast forecast={view.forecast} attempt={attempt} {...(placing ? {} : { current: index })} />
    </div>
    {placing && <section className="placement-tools" aria-label="Placement controls">
      <div className="tray tray-stacks" aria-label="Your plants">
        {stackOrder.map(kind => {
          const items = tray.filter(piece => piece.kind === kind);
          const nextPiece = items.find(piece => !placedIds.has(piece.id));
          const remainingCount = items.length - items.filter(piece => placedIds.has(piece.id)).length;
          const isSelected = Boolean(selectedKind === kind && selected && !placedIds.has(selected));
          const empty = remainingCount === 0;
          const pieceId = nextPiece?.id ?? items[0]!.id;
          return <button key={kind} className={empty ? 'placed' : undefined} disabled={empty} aria-pressed={isSelected}
            aria-label={`${stackLabels[kind]}, ${remainingCount} left`} title={`${stackLabels[kind]}: ${pieceHelp[kind]}`}
            onPointerDown={event => { if (nextPiece) startDrag(event, nextPiece.id); }} onPointerMove={moveDrag}
            onPointerUp={event => endDrag(event, true)} onPointerCancel={event => endDrag(event, false)}
            onLostPointerCapture={event => endDrag(event, false)}
            onClick={event => {
              if (event.detail > 0 && suppressClick.current === pieceId) {
                suppressClick.current = undefined;
                return;
              }
              if (nextPiece) select(isSelected ? undefined : nextPiece.id);
            }}>
            <span className="stack-count">×{remainingCount}</span>
            <img src={art(pieceArt[kind])} alt="" />
            <span className="stack-name">{stackLabels[kind]}</span>
          </button>;
        })}
      </div>
      <div className="placement-actions">
        {selectedKind ? <span className="piece-help"><strong>{stackLabels[selectedKind]}:</strong> {pieceHelp[selectedKind]}</span>
          : <span className="subtle">Tap a plant or tool above, then tap a bed (or tap a placed piece to remove it).</span>}
        {selectedKind === 'copper_reed' && <div className="redirect" role="group" aria-label="Reed direction">
          {WEATHER.winds.map(wind => <button key={wind} aria-pressed={redirect === wind} aria-label={'Point ' + windName[wind]}
            onClick={() => chooseWind(wind)}>{wind}</button>)}
        </div>}
        {selectedPlacement && <button className="text-button" onClick={() => {
          if (edit(latest.current.placements.filter(entry => entry.pieceId !== selected))) select(undefined);
        }}>Remove</button>}
        {untimed && <button className="button primary compact-action" disabled={placements.length === 0} onClick={startStorms}>
          Start storms
        </button>}
      </div>
    </section>}
    {deciding && <section className="decision-section" aria-label="Harvest or hold">
      <div className="decision-toolbar">
        {live.length > 1 && <div className="bulk-decisions">
          <button className="text-button" onClick={() => decideAll('harvest')}>Harvest all</button>
          <button className="text-button" onClick={() => decideAll('hold')}>Hold all</button>
        </div>}
        {untimed && <button className="button primary compact-action" onClick={runCurrentStorm}>
          {maxRisk === 0 ? `Run Storm ${index + 1} (All safe)` : `Run Storm ${index + 1}`}
        </button>}
      </div>
      <div className="decision-grid">
        {live.length === 0 && <p>No plants left to harvest.</p>}
        {live.map(piece => {
          const cell = pieceCell(piece);
          const threat = threats.get(cell);
          const reaction = threat?.reaction.id;
          const shatter = threat ? (threat.glassShell ? 0 : threat.shatterPercent) : 0;
          const value = number(plantAppraisal(piece.plant));
          const nextValue = number(nextAppraisals.get(cell) ?? plantAppraisal(piece.plant));
          const oddsLabel = !threat ? 'Safe' : shatter === 0 ? (threat.glassShell ? 'Shell' : 'Safe') : `${100 - shatter}% → ${nextValue} ${CURRENCIES.appraisal.glyph}`;
          return <div key={cell} className="decision-cell" role="group" aria-label={bedName(cell)}>
            <div>
              <strong>{bedName(cell)}</strong>
              <span className="decision-value">{value} {CURRENCIES.appraisal.glyph}</span>
              <span className={shatter > 0 ? 'danger' : 'safe-tag'}>{shatter > 0 ? `${shatter}% risk` : 'Safe'}</span>
            </div>
            <small>{threat ? `${shatter === 0 ? `Hold → ${nextValue} ${CURRENCIES.appraisal.glyph}` : oddsLabel}${reaction ? ' · ' + reactionLabel(reaction) : ''}` : 'Safe this storm'}</small>
            <div className="decision-buttons">
              {(['harvest', 'hold'] as const).map(choice => <button key={choice} aria-pressed={view.pending[cell] === choice}
                onClick={() => decide(cell, choice)}>{label(choice)}</button>)}
            </div>
          </div>;
        })}
      </div>
    </section>}
    {view.phase === 'resolution' && resolved && <section aria-label="Storm results"><StormEvents storm={resolved} /></section>}
    <p className="error placement-error" role="alert">{error}</p>
  </div>;
}

export function Daily({ day, code }: { day: number; code: string | undefined }) {
  const currentDay = today();
  if (!Number.isSafeInteger(day) || day < (code ? 1 : 2) || day > currentDay) return <PageMessage title="Storm unavailable">
    <p>{day > currentDay ? 'That storm hasn’t hit yet.' : 'This link doesn’t lead to a storm.'}</p>
    <a className="button primary" href={dailyLink()}>Play practice</a>
  </PageMessage>;
  return <DailyPractice key={day} day={day} code={code} />;
}

function DailyPractice({ day, code }: { day: number; code: string | undefined }) {
  const [initial, setInitial] = useState<RunState>();
  const storm = usePracticeStorm(day, code);
  const practiceLabel = storm?.source === 'offline' ? 'Practice · Offline demo storm'
    : storm?.source === 'local' ? 'Practice · Demo storm' : storm?.source === 'friend' ? 'Practice · Archived storm'
    : 'Practice · Yesterday’s storm';

  function start(fast: boolean) {
    if (!storm) return;
    const now = Date.now();
    const { attempt } = revealDailyStorm('practice', storm.day, storm.seed, now);
    if (!fast) return setInitial({ attempt, placements: [], now });
    const decisionStart = now + config.placementSeconds * ms;
    const placed = { ...attempt, board: storm.placement, placement: storm.placement };
    setInitial({ attempt: submitDailyStormPlacement(placed, decisionStart), now: decisionStart,
      placements: [], opponent: storm.opponent });
  }

  return <><Header /><main className={'wrap daily ' + (initial ? 'daily-active' : 'daily-intro')}>
    <div className="daily-heading">
      <h1>Daily Storm</h1>
      <p className="practice-label">{practiceLabel}</p>
    </div>
    {initial && storm ? <PracticeRun initial={initial} dayNumber={storm.dayNumber} referral={code} restart={() => setInitial(undefined)} />
      : <GhostIntro storm={storm} start={start} />}
  </main></>;
}
