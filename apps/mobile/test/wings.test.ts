import { describe, expect, it, vi } from 'vitest';
import { chooseWing, noWings, reachMilestone, readWings, saveWings, unlockedWings, wingCount, wings, wingUnlocked } from '../src/conservatory/wings';
import { memoryStorage } from '../src/platform/storage';
import { boardScene } from '../src/renderer/scene';
import { wingIds, wingIronwork } from '../src/renderer/wing-ironwork';

vi.mock('../src/platform/native-storage', async () => ({ storage: (await import('../src/platform/storage')).memoryStorage() }));
vi.mock('../src/game/native-store', async () => {
  const { storage } = await import('../src/platform/native-storage');
  const { ApiClient } = await import('../src/net/api');
  const { ServerClock } = await import('../src/net/clock');
  const { createCosmeticsSync } = await import('../src/net/cosmetics');
  return { cosmetics: createCosmeticsSync(storage, new ApiClient(new ServerClock(Date.now))) };
});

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
    expect(readWings(storage, 'a')).toEqual(noWings);
    const up = chooseWing(everything, 'gilded_filigree');
    saveWings(storage, 'a', up);
    expect(readWings(storage, 'a')).toEqual(up);
    expect(readWings(storage, 'b')).toEqual(noWings);
    storage.set('conservatory.wings.v1', JSON.stringify(up));
    expect(readWings(storage, 'b')).toEqual(noWings);
    saveWings(storage, 'a', { ...noWings, chosen: 'brass_skylight' });
    expect(readWings(storage, 'a')).toEqual(noWings);
    storage.set('conservatory.wings.v1:a', '{"gauntletCleared":"yes"}');
    expect(readWings(storage, 'a')).toEqual(noWings);
  });

  it('records milestones and the chosen wing through the saved store', async () => {
    const { putUpWing, recordWingMilestone } = await import('../src/conservatory/useWings');
    const { perchCompanion } = await import('../src/hatchery/companion');
    const { cosmetics } = await import('../src/game/native-store');
    const { storage } = await import('../src/platform/native-storage');
    putUpWing('practice', 'brass_skylight');
    expect(cosmetics.read('practice').saved).toEqual({});
    recordWingMilestone('practice', { gauntletCleared: true });
    putUpWing('practice', 'brass_skylight');
    perchCompanion('practice', 'pet_m_01');
    expect(cosmetics.read('practice').saved).toMatchObject({ activeWing: 'brass_skylight', perchedPetId: 'pet_m_01' });
    expect(cosmetics.read('fresh').saved).toEqual({});
    expect(readWings(storage, 'fresh')).toEqual(noWings);
    putUpWing('practice', undefined);
    expect(cosmetics.read('practice').saved.activeWing).toBeNull();
    expect(readWings(storage, 'practice')).toEqual({ ...noWings, gauntletCleared: true });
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
