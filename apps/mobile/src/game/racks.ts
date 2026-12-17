import {
  EngineError, FIRST_FRONT, selectStormRack, SPECIES_ART_V1, STORM_RACK, unleashJar, utcDay,
  type PlantProvenance, type StrikeWeather, type Wind,
} from '@bloomshock/engine';
import type { GardenDeps, LocalFirstFront, LocalGarden, LocalStormRack } from './model';
import { recordStrike } from '../replay/record';
import { applyStormLog, EPOCH_MS, localEpoch, stormOptions } from './weather';

/** Matches `garden.firstFront` in the server snapshot. */
export interface FirstFrontView {
  readonly active: boolean;
  readonly startedAtMs: number;
  readonly expiresAtMs: number;
  readonly completedAtMs: number | null;
  readonly nextJarAtMs: number | null;
  readonly hand: readonly StrikeWeather[];
  readonly handRevision: number;
  /** Jars left to fire, including the ones in hand. */
  readonly remaining: number;
}

/** Matches one entry of `garden.stormRacks`. */
export interface StormRackView {
  readonly day: number;
  readonly rackNumber: number;
  readonly handRevision: number;
  readonly jars: readonly StrikeWeather[];
}

export interface JarPick { readonly jarIndex: number; readonly handRevision: number; readonly wind: Wind }
export type FirstFrontPick = JarPick & { readonly discard?: boolean };

export function firstFrontActive(front: LocalFirstFront | undefined, nowMs: number): front is LocalFirstFront {
  return front !== undefined && front.completedAtMs === undefined && nowMs < front.expiresAtMs;
}

export function localFirstFront(garden: LocalGarden, nowMs: number): FirstFrontView | null {
  const front = garden.firstFront;
  if (!front) return null;
  const active = firstFrontActive(front, nowMs);
  return {
    active, startedAtMs: front.startedAtMs, expiresAtMs: front.expiresAtMs, completedAtMs: front.completedAtMs ?? null,
    nextJarAtMs: active ? front.nextJarAtMs : null, hand: active ? front.hand : [], handRevision: front.handRevision,
    remaining: active ? FIRST_FRONT.deck.length - front.handRevision : 0,
  };
}

export function localStormRacks(garden: LocalGarden, nowMs: number): readonly StormRackView[] {
  const today = utcDay(nowMs);
  return (garden.stormRacks ?? []).filter(rack => rack.day === today && rack.handRevision < rack.jars.length)
    .map(({ day, rackNumber, handRevision, jars }) => ({ day, rackNumber, handRevision, jars: jars.slice(handRevision) }));
}

/** The offline copy of the server's First Front grant. */
export function startFirstFront(garden: LocalGarden, deps: GardenDeps, nowMs: number): LocalGarden {
  if (garden.firstFront) return garden;
  const species = SPECIES_ART_V1.common;
  return {
    ...garden,
    firstFront: { startedAtMs: nowMs, expiresAtMs: nowMs + FIRST_FRONT.expiryMs, nextJarAtMs: nowMs + FIRST_FRONT.fastIntervalMs,
      hand: FIRST_FRONT.deck.slice(0, FIRST_FRONT.handSize), drawIndex: FIRST_FRONT.handSize, handRevision: 0 },
    seeds: [...garden.seeds, ...FIRST_FRONT.seeds.map((seed, index) => ({
      id: deps.id(), kind: seed.kind, rarity: seed.rarity, speciesId: species[index % species.length]!,
      growthOverrideMs: seed.growth_override_ms, noFractureDrop: seed.no_fracture_drop, provenance: seed.provenance,
      ...(seed.weight_floor_grams === null ? {} : { weightFloorGrams: seed.weight_floor_grams }),
    }))],
  };
}

/** Sprint Seeds only work during First Front, so unplanted ones leave the tray when it ends. */
export function endFirstFront(garden: LocalGarden, nowMs: number): LocalGarden {
  if (!garden.firstFront || firstFrontActive(garden.firstFront, nowMs)) return garden;
  const seeds = garden.seeds.filter(seed => seed.provenance !== 'first_front');
  return seeds.length === garden.seeds.length ? garden : { ...garden, seeds };
}

