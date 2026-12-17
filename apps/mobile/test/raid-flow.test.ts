import { RAID, raidAttackerView } from '@bloomshock/engine';
import { describe, expect, it } from 'vitest';
import { actPracticeRaid, inboundStatus, practiceRaidId, raidDurationMs, startPracticeRaid } from '../src/raid/controller';

const now = 1_800_000_000_000;
const start = () => startPracticeRaid(now, () => 0.26);

describe('raid flow', () => {
  it('enters the siren only during the final ten seconds', () => {
    expect(inboundStatus(now, now - 10_001).siren).toBe(false);
    expect(inboundStatus(now, now - 10_000)).toEqual({ siren: true, remainingMs: 10_000 });
    expect(inboundStatus(now, now)).toEqual({ siren: false, remainingMs: 0 });
  });

  it.each([1, 2, 3])('runs with the engine payout for %s real cuts', count => {
    let state = start();
    const raid = state.raids[practiceRaidId]!;
    if (raid.status !== 'COMMITTED' || !raid.game) throw new Error('Expected a raid game.');
    const view = raidAttackerView(raid)!;
    expect(state.accounts.player?.charges).toBe(0);
    expect(raid.commitAt).toBe(now);
    expect(view.vines).toHaveLength(6);
    expect(view.vines.every(vine => Object.keys(vine).join(',') === 'tell')).toBe(true);
    const real = raid.game.vines.flatMap((vine, index) => vine.kind === 'real' ? [index] : []);
    for (const slot of real.slice(0, count)) state = actPracticeRaid(state, now + 100, slot).state;
    state = actPracticeRaid(state, now + 200, 'run').state;
    expect(state.raids[practiceRaidId]).toMatchObject({
      status: 'RESOLVED', immediate: Math.floor(raid.baseReserve * RAID.cutPercents[count - 1]! / 100),
      replay: { seconds: RAID.replaySeconds, trapped: false },
    });
  });

  it('consumes a cut for a decoy and forfeits it all on a trap', () => {
    const state = start();
    const raid = state.raids[practiceRaidId]!;
    if (raid.status !== 'COMMITTED' || !raid.game) throw new Error('Expected a raid game.');
    const decoy = raid.game.vines.findIndex(vine => vine.kind === 'decoy');
    const trap = raid.game.vines.findIndex(vine => vine.kind === 'trap');
    const after = actPracticeRaid(state, now + 1, decoy);
    expect(after.cut).toEqual({ slot: decoy, revealed: 'decoy' });
    expect(raidAttackerView(after.state.raids[practiceRaidId]!)?.cuts).toEqual([decoy]);
    expect(() => actPracticeRaid(after.state, now + 2, decoy)).toThrow();
    expect(actPracticeRaid(after.state, now + 2, trap).state.raids[practiceRaidId]).toMatchObject({
      status: 'RESOLVED', immediate: 0, replay: { cuts: [decoy, trap], trapped: true },
    });
  });

  it('settles at the exact deadline and ignores a late cut', () => {
    const state = start();
    expect(actPracticeRaid(state, now + raidDurationMs - 1, 'tick').state).toBe(state);
    const expired = actPracticeRaid(state, now + raidDurationMs, 0);
    expect(expired.cut).toBeUndefined();
    expect(expired.state.raids[practiceRaidId]).toMatchObject({ status: 'RESOLVED', immediate: 0, resolvedAt: now + raidDurationMs });
  });
});
