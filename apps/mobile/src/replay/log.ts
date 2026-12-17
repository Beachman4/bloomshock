import {
  isFlora, offlineStream, replayOffline, resolveSingleStrike, resolveStorm, unleashBottle, validateBoard,
  REACTIONS, WEATHER, STRIKE_MATH, WEIGHT_TIERS, type Board, type BoardPiece, type Plant, type Rarity,
  type ReactionId, type StormOptions, type StormResult, type StrikeTarget, type StrikeWeather, type Weather, type Wind,
} from '@bloomshock/engine';

const version = 1;
export const MAX_STRIKE_LOG_BYTES = 4096;
const maxSteps = 8;
const weatherNames = Object.keys(WEATHER.odds) as Weather[];
const strikeNames = weatherNames.filter((weather): weather is StrikeWeather => weather !== 'clear');
const rarities: readonly Rarity[] = ['common', 'rare', 'epic', 'mythic', 'prismatic'];
const pieceNames = ['flora', 'titan', 'copper_reed', 'mist_fern', 'canopy'] as const;
const sources = ['weather', 'fern', 'arc'] as const satisfies readonly StrikeTarget['source'][];
const reactions = Object.keys(REACTIONS) as ReactionId[];
const terminal = ['harvest', 'shatter', 'preserve', 'graft'] as const;

interface StormReplayStep {
  readonly atMs: number;
  readonly wind: Wind;
  readonly weather: Weather;
}

export type ReplayStep =
  | (StormReplayStep & { readonly kind: 'live' | 'bottle'; readonly seed: string })
  | (StormReplayStep & { readonly kind: 'offline'; readonly seed: string; readonly epoch: number; readonly armed: readonly number[] })
  | (StormReplayStep & { readonly kind: 'scripted'; readonly cell: number; readonly weather: StrikeWeather })
  | (StormReplayStep & { readonly kind: 'queued'; readonly seed: string; readonly target: StrikeTarget;
      readonly reserved: readonly number[]; readonly inversion?: ReactionId });

export interface StrikeEventLog {
  readonly initial: Board;
  readonly account: string;
  readonly species: Readonly<Record<string, string>>;
  readonly steps: readonly ReplayStep[];
}

function invalid(): never { throw new Error('Invalid strike replay log.'); }

function tuple(value: unknown, min: number, max = min): readonly unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) invalid();
  return value;
}

function natural(value: unknown, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > max) invalid();
  return value;
}

function label(value: unknown, max = 128): string {
  if (typeof value !== 'string' || !value.length || value.length > max || !/^[A-Za-z0-9_:.\-]+$/.test(value)) invalid();
  return value;
}

function member<T>(options: readonly T[], value: unknown): T {
  return options[natural(value, options.length - 1)]!;
}

function bits(values: readonly number[]) {
  return values.reduce((mask, cell) => mask | (1 << cell), 0);
}

function cells(mask: unknown, cellCount: number) {
  const value = natural(mask, 2 ** cellCount - 1);
  return Array.from({ length: cellCount }, (_, cell) => cell).filter(cell => (value & (1 << cell)) !== 0);
}

function optionalBoolean(value?: boolean) { return value === undefined ? 0 : value ? 2 : 1; }
function writePlant(plant: Plant) {
  const flags = Number(plant.glassShell) | Number(plant.overloadUsed) << 1 |
    optionalBoolean(plant.noFractureDrop) << 2 | optionalBoolean(plant.fracturePending) << 4 |
    optionalBoolean(plant.eclipseFrame) << 6 | optionalBoolean(plant.harvestDisabled) << 8 |
    optionalBoolean(plant.weatherFrozen) << 10;
  let strikeCode = 0;
  for (const weather of plant.strikes) strikeCode = strikeCode * 8 + strikeNames.indexOf(weather) + 1;
  const values: (number | string | null)[] = [plant.id, rarities.indexOf(plant.rarity), plant.baseValue, plant.weightGrams,
    strikeCode, plant.checksUsed, plant.goodReactions, flags, plant.releasedTransfers];
  values.push(plant.readyAtMs ?? null, plant.beaconCloakedUntilMs ?? null, plant.escrowClaim ?? null,
    plant.terminal ? terminal.indexOf(plant.terminal) : null);
  while (values.at(-1) === null) values.pop();
  return values;
}