/** Turns storms missed while away into a rack. Every chosen epoch must then be skipped by the replay. */
export function reserveStormRack(garden: LocalGarden, first: number, last: number, nowMs: number, foregroundSinceMs: number | null): {
  garden: LocalGarden; reserved: ReadonlySet<number>;
} {
  const none = { garden, reserved: new Set<number>() };
  if (last - first + 1 < STORM_RACK.minJars) return none;
  const day = utcDay(nowMs);
  const racks = (garden.stormRacks ?? []).filter(rack => rack.day === day);
  const missed = [];
  for (let id = first; id <= last && missed.length < STORM_RACK.maxJars; id++) {
    if (foregroundSinceMs !== null && foregroundSinceMs <= id * EPOCH_MS) continue;
    const { storm } = localEpoch(garden.userId, id);
    if (storm.weather !== 'clear') missed.push({ id, storm });
  }
  const selected = selectStormRack(missed, nowMs - garden.createdAtMs, racks.length);
  if (!selected) return none;
  const rack: LocalStormRack = { day, rackNumber: racks.length + 1, jars: selected.jars, handRevision: 0 };
  return { garden: { ...garden, stormRacks: [...racks, rack] }, reserved: new Set(selected.epochIds) };
}

function checkJar({ jarIndex, handRevision }: JarPick, revision: number, size: number) {
  if (handRevision !== revision) throw new EngineError('STALE_HAND', 'Your jars changed. Try again.');
  if (!Number.isInteger(jarIndex) || jarIndex < 0 || jarIndex >= size) throw new EngineError('JAR_UNAVAILABLE', 'That jar is gone.');
}

function release(garden: LocalGarden, weather: StrikeWeather, wind: Wind, provenance: PlantProvenance, seed: string): LocalGarden {
  const now = garden.updatedAtMs;
  const { board, queue } = garden.offline;
  const waiting = new Set(queue.map(strike => strike.plantId));
  const result = unleashJar(board, { weather, wind }, {
    ...stormOptions(garden.userId, seed, now), provenance,
    strikeGate: ({ plant }) => {
      if (waiting.has(plant.id)) throw new EngineError('STRIKE_PENDING', 'A strike is waiting on that plant. Answer it first.');
      return 'apply';
    },
  });
  if (!result.events.some(event => event.kind === 'resolution')) {
    throw new EngineError('NO_ELIGIBLE_STRIKES', provenance === 'first_front'
      ? 'This jar has no targets. Grow a Sprint Seed or turn the wind.'
      : 'This jar has no targets. Grow a plant or turn the wind.');
  }
  // The replay log has no provenance, so a First Front jar would replay against the wrong plants.
  const replayLog = provenance === 'ordinary'
    ? recordStrike(garden, { kind: 'bottle', atMs: now, weather, wind, seed }) : undefined;
  return applyStormLog({ ...garden, offline: { ...garden.offline, board: result.board }, ...(replayLog ? { replayLog } : {}) },
    { atMs: now, weather, wind, events: result.events });
}

export function fireFirstFront(garden: LocalGarden, pick: FirstFrontPick): LocalGarden {
  const now = garden.updatedAtMs;
  const front = garden.firstFront;
  if (!firstFrontActive(front, now)) throw new EngineError('FIRST_FRONT_ENDED', 'First Front is over.');
  checkJar(pick, front.handRevision, front.hand.length);
  if (now < front.nextJarAtMs) throw new EngineError('JAR_COOLDOWN', 'The next jar isn’t ready yet.');
  const hand = [...front.hand];
  const weather = hand.splice(pick.jarIndex, 1)[0]!;
  const drawn = FIRST_FRONT.deck[front.drawIndex];
  if (drawn) hand.push(drawn);
  const handRevision = front.handRevision + 1;
  const next = { ...garden, firstFront: { ...front, hand, handRevision, drawIndex: front.drawIndex + Number(drawn !== undefined),
    nextJarAtMs: now + (handRevision < FIRST_FRONT.fastJars ? FIRST_FRONT.fastIntervalMs : FIRST_FRONT.slowIntervalMs),
    ...(hand.length ? {} : { completedAtMs: now }),
  } };
  return pick.discard ? next : release(next, weather, pick.wind, 'first_front',
    ['first_front', front.startedAtMs, front.handRevision].join(':'));
}

export function fireStormRack(garden: LocalGarden, pick: JarPick & { readonly day: number; readonly rackNumber: number }): LocalGarden {
  const racks = garden.stormRacks ?? [];
  const rack = racks.find(item => item.day === pick.day && item.rackNumber === pick.rackNumber);
  if (!rack || rack.day !== utcDay(garden.updatedAtMs)) throw new EngineError('RACK_UNAVAILABLE', 'That rack is gone.');
  const { handRevision } = rack;
  checkJar(pick, handRevision, rack.jars.length - handRevision);
  // Spent jars move to the front, so the rest keep their order.
  const jars = [...rack.jars];
  const weather = jars.splice(handRevision + pick.jarIndex, 1)[0]!;
  jars.splice(handRevision, 0, weather);
  return release({ ...garden, stormRacks: racks.map(item => item === rack ? { ...rack, jars, handRevision: handRevision + 1 } : item) },
    weather, pick.wind, 'ordinary', ['storm_rack', rack.day, rack.rackNumber, handRevision].join(':'));
}
