import { commitRaid, cutRaidVine, lockRaid, RAID, raidAttackerView, resolveRaid, startRaidGame, uniformDraw, type RaidState, type RandomSource } from '@bloomshock/engine';

export type RaidGameView = NonNullable<ReturnType<typeof raidAttackerView>> & {
  outcome?: RaidReveal['revealed'] | null; status?: 'RESOLVED'; raidReserve?: number | null;
};
export type RaidReplay = { seconds: number; cuts: readonly number[]; trapped: boolean; cutOutcomes?: readonly RaidReveal['revealed'][] };
export type RaidReveal = { slot: number; revealed: 'real' | 'decoy' | 'trap' };
export const raidDurationMs = RAID.miniGameSeconds * 1000;
export const inboundSirenMs = 10_000;
export const practiceRaidId = 'practice:mara';

export function startPracticeRaid(now: number, random: RandomSource): RaidState {
  const account = { balance: 0, charges: 1, shields: 0, voluntaryHold: true };
  const fruit = { owner: 'mara', bedId: 'mara', stacks: RAID.beaconStacks, suncoins: 400, releasedTransfers: 0 };
  const trapSlot = Math.floor(uniformDraw(random) * (RAID.vines.real + RAID.vines.decoy + RAID.vines.trap));
  const state: RaidState = {
    accounts: { player: account, mara: account },
    fruits: { specimen: fruit },
    raids: {},
    daily: {}, receipts: {},
  };
  const locked = lockRaid(state, { id: practiceRaidId, attacker: 'player', fruitId: 'specimen', now: now - RAID.lockedMinutes * 60_000,
    clock: { quiet: { startMinute: 0, durationMinutes: 0 }, offsetMinutes: 0 }, randomMatch: false, trapSlot });
  return startRaidGame(commitRaid(locked, practiceRaidId, now), practiceRaidId, now, random);
}

export function actPracticeRaid(state: RaidState, now: number, action: 'run' | 'tick' | number) {
  const raid = state.raids[practiceRaidId]!;
  if (raid.status !== 'COMMITTED' || !raid.game) return { state };
  if (now >= raid.game.startAt + raidDurationMs) return { state: resolveRaid(state, practiceRaidId, now).state };
  if (action === 'run') return { state: resolveRaid(state, practiceRaidId, now, true).state };
  if (action === 'tick') return { state };
  const revealed = raid.game.vines[action]?.kind;
  const result = cutRaidVine(state, practiceRaidId, action, now);
  return { state: result.state, cut: revealed ? { slot: action, revealed } : undefined };
}

export function inboundStatus(commitAtMs: number, now: number) {
  const remainingMs = Math.max(0, commitAtMs - now);
  return { remainingMs, siren: remainingMs > 0 && remainingMs <= inboundSirenMs };
}