function readPlant(value: unknown): Plant {
  const data = tuple(value, 9, 13);
  const flags = natural(data[7], 4095);
  const opt = (name: 'noFractureDrop' | 'fracturePending' | 'eclipseFrame' | 'harvestDisabled' | 'weatherFrozen', shift: number) => {
    const val = (flags >>> shift) & 3;
    if (val === 3) invalid();
    return val === 0 ? {} : { [name]: val === 2 };
  };
  const strikes: StrikeWeather[] = [];
  let code = natural(data[4], 8 ** WEATHER.maxStrikes - 1);
  while (code) {
    const strike = member(strikeNames, (code & 7) - 1);
    if (strikes.includes(strike)) invalid();
    strikes.unshift(strike);
    code >>>= 3;
  }
  const checksUsed = natural(data[5], WEATHER.maxChecks);
  const goodReactions = natural(data[6], STRIKE_MATH.maxGoodReactions);
  const weightGrams = natural(data[3], WEIGHT_TIERS.at(-1)!.upperKg * 1000);
  const baseValue = natural(data[2], 1_000_000);
  if (checksUsed < strikes.length || goodReactions > Math.max(0, strikes.length - 1) || baseValue === 0 ||
      weightGrams < WEIGHT_TIERS[0]!.lowerKg * 1000) invalid();
  return {
    id: label(data[0]), rarity: member(rarities, data[1]), baseValue, weightGrams, strikes, checksUsed, goodReactions,
    glassShell: (flags & 1) !== 0, overloadUsed: (flags & 2) !== 0, releasedTransfers: natural(data[8]),
    ...opt('noFractureDrop', 2), ...opt('fracturePending', 4), ...opt('eclipseFrame', 6), ...opt('harvestDisabled', 8),
    ...opt('weatherFrozen', 10),
    ...(data[9] == null ? {} : { readyAtMs: natural(data[9]) }),
    ...(data[10] == null ? {} : { beaconCloakedUntilMs: natural(data[10]) }),
    ...(data[11] == null ? {} : { escrowClaim: natural(data[11]) }),
    ...(data[12] == null ? {} : { terminal: member(terminal, data[12]) }),
  };
}

function writePiece(piece: BoardPiece, species: StrikeEventLog['species']) {
  const kind = pieceNames.indexOf(piece.kind);
  if (isFlora(piece)) return [kind, piece.cells, writePlant(piece.plant), species[piece.plant.id] ?? null];
  return piece.kind === 'copper_reed' ? [kind, piece.cell, WEATHER.winds.indexOf(piece.redirect)] : [kind, piece.cell];
}

function readPiece(value: unknown, cellCount: number, species: Record<string, string>): BoardPiece {
  const data = tuple(value, 2, 4);
  const kind = member(pieceNames, data[0]);
  if (kind === 'flora' || kind === 'titan') {
    if (data.length !== 4) invalid();
    const plant = readPlant(data[2]);
    if (data[3] !== null) species[plant.id] = label(data[3]);
    return { kind, plant, cells: tuple(data[1], kind === 'titan' ? 4 : 1).map(cell => natural(cell, cellCount - 1)) };
  }
  const cell = natural(data[1], cellCount - 1);
  if (kind === 'copper_reed') {
    if (data.length !== 3) invalid();
    return { kind, cell, redirect: member(WEATHER.winds, data[2]) };
  }
  if (data.length !== 2) invalid();
  return { kind, cell };
}

function writeStep(step: ReplayStep, firstAt: number) {
  const data = [step.atMs - firstAt, weatherNames.indexOf(step.weather), WEATHER.winds.indexOf(step.wind)];
  switch (step.kind) {
    case 'scripted': return [0, ...data, step.cell];
    case 'live': return [1, ...data, step.seed];
    case 'offline': return [2, ...data, step.seed, step.epoch, bits(step.armed)];
    case 'bottle': return [3, ...data, step.seed];
    case 'queued': return [4, ...data, step.seed, step.target.cell, sources.indexOf(step.target.source),
      step.target.from ?? null, bits(step.reserved), step.inversion ? reactions.indexOf(step.inversion) : null];
  }
}

