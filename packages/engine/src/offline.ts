import { planStrike, harvestPlant, utcDay } from './chemistry.js';
import type { FractureLedger, StrikePlan } from './chemistry.js';
import { STORM_RACK, WEATHER } from './constants.js';
import { EngineError } from './errors.js';
import { isFlora, pieceCell, resolveSingleStrike, resolveStorm } from './grid.js';
import type { StrikeCandidate, StrikeTarget, StormEvent, StormOptions } from './grid.js';
import { offlineStream } from './prng.js';
import type { SeedKey } from './prng.js';
import type { Board, CellId, ReactionId, Storm, StrikeWeather } from './types.js';

export interface OfflineEpoch {
  readonly id: number;
  readonly seed: SeedKey;
  readonly atMs: number;
  readonly storm: Storm;
  readonly season?: StormOptions['season'];
  readonly inversion?: ReactionId;
}

export interface QueuedStrike extends StrikeTarget {
  readonly epoch: OfflineEpoch;
  readonly plantId: string;
}

/** Select from unclaimed offline epochs before replay. The caller must consume the returned
 * epoch IDs atomically with the rack so they cannot also resolve as ordinary weather. */
export function selectStormRack(missed: readonly Pick<OfflineEpoch, 'id' | 'storm'>[], accountAgeMs: number,
  racksToday: number): { epochIds: number[]; jars: StrikeWeather[] } | null {
  const day = utcDay(accountAgeMs);
  if (!Number.isSafeInteger(racksToday) || racksToday < 0) throw new EngineError('INVALID_RACK_COUNT', 'Invalid rack count.');
  if (racksToday >= STORM_RACK.racksPerUtcDay) return null;
  const limit = day === 0 ? STORM_RACK.dayZeroMaxJars : STORM_RACK.maxJars;
  const epochIds: number[] = [], jars: StrikeWeather[] = [];
  for (const { id, storm } of missed) {
    if (storm.weather === 'clear' || epochIds.includes(id)) continue;
    epochIds.push(id);
    jars.push(storm.weather);
    if (jars.length === limit) break;
  }
  return jars.length < STORM_RACK.minJars ? null : { epochIds, jars };
}

export interface OfflineState {
  readonly board: Board;
  readonly queue: readonly QueuedStrike[];
  readonly lastEpochId?: number;
  readonly lastEpochAtMs?: number;
  readonly loginProgress?: { readonly epochId: number; readonly cells: readonly CellId[] };
}

export interface OfflineOptions {
  readonly userId: string;
  readonly overnightRiskHold?: readonly CellId[];
  readonly openGardenArt?: StormOptions['openGardenArt'];
}

export interface OfflineEvent {
  readonly epochId: number;
  readonly event: StormEvent;
}

function toQueue(epoch: OfflineEpoch, candidate: StrikeCandidate): QueuedStrike {
  const { cell, source, from, plant, plan } = candidate;
  return { epoch, cell, source, plantId: plant.id, weather: plan.weather, ...(from === undefined ? {} : { from }) };
}

function limitQueue(board: Board, queue: readonly QueuedStrike[]): QueuedStrike[] {
  const live = new Set(board.pieces.filter(isFlora).filter(({ plant }) => !plant.terminal).map(({ plant }) => plant.id));
  const counts = new Map<string, number>();
  return queue.filter(entry => {
    if (!live.has(entry.plantId)) return false;
    const key = JSON.stringify([entry.plantId, entry.weather]);
    const count = counts.get(key) ?? 0;
    if (count >= 2) return false;
    counts.set(key, count + 1);
    return true;
  });
}

function rollOptions(epoch: OfflineEpoch, userId: string, nowMs: number): StormOptions {
  const random = (candidate: StrikeCandidate) => offlineStream(epoch.seed, userId, candidate.cell, candidate.plant.id).nextDouble;
  return {
    nowMs, account: userId,
    ...(epoch.season === undefined ? {} : { season: epoch.season }),
    ...(epoch.inversion === undefined ? {} : { inversion: epoch.inversion }),
    decideShatter: candidate => random(candidate)() < candidate.plan.shatterProbability,
    weightRandom: candidate => {
      const draw = random(candidate);
      // Reserve the first draw for the shatter roll even when the odds are zero.
      draw();
      return draw;
    },
  };
}

