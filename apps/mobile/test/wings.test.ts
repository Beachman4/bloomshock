import { describe, expect, it, vi } from 'vitest';
import { chooseWing, noWings, reachMilestone, readWings, saveWings, unlockedWings, wingCount, wings, wingUnlocked } from '../src/conservatory/wings';
import { memoryStorage } from '../src/platform/storage';
import { boardScene } from '../src/renderer/scene';
import { wingIds, wingIronwork } from '../src/renderer/wing-ironwork';

vi.mock('../src/platform/native-storage', async () => ({ storage: (await import('../src/platform/storage')).memoryStorage() }));

const everything = reachMilestone(reachMilestone(reachMilestone(reachMilestone(noWings, { gauntletCleared: true }),
  { recipes: ['a', 'b', 'c'], storm: { day: 1, score: 10 } }), { storm: { day: 2, score: 10 } }), { storm: { day: 3, score: 10 } });

describe('Glasshouse wings', () => {
  it('starts with three locked wings and plain glass', () => {
    expect(wingIds).toHaveLength(3);
    expect(Object.keys(wings)).toEqual([...wingIds]);
    expect(unlockedWings(noWings)).toEqual([]);
    expect(noWings.chosen).toBeUndefined();
  });

  it('opens the Brass Skylight for one cleared Gauntlet and nothing else', () => {
    expect(unlockedWings(reachMilestone(noWings, { gauntletCleared: true }))).toEqual(['brass_skylight']);
  });

  it('opens the Gilded Filigree on the third different recipe', () => {
    const two = reachMilestone(noWings, { recipes: ['a', 'b', 'a'] });
    expect(wingCount(two, 'gilded_filigree')).toBe(2);
    expect(reachMilestone(two, { recipes: ['b'] })).toBe(two);
    expect(wingUnlocked(two, 'gilded_filigree')).toBe(false);
    expect(unlockedWings(reachMilestone(two, { recipes: ['c', 'd'] }))).toEqual(['gilded_filigree']);
  });

  it('opens the Astral Vault after scoring on three different days', () => {
    let progress = noWings;
    for (const storm of [{ day: 1, score: 50 }, { day: 1, score: 90 }, { day: 2, score: 0 }, { day: 3, score: 1 }]) progress = reachMilestone(progress, { storm });
    expect(progress.stormDays).toEqual([1, 3]);
    expect(wingUnlocked(progress, 'astral_vault')).toBe(false);
    expect(unlockedWings(reachMilestone(progress, { storm: { day: 4, score: 7 } }))).toEqual(['astral_vault']);
  });

  it('puts up only an unlocked wing and can go back to plain glass', () => {
    expect(chooseWing(noWings, 'astral_vault').chosen).toBeUndefined();
    const up = chooseWing(everything, 'astral_vault');
    expect(up.chosen).toBe('astral_vault');
    expect(reachMilestone(up, { gauntletCleared: true })).toBe(up);
    expect(chooseWing(up, undefined)).not.toHaveProperty('chosen');
  });

  it('survives a restart, and ignores a damaged save or a wing that was never earned', () => {
    const storage = memoryStorage();
    expect(readWings(storage)).toEqual(noWings);
    const up = chooseWing(everything, 'gilded_filigree');
    saveWings(storage, up);
    expect(readWings(storage)).toEqual(up);
    saveWings(storage, { ...noWings, chosen: 'brass_skylight' });
    expect(readWings(storage)).toEqual(noWings);
    storage.set('conservatory.wings.v1', '{"gauntletCleared":"yes"}');
    expect(readWings(storage)).toEqual(noWings);
  });

  it('records milestones and the chosen wing through the saved store', async () => {
    const { putUpWing, recordWingMilestone, useWings } = await import('../src/conservatory/useWings');
    const { storage } = await import('../src/platform/native-storage');
    putUpWing('brass_skylight');
    expect(useWings.getState()).toEqual(noWings);
    recordWingMilestone({ gauntletCleared: true });
    putUpWing('brass_skylight');
    expect(readWings(storage).chosen).toBe('brass_skylight');
    putUpWing(undefined);
    expect(useWings.getState().chosen).toBeUndefined();
    expect(readWings(storage)).toEqual({ ...noWings, gauntletCleared: true });
  });

  it('leaves every bed, hit target and tray exactly where it was', () => {
    const unlocked = [0, 1, 2, 3, 4, 5];
    const { wing: none, ...plain } = boardScene('3x4', 387, 425, [], [], unlocked);
    expect(none).toBeUndefined();
    for (const id of wingIds) {
      const { wing, ...dressed } = boardScene('3x4', 387, 425, [], [], unlocked, [], id);
      expect(wing).toBe(id);
      expect(dressed).toEqual(plain);
      expect(wingIronwork[id].length).toBeGreaterThan(0);
    }
  });
});
