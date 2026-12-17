import { isFlora, plantAppraisal, RAID, type Plant } from '@bloomshock/engine';
import { describe, expect, it } from 'vitest';
import { strikeFeedback } from '../src/conservatory/view';
import { tutorialProgress, tutorialStepCount } from '../src/ftue/progress';
import { recordTutorialStep } from '../src/ftue/telemetry';
import { FTUE_PLANT, tutorialEclipseMultiplier, tutorialRaidView, type FtueAction } from '../src/game/ftue';
import { applyLocalAction, createLocalGarden, tickLocalGarden, type GardenAction } from '../src/game/local-garden';
import { loadDemo, saveDemo } from '../src/game/persistence';
import { memoryStorage } from '../src/platform/storage';
import { revealedBucket } from '../src/renderer/breakage';
import { decodeStrikeLog, encodeStrikeLog, replayStrikeLog } from '../src/replay/log';

it('maps every tutorial beat to one of seven progress stops', () => {
  expect(tutorialStepCount).toBe(7);
  expect([
    tutorialProgress('plant'), tutorialProgress('first_storm'), tutorialProgress('lightning'),
    tutorialProgress('blood_moon'), tutorialProgress('siren'), tutorialProgress('aurora'), tutorialProgress('what_if'),
    tutorialProgress('harvest'), tutorialProgress('north_wing'), tutorialProgress('raid_ready'), tutorialProgress('raid'),
    tutorialProgress('consignment'), tutorialProgress('welcome_plant'), tutorialProgress('push'), tutorialProgress('complete'),
  ]).toEqual([1, 2, 2, 3, 4, 4, 4, 4, 4, 5, 5, 6, 6, 7, 7]);
});

describe('250 kg tutorial plant', () => {
  const steps = [7_998, 27_966, 125_235, 461_684, 1_627_972];
  const logFor = ({ baseValue, weightGrams }: Pick<Plant, 'baseValue' | 'weightGrams'>) => encodeStrikeLog({
    initial: { rows: 2, columns: 2, pieces: [{ kind: 'flora', cells: [0], plant: { id: 'starfruit', rarity: 'mythic', baseValue,
      weightGrams, strikes: [], checksUsed: 0, goodReactions: 0, glassShell: false, overloadUsed: false, releasedTransfers: 0 } }] },
    account: 'demo', species: { starfruit: 'ftue_starfruit' },
    steps: (['frost', 'rain', 'lightning', 'blood_moon', 'aurora'] as const).map((weather, index) =>
      ({ kind: 'scripted', cell: 0, atMs: 1_800_000_000_000 + index, wind: 'N', weather })),
  });
  const primaries = (encoded: string) => replayStrikeLog(decodeStrikeLog(encoded)).map(result => result.board.pieces.filter(isFlora)[0]!.plant);

  it('keeps all five appraisals, and V1 replays recorded with the old 5 kg plant still match', () => {
    expect(FTUE_PLANT).toEqual({ baseValue: 8, weightGrams: 250_000 });
    const old = logFor({ baseValue: 400, weightGrams: 5_000 });
    expect(old).toMatch(/^\[1,.*"starfruit",3,400,5000,/);
    expect(primaries(old).map(plantAppraisal)).toEqual(steps);
    expect(primaries(logFor(FTUE_PLANT)).map(plantAppraisal)).toEqual(steps);
  });

  it('plants it in the live tutorial and reveals the heaviest band on the second strike', () => {
    const deps = { now: () => 1_800_000_000_000, random: () => 0.25, id: () => Math.random().toString(36).slice(2) };
    const garden = applyLocalAction(createLocalGarden(deps), { type: 'ftue', action: { kind: 'plant' } }, deps);
    expect(garden.offline.board.pieces.filter(isFlora)[0]!.plant).toMatchObject(FTUE_PLANT);
    const stormed = applyLocalAction(garden, { type: 'ftue', action: { kind: 'first_storm' } }, deps);
    const replayed = primaries(stormed.replayLog!);
    expect(replayed.map(plantAppraisal)).toEqual(steps.slice(0, 2));
    expect(replayed.map(plant => revealedBucket(plant.strikes.length, plant.weightGrams))).toEqual(['under10', 'kg250']);
  });
});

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
    expect(tutorialEclipseMultiplier(garden)?.toFixed(2)).toBe('3.53');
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
    expect(garden.ftue.deadlineMs).toBeUndefined();
    const view = tutorialRaidView(garden)!;
    now += RAID.playWindowMinutes * 60_000 + 1;
    restart();
    expect(tutorialRaidView(garden)).toEqual(view);
    const raid = Object.values(garden.ftue.raid!.raids)[0]!;
    if (raid.status !== 'COMMITTED' || !raid.game) throw new Error('Expected tutorial vines.');
    const real = raid.game.vines.findIndex(vine => vine.kind === 'real');
    beat({ kind: 'cut', slot: real });
    expect(garden.ftue.deadlineMs).toBe(now + RAID.miniGameSeconds * 1_000);
    restart();
    expect(tutorialRaidView(garden)).toEqual({ ...view, startAt: now, cuts: [real] });
    now += RAID.miniGameSeconds * 1_000 - 1;
    restart();
    expect(garden.ftue.step).toBe('raid');
    now++;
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