function readStep(value: unknown, firstAt: number, cellCount: number): ReplayStep {
  const data = tuple(value, 5, 10);
  const atMs = natural(firstAt + natural(data[1]));
  const weather = member(weatherNames, data[2]);
  const wind = member(WEATHER.winds, data[3]);
  const row = { atMs, weather, wind };
  switch (natural(data[0], 4)) {
    case 0:
      if (data.length !== 5 || weather === 'clear') invalid();
      return { kind: 'scripted', ...row, weather, cell: natural(data[4], cellCount - 1) };
    case 1:
    case 3:
      if (data.length !== 5 || (data[0] === 3 && weather === 'clear')) invalid();
      return { kind: data[0] === 1 ? 'live' : 'bottle', ...row, seed: label(data[4]) };
    case 2:
      if (data.length !== 7) invalid();
      return { kind: 'offline', ...row, seed: label(data[4]), epoch: natural(data[5]), armed: cells(data[6], cellCount) };
    default:
      if (data.length !== 10 || weather === 'clear') invalid();
      return { kind: 'queued', ...row, seed: label(data[4]),
        target: { cell: natural(data[5], cellCount - 1), weather, source: member(sources, data[6]),
          ...(data[7] === null ? {} : { from: natural(data[7], cellCount - 1) }) },
        reserved: cells(data[8], cellCount),
        ...(data[9] === null ? {} : { inversion: member(reactions, data[9]) }),
      };
  }
}

export function encodeStrikeLog(log: StrikeEventLog): string {
  const { initial, account, species, steps } = log;
  const atMs = steps[0]?.atMs ?? 0;
  const encoded = JSON.stringify([version, initial.rows, initial.columns, account, atMs,
    initial.pieces.map(piece => writePiece(piece, species)), steps.map(step => writeStep(step, atMs))]);
  decodeStrikeLog(encoded);
  return encoded;
}

export function decodeStrikeLog(encoded: string): StrikeEventLog {
  // V1 is intentionally printable ASCII, making length equal to encoded byte count.
  if (!encoded.length || encoded.length > MAX_STRIKE_LOG_BYTES || /[^\x20-\x7e]/.test(encoded)) invalid();
  const data = tuple(JSON.parse(encoded), 7);
  if (data[0] !== version) invalid();
  const rows = natural(data[1], 4);
  const columns = natural(data[2], 4);
  if (!((rows === 2 && columns === 2) || ((rows === 3 || rows === 4) && columns === 4))) invalid();
  const count = rows * columns;
  const species: Record<string, string> = Object.create(null);
  const initial = { rows, columns, pieces: tuple(data[5], 0, count).map(value => readPiece(value, count, species)) };
  validateBoard(initial);
  const account = label(data[3]);
  const atMs = natural(data[4]);
  const steps = tuple(data[6], 1, maxSteps).map(value => readStep(value, atMs, count));
  if (steps[0]?.atMs !== atMs || steps.some((step, index) => index > 0 && step.atMs < steps[index - 1]!.atMs)) invalid();
  return { initial, account, species, steps };
}

export function replayStrikeLog(log: StrikeEventLog): readonly StormResult[] {
  let board = log.initial;
  return log.steps.map(step => {
    const storm = { weather: step.weather, wind: step.wind };
    let result: StormResult;
    if (step.kind === 'scripted') {
      result = resolveSingleStrike(board, { cell: step.cell, weather: step.weather, source: 'weather' },
        { nowMs: step.atMs, decideShatter: () => false, fixedWeight: true }, step.wind);
    } else if (step.kind === 'offline') {
      const resolved = replayOffline({ board, queue: [] }, [{ id: step.epoch, atMs: step.atMs, seed: step.seed, storm }],
        { userId: log.account, overnightRiskHold: step.armed });
      result = { board: resolved.board, events: resolved.events.map(entry => entry.event) };
    } else {
      const options: StormOptions = {
        nowMs: step.atMs, account: log.account,
        decideShatter: candidate => offlineStream(step.seed, log.account, candidate.cell, candidate.plant.id).nextDouble() <
          candidate.plan.shatterProbability,
        weightRandom: candidate => {
          const stream = offlineStream(step.seed, log.account, candidate.cell, candidate.plant.id);
          stream.nextDouble();
          return stream.nextDouble;
        },
      };
      if (step.kind === 'queued') {
        result = resolveSingleStrike(board, step.target, { ...options, reservedArcTargets: step.reserved,
          strikeGate: candidate => candidate.cell === step.target.cell ? 'apply' : 'queue',
          ...(step.inversion === undefined ? {} : { inversion: step.inversion }),
        }, step.wind);
      } else if (step.kind === 'bottle' && step.weather !== 'clear') {
        result = unleashBottle({ jar: { weather: step.weather, expiresAtMs: step.atMs + 1 } }, board, step.wind, 'personal', options);
      } else result = resolveStorm(board, storm, options);
    }
    board = result.board;
    return result;
  });
}