export function replayOffline(initial: OfflineState, epochs: readonly OfflineEpoch[], options: OfflineOptions) {
  let state = initial;
  const events: OfflineEvent[] = [];
  const armed = new Set(options.overnightRiskHold);
  for (const epoch of epochs) {
    utcDay(epoch.atMs);
    if (!Number.isSafeInteger(epoch.id) || epoch.id < 0) throw new EngineError('INVALID_EPOCH', 'Expected a non-negative epoch ID.');
    if (epoch.id <= (state.lastEpochId ?? -1) || epoch.atMs < (state.lastEpochAtMs ?? 0)) {
      throw new EngineError('EPOCH_ORDER', 'Replay requires ascending, unseen epochs.');
    }
    const result = resolveStorm(state.board, epoch.storm, {
      ...rollOptions(epoch, options.userId, epoch.atMs),
      ...(options.openGardenArt ? { openGardenArt: options.openGardenArt } : {}),
      strikeGate: candidate => {
        if (candidate.plan.depth === 2 && candidate.plan.reaction.class === 'bad') return 'skip';
        return candidate.plan.depth <= WEATHER.offlineStackCap || armed.has(candidate.cell) ? 'apply' : 'queue';
      },
    });
    const additions: QueuedStrike[] = [];
    for (const event of result.events) {
      events.push({ epochId: epoch.id, event });
      if (event.kind === 'queue') additions.push(toQueue(epoch, event.candidate));
    }
    state = {
      ...state, board: result.board, queue: limitQueue(result.board, [...state.queue, ...additions]),
      lastEpochId: epoch.id, lastEpochAtMs: epoch.atMs,
    };
  }
  return { ...state, events };
}

export interface LoginPrompt {
  readonly strike: QueuedStrike;
  readonly plan: StrikePlan;
  readonly shatterPercent: number;
  readonly interceptPercent: number;
}

export function nextLoginPrompt(state: OfflineState, nowMs: number): { state: OfflineState; prompt: LoginPrompt | null } {
  utcDay(nowMs);
  if (nowMs < (state.lastEpochAtMs ?? 0)) throw new EngineError('TIME_REVERSED', 'Login cannot precede the last replayed epoch.');
  const plants = new Map(state.board.pieces.filter(isFlora).map(piece => [pieceCell(piece), piece.plant]));
  const queue = state.queue;
  for (let i = 0; i < queue.length; i++) {
    const strike = queue[i]!;
    const plant = plants.get(strike.cell);
    if (!plant || plant.id !== strike.plantId) continue;
    const plan = planStrike(plant, strike.weather, nowMs, strike.epoch.inversion);
    if (!plan) continue;
    const failedRollPercent = Math.round(plan.shatterProbability * 100);
    return {
      state: { ...state, queue: queue.slice(i) },
      prompt: {
        strike, plan,
        shatterPercent: plant.glassShell ? 0 : failedRollPercent,
        interceptPercent: plant.glassShell ? failedRollPercent : 0,
      },
    };
  }
  return { state: { ...state, queue: [] }, prompt: null };
}

export interface LoginOptions {
  readonly nowMs: number;
  readonly userId: string;
  readonly escrowAccount?: string;
  readonly fracture?: FractureLedger;
  readonly openGardenArt?: StormOptions['openGardenArt'];
}

export function resolveLoginChoice(initial: OfflineState, choice: 'harvest' | 'hold', options: LoginOptions) {
  const { state, prompt } = nextLoginPrompt(initial, options.nowMs);
  if (!prompt) throw new EngineError('NO_QUEUED_STRIKE', 'There’s no strike waiting on this plant.');
  const strike = prompt.strike;
  const epochId = strike.epoch.id;
  const priorCells = state.loginProgress?.epochId === epochId ? state.loginProgress.cells : [];
  let board = state.board;
  let queue = state.queue.slice(1);
  let harvest: ReturnType<typeof harvestPlant> | null = null;
  let events: readonly StormEvent[] = [];
  if (choice === 'harvest') {
    const target = board.pieces.filter(isFlora).find(piece => piece.plant.id === strike.plantId)!;
    const settled = harvestPlant(target.plant, { ...options, account: options.userId });
    harvest = settled;
    board = { ...board, pieces: board.pieces.map(piece => piece === target ? { ...target, plant: settled.plant } : piece) };
  } else {
    const result = resolveSingleStrike(board, strike, {
      ...rollOptions(strike.epoch, options.userId, options.nowMs),
      reservedArcTargets: [...priorCells, ...queue.filter(entry => entry.epoch.id === epochId).map(entry => entry.cell)],
      strikeGate: candidate => candidate.cell === strike.cell ? 'apply' : 'queue',
      ...(options.openGardenArt ? { openGardenArt: options.openGardenArt } : {}),
    }, strike.epoch.storm.wind);
    board = result.board;
    events = result.events;
    const sameEpoch = queue.filter(entry => entry.epoch.id === epochId);
    const later = queue.filter(entry => entry.epoch.id !== epochId);
    const arcs = events.flatMap(event => event.kind === 'queue' ? [toQueue(strike.epoch, event.candidate)] : []);
    queue = [...sameEpoch, ...arcs, ...later];
  }
  return {
    ...nextLoginPrompt({ ...state, board, queue: limitQueue(board, queue),
      loginProgress: { epochId, cells: [...priorCells, strike.cell] } }, options.nowMs),
    events, harvest,
  };
}
