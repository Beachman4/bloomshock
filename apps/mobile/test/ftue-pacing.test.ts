import { isFlora, plantAppraisal, RAID } from '@bloomshock/engine';
import { describe, expect, it } from 'vitest';
import { strikeFeedback } from '../src/conservatory/view';
import { recordTutorialStep } from '../src/ftue/telemetry';
import { tutorialRaidView, type FtueAction } from '../src/game/ftue';
import { applyLocalAction, createLocalGarden, tickLocalGarden, type GardenAction } from '../src/game/local-garden';
import { loadDemo, saveDemo } from '../src/game/persistence';
import { memoryStorage } from '../src/platform/storage';

describe('FTUE after process restart', () => {
  it.each(['hold', 'harvest', 'timeout'] as const)('resumes every checkpoint and grants each reward once (%s)', path => {
    let now = 1_800_000_000_000;
    let ids = 0;
    const deps = { now: () => now, random: () => 0.25, id: () => 'test-' + ++ids };
    const storage = memoryStorage();
    let garden = createLocalGarden(deps);
    const restart = () => {
      saveDemo(storage, garden);
      const restored = loadDemo(storage);
      expect(restored).toEqual(garden);
      garden = tickLocalGarden(restored!, now, null);
    };
    const action = (input: GardenAction) => { restart(); garden = applyLocalAction(garden, input, deps); };
    const beat = (input: FtueAction) => action({ type: 'ftue', action: input });
    beat({ kind: 'plant' });
    beat({ kind: 'first_storm' });
    beat({ kind: 'lightning' });
    expect(garden.offline.board.pieces.filter(isFlora)[1]?.plant.strikes).toEqual(['rain', 'lightning']);
    const feedback = strikeFeedback(garden.events.at(-1)!.events, 'tutorial');
    expect(feedback.arc).toEqual({ fromCell: 0, toCell: 1 });
    expect(feedback.pops[0]).toMatchObject({ cell: 0, tone: 'gold' });
    expect(plantAppraisal(garden.offline.board.pieces.filter(isFlora)[0]!.plant)).toBe(125_235);
    beat({ kind: 'blood_moon' });
    expect(garden.ftue.deadlineMs).toBe(now + 10_000);
    if (path === 'timeout') { now += 10_000; restart(); expect(garden.ftue.choice).toBe('hold'); }
    else beat({ kind: 'siren_choice', choice: path });
    if (path === 'harvest') {
      expect(garden.suncoins).toBe(500);
      expect(garden.ftue.step).toBe('what_if');
      now += 7_999;
      restart();
      expect(garden.ftue.step).toBe('what_if');
      now++;
      restart();
    } else {
      beat({ kind: 'aurora' });
      const plant = garden.offline.board.pieces.filter(isFlora)[0]!.plant;
      expect(plant.goodReactions).toBe(3);
      expect(plantAppraisal(plant)).toBe(1_627_972);
      beat({ kind: 'harvest' });
    }
    expect(garden.suncoins).toBe(500);
    expect(garden.trophies).toMatchObject([{ appraisal: 1_627_972, heirloom: true }]);
    expect(() => beat({ kind: 'harvest' })).toThrow();
    beat({ kind: 'north_wing' });
    expect(garden.unlockedBeds).toBe(4);
    beat({ kind: 'start_raid' });
    expect(garden.ftue.deadlineMs).toBe(now + RAID.miniGameSeconds * 1_000);
    restart();
    expect(tutorialRaidView(garden)?.vines).toHaveLength(6);
    now += RAID.miniGameSeconds * 1_000;
    restart();
    expect(garden.suncoins).toBe(600);
    expect(() => beat({ kind: 'claim_consignment' })).toThrow();
    now += 4_000;
    beat({ kind: 'claim_consignment' });
    expect(garden.seeds).toHaveLength(2);
    expect(() => beat({ kind: 'claim_consignment' })).toThrow();
    for (const seed of garden.seeds) action({ type: 'plant', bed: seed.growthOverrideMs ? 4 : 3, seedId: seed.id });
    beat({ kind: 'complete' });
    restart();
    expect(garden.ftue.step).toBe('complete');
    expect(garden.suncoins).toBe(600);
    expect(garden.trophies).toHaveLength(1);
    const accelerated = garden.offline.board.pieces.filter(isFlora).find(item => item.cells.includes(3));
    expect(accelerated?.plant.readyAtMs).toBe(now + 180_000);
  });

  it('stores a validated tutorial event and elapsed time once per checkpoint', () => {
    const storage = memoryStorage();
    recordTutorialStep(storage, 'local-account', 'siren', 1000, 300);
    recordTutorialStep(storage, 'local-account', 'siren', 2000, 300);
    expect(JSON.parse(storage.getString('ftue.tutorial_step.local-account.siren')!)).toMatchObject({
      event: { event: 'tutorial_step', properties: { step: 4 }, ts_ms: 1000 }, elapsed_ms: 700,
    });
  });
});
