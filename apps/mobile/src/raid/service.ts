import { RAID } from '@bloomshock/engine';
import { ApiProtocolError, record, type ApiClient } from '../net/api';
import { array, integer, member } from '../net/decode-fields';
import type { RaidGameView, RaidReplay, RaidReveal } from './controller';

export interface RaidView {
  id: string;
  fruitId?: string;
  status: 'LOCKED' | 'COMMITTED' | 'CANCELLED' | 'RESOLVED';
  commitAtMs?: number;
  extended?: boolean;
  handle?: string | null;
  rival?: string;
  game?: RaidGameView | null;
  replay?: RaidReplay | null;
  reason?: string;
  immediate?: number;
  amount?: number;
  raidReserve?: number | null;
  cutOutcomes?: RaidReplay['cutOutcomes'];
  lastCut?: RaidReveal;
  reveals?: Readonly<Partial<Record<number, RaidReveal['revealed']>>>;
}

export interface Revenge { receiptId: string; expiresAtMs: number; hardExpiresAtMs: number; beaconPlantId: string | null; handle: string | null; assist: boolean }
export interface RaidInbox { inbound: RaidView[]; outbound: RaidView[]; npcRaids: RaidView[]; charges: number; shields: number; revenge: Revenge[] }
export interface Target { plantId: string; speciesId: string; stacks: number; handle: string }
export interface Wanted { id: string; handle: string; expiresAtMs: number; bounty: string }
export interface RaidTargets { targets: Target[]; fallback: string; weeklyNemesis: { handle: string } | null; wanted: Wanted[] }

const statuses = ['LOCKED', 'COMMITTED', 'CANCELLED', 'RESOLVED'];
const tells = ['real', 'decoy', 'trap'] as const;
const vineCount = RAID.vines.real + RAID.vines.decoy + RAID.vines.trap;
const validSlot = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < vineCount;

export function decodeReplay(value: unknown): RaidReplay | undefined {
  const data = record(value);
  if (data?.seconds !== RAID.replaySeconds || !Array.isArray(data.cuts) || !data.cuts.every(validSlot) ||
      data.cuts.length > RAID.maxCuts || typeof data.trapped !== 'boolean') return;
  return { seconds: data.seconds, cuts: data.cuts, trapped: data.trapped,
    ...(data.cutOutcomes === undefined ? {} : { cutOutcomes: array(data.cutOutcomes, value => member(value, tells)) }) };
}

export function decodeRaid(value: unknown): RaidView {
  const data = record(value);
  if (typeof data?.id !== 'string' || !statuses.includes(String(data.status))) throw new ApiProtocolError('The raid didn’t load. Try again.');
  const raid = data as unknown as RaidView;
  const replay = decodeReplay(data.replay);
  const cutOutcomes = data.cutOutcomes === undefined ? replay?.cutOutcomes ?? [] : array(data.cutOutcomes, value => member(value, tells));
  if (cutOutcomes.length > RAID.maxCuts || (replay && cutOutcomes.length > replay.cuts.length)) {
    throw new ApiProtocolError('The raid didn’t load. Try again.');
  }
  const reveals = replay ? Object.fromEntries(replay.cuts.flatMap((slot, index) =>
    cutOutcomes[index] === undefined ? [] : [[slot, cutOutcomes[index]]])) : undefined;
  return { ...raid, raidReserve: data.raidReserve == null ? null : integer(data.raidReserve), cutOutcomes,
    ...(reveals ? { reveals } : {}),
    ...(replay ? { replay: { ...replay, cutOutcomes } } : {}),
    ...(data.game === undefined ? {} : { game: decodeRaidCut(data.game) }) };
}

export function decodeRaidCut(value: unknown): RaidGameView | null {
  if (value === null) return null;
  const game = record(value);
  if (!game || typeof game.startAt !== 'number' || !Number.isSafeInteger(game.startAt) || !Array.isArray(game.vines) ||
      game.vines.length !== vineCount ||
      !Array.isArray(game.cuts) || game.cuts.length > RAID.maxCuts || !game.cuts.every(validSlot)) {
    throw new ApiProtocolError('The raid didn’t load. Try again.');
  }
  return { startAt: game.startAt, cuts: game.cuts, vines: game.vines.map(vine => ({
    tell: member(record(vine)?.tell, tells),
  })), outcome: game.outcome == null ? null : member(game.outcome, tells),
    raidReserve: game.raidReserve == null ? null : integer(game.raidReserve),
    ...(game.status === undefined ? {} : { status: member(game.status, ['RESOLVED'] as const) }) };
}

export function decodeInbox(value: unknown): RaidInbox {
  const data = record(value);
  if (!data || !Array.isArray(data.inbound) || !Array.isArray(data.outbound) || !Array.isArray(data.npcRaids) ||
      !Array.isArray(data.revenge) || typeof data.charges !== 'number' || typeof data.shields !== 'number') {
    throw new ApiProtocolError('Your raids didn’t load. Try again.');
  }
  return { ...data, inbound: data.inbound.map(decodeRaid), outbound: data.outbound.map(decodeRaid),
    npcRaids: data.npcRaids.map(decodeRaid) } as RaidInbox;
}

export function decodeTargets(value: unknown): RaidTargets {
  const data = record(value);
  if (!data || !Array.isArray(data.targets) || !Array.isArray(data.wanted)) throw new ApiProtocolError('Raid targets didn’t load. Try again.');
  return data as unknown as RaidTargets;
}

export function refreshRaid(previous: RaidView, inbox: RaidInbox): RaidView | undefined {
  const playerRaid = [...inbox.inbound, ...inbox.outbound].find(raid => raid.id === previous.id);
  const npc = inbox.npcRaids.find(raid => raid.id === previous.id);
  const current = playerRaid ?? npc;
  if (current?.status !== 'COMMITTED' || previous.status !== 'COMMITTED') return current;
  return { ...previous, ...current, raidReserve: current.raidReserve ?? previous.raidReserve ?? null };
}

export async function cutServerRaid(api: ApiClient, raid: RaidView, slot: number): Promise<RaidView | undefined> {
  const game = await api.request('/v1/raid/cut', decodeRaidCut, { method: 'POST', body: { raidId: raid.id, slot } });
  const lastCut = game?.outcome ? { slot, revealed: game.outcome } : undefined;
  const revealed = lastCut ? { lastCut, reveals: { ...raid.reveals, [slot]: lastCut.revealed } } : {};
  if (game && !game.status) return { ...raid, game, raidReserve: game.raidReserve ?? raid.raidReserve ?? null, ...revealed };
  const resolved = refreshRaid({ ...raid, game: null }, await api.request('/v1/raid/inbound', decodeInbox));
  if (resolved) return { ...resolved, ...revealed, ...(resolved.reveals ? { reveals: resolved.reveals } : {}) };
  return undefined;
}
