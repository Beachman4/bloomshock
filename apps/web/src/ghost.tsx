import { useEffect, useState } from 'react';
import {
  DAILY_STORM, dailyStormReferenceBoard, dailyStormWebDemo, dailyStormWebDemoDay,
  type Board, type SeedKey,
} from '@bloomshock/engine';
import { getDailyGhost, getYesterdayStorm } from './api';
import { today } from './links';
import { BoardView } from './storm-board';

export const ghostSpeed = 2;
const config = DAILY_STORM;
const ghostSeconds = config.stormCount * config.stormSeconds / ghostSpeed;

export interface Opponent {
  name: string;
  score?: number;
}

interface PracticeStorm {
  day: number;
  dayNumber: number;
  seed: SeedKey;
  placement: Board;
  opponent: Opponent;
  source: 'friend' | 'archive' | 'offline' | 'local';
  pending?: boolean;
}

function localStorm(day: number, source: 'offline' | 'local'): PracticeStorm {
  const demo = dailyStormWebDemo(day);
  return { day: demo.day, seed: demo.seed, dayNumber: demo.day, source,
    placement: dailyStormReferenceBoard(), opponent: { name: 'Par Ghost' } };
}

export function usePracticeStorm(day: number, code: string | undefined) {
  const [currentDay] = useState(today);
  const [storm, setStorm] = useState<PracticeStorm | undefined>(() =>
    !code && day < currentDay ? localStorm(day, 'local') : undefined);

  useEffect(() => {
    if (!code && day < currentDay) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timeout = setTimeout(() => {
      controller.abort();
      setStorm(localStorm(currentDay, 'offline'));
    }, 3_000);
    async function load(): Promise<PracticeStorm> {
      let pending = false;
      if (code && !code.startsWith('practice-')) {
        const ghost = await getDailyGhost(code, day, currentDay, signal);
        if (ghost.kind === 'ok') {
          const { name, score, ...archive } = ghost.data;
          return { ...archive, source: 'friend', opponent: { name, score } };
        }
        pending = ghost.kind === 'error' && ghost.error === 'ARCHIVE_PENDING';
      }
      // The link can contain a season number. Only the UTC clock identifies yesterday.
      if (signal.aborted) return localStorm(currentDay, 'offline');
      const answer = await getYesterdayStorm(dailyStormWebDemoDay(currentDay), signal);
      if (answer.kind !== 'ok') return localStorm(currentDay, 'offline');
      const archive = answer.data;
      return { ...archive, dayNumber: archive.dayNumber ?? archive.day, source: 'archive', pending,
        placement: dailyStormReferenceBoard(), opponent: { name: 'Par Ghost' } };
    }
    void load().then(loaded => {
      if (signal.aborted) return;
      clearTimeout(timeout);
      setStorm(loaded);
    });
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [code, currentDay, day]);
  return storm;
}

export function GhostIntro({ storm, start }: { storm: PracticeStorm | undefined; start: (fast: boolean) => void }) {
  return <div className="daily-start">
    <section>
      <p className="kicker">{ghostSeconds}-second push-your-luck storm</p>
      <h2>{storm ? 'Can you beat ' + storm.opponent.name + '?' : 'Daily Storm'}</h2>
      {storm?.pending && <p>Your friend’s storm is still active. Play yesterday’s storm against the Par Ghost.</p>}
      <p>Five storms hit the garden one after another. Before each strike, decide which plants to cash out safely and which ones to risk.</p>
      <ol className="how-to-list">
        <li><strong>Hold (default):</strong> leave a plant in the soil. If it survives the strike, it mutates and its value (✦) climbs. If it shatters, you get 0.</li>
        <li><strong>Harvest:</strong> tap Harvest before the timer runs out to bank that plant’s current ✦ safely.</li>
        <li><strong>Two ways to play:</strong> <em>Start Ghost Dare</em> uses the pre-built board on the right (30s, {config.decisionSeconds / ghostSpeed}s per decision). <em>Start practice</em> gives you {config.placementSeconds}s to place your own plants and storm tools first.</li>
      </ol>
      <div className="button-row">
        <button className="button primary" disabled={!storm} onClick={() => start(true)}>Start Ghost Dare</button>
        <button className="button secondary" disabled={!storm} onClick={() => start(false)}>
          Start practice <span aria-hidden="true">· {config.totalSeconds}s</span>
        </button>
      </div>
      {storm ? <small className="seed-note">
        {storm.source === 'archive' || storm.source === 'friend' ? 'Storm' : 'Demo storm'} #{storm.dayNumber} · {ghostSeconds} seconds
      </small> : <small className="seed-note" role="status">Loading storm…</small>}
    </section>
    {storm && <BoardView board={storm.placement} />}
  </div>;
}
