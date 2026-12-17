import {
  applyStrike, EngineError, isFlora, offlineStream, pieceCell, planStrike, plantAppraisal, shatterProbability, STRIKE_MATH, unleashJar,
  validateBoard, WEATHER, type Board, type BoardPiece, type Plant, type StormEvent, type StrikeCandidate, type StrikePlan, type StrikeWeather, type Wind,
} from '@bloomshock/engine';

/**
 * A self-contained run. Plants carry the engine's `experiment` provenance, which pays no Suncoins and earns
 * no discovery serial, and nothing here reads or writes the garden, the wallet or the server.
 */
export const GAUNTLET = {
  antes: 3, beds: 4, handSize: 3, jarsPerAnte: 6, weightGrams: 1_000, baseValue: 10, targets: [1_000, 2_500, 4_200], offers: 3,
  ironSkyPoints: 0.1, greedPerJar: 0.15, greedMax: 0.75, loupeMultiplier: 2,
} as const;

const strikes = ['rain', 'frost', 'lightning', 'blood_moon', 'aurora'] as const satisfies readonly StrikeWeather[];
const species = ['brinewick', 'gutter_umbel', 'rainspoon', 'sootlace_crozier', 'stormvein_orchid', 'undertow_bell', 'ferric_lantern', 'red_maw'] as const;

export const instruments = {
  storm_capacitor: { name: 'Storm Capacitor', rule: 'The first plant that would shatter each Ante survives and keeps the strike.' },
  echo_coil: { name: 'Echo Coil', rule: 'The first good reaction each Ante puts its jar back in your hand.' },
  alchemists_prism: { name: 'Alchemist’s Prism', rule: 'Bad reactions count as good ones.' },
  barometer_of_greed: { name: 'Barometer of Greed', rule: 'Each jar you fire adds 15% to your next bank, up to 75%.' },
  prismatic_loupe: { name: 'Prismatic Loupe', rule: 'A plant with five strikes banks for double.' },
  gale_vane: { name: 'Gale Vane', rule: 'Lightning ignores the wind and strikes every plant.' },
} as const;
export type InstrumentId = keyof typeof instruments;
export const instrumentIds = Object.keys(instruments) as InstrumentId[];

export const bosses = {
  iron_sky: { name: 'Iron Sky', rule: 'Every risky strike is 10 points more likely to shatter.' },
  barren_soil: { name: 'Barren Soil', rule: 'Empty beds don’t regrow.' },
} as const;
export type BossId = keyof typeof bosses;

export type GauntletPhase = 'choose' | 'play' | 'won' | 'lost';

export interface GauntletRun {
  readonly version: 1;
  readonly seed: string;
  readonly phase: GauntletPhase;
  /** Counts from 0. */
  readonly ante: number;
  readonly bosses: readonly BossId[];
  readonly board: Board;
  readonly species: Readonly<Record<string, string>>;
  readonly score: number;
  readonly total: number;
  readonly jarsLeft: number;
  readonly deck: readonly StrikeWeather[];
  readonly hand: readonly StrikeWeather[];
  readonly instruments: readonly InstrumentId[];
  readonly offers: readonly InstrumentId[];
  readonly capacitorSpent: boolean;
  readonly echoSpent: boolean;
  /** Jars fired since the last bank. */
  readonly greed: number;
  readonly shots: number;
  readonly planted: number;
}

function shuffle<T>(values: readonly T[], seed: string, scope: string): T[] {
  const random = offlineStream(seed, 'gauntlet', scope, 'shuffle').nextDouble;
  const result = [...values];
  for (let last = result.length - 1; last > 0; last--) {
    const pick = Math.floor(random() * (last + 1));
    [result[last], result[pick]] = [result[pick]!, result[last]!];
  }
  return result;
}

const has = (run: GauntletRun, id: InstrumentId) => run.instruments.includes(id);

/** The first Ante is calm. Each later one has a boss. */
export const currentBoss = (run: GauntletRun): BossId | undefined => run.ante === 0 ? undefined : run.bosses[run.ante - 1];
export const target = (run: GauntletRun) => GAUNTLET.targets[run.ante]!;

function sprout(id: string): Plant {
  return { id, provenance: 'experiment', rarity: 'common', baseValue: GAUNTLET.baseValue, weightGrams: GAUNTLET.weightGrams, strikes: [],
    checksUsed: 0, goodReactions: 0, glassShell: false, overloadUsed: false, releasedTransfers: 0 };
}

function replant(run: GauntletRun): GauntletRun {
  const pieces: BoardPiece[] = [...run.board.pieces];
  const names = { ...run.species };
  let { planted } = run;
  const taken = new Set(pieces.map(pieceCell));
  for (let cell = 0; cell < GAUNTLET.beds; cell++) {
    if (taken.has(cell)) continue;
    const id = `gauntlet-${planted}`;
    names[id] = species[planted++ % species.length]!;
    pieces.push({ kind: 'flora', cells: [cell], plant: sprout(id) });
  }
  return { ...run, planted, species: names, board: { rows: 2, columns: 2, pieces: pieces.sort((a, b) => pieceCell(a) - pieceCell(b)) } };
}

function offerInstruments(run: GauntletRun): GauntletRun {
  const open = instrumentIds.filter(id => !has(run, id));
  return { ...run, phase: 'choose', offers: shuffle(open, run.seed, `offers-${run.ante}`).slice(0, GAUNTLET.offers) };
}

function dealAnte(run: GauntletRun): GauntletRun {
  const deck = shuffle([...strikes, ...strikes], run.seed, `deck-${run.ante}`);
  return replant({ ...run, phase: 'play', offers: [], score: 0, jarsLeft: GAUNTLET.jarsPerAnte, hand: deck.slice(0, GAUNTLET.handSize),
    deck: deck.slice(GAUNTLET.handSize), capacitorSpent: false, echoSpent: false, greed: 0, board: { rows: 2, columns: 2, pieces: [] } });
}

export function startGauntlet(seed: string): GauntletRun {
  return offerInstruments({
    version: 1, seed, phase: 'choose', ante: 0, bosses: shuffle(Object.keys(bosses) as BossId[], seed, 'bosses'),
    board: { rows: 2, columns: 2, pieces: [] }, species: {}, score: 0, total: 0, jarsLeft: 0, deck: [], hand: [], instruments: [], offers: [],
    capacitorSpent: false, echoSpent: false, greed: 0, shots: 0, planted: 0,
  });
}

function expectPhase(run: GauntletRun, phase: GauntletPhase) {
  if (run.phase !== phase) throw new EngineError('GAUNTLET_ORDER', 'That isn’t available right now.');
}

export function chooseInstrument(run: GauntletRun, id: InstrumentId): GauntletRun {
  expectPhase(run, 'choose');
  if (!run.offers.includes(id)) throw new EngineError('INSTRUMENT_UNAVAILABLE', 'Pick one of the instruments on offer.');
  return dealAnte({ ...run, instruments: [...run.instruments, id] });
}

/** The one place risk is decided. The odds on screen and the roll both use it. */
function riskOf(run: GauntletRun, plan: StrikePlan): number {
  if (plan.shatterProbability === 0) return 0;
  const calmed = plan.reaction.class === 'bad' && has(run, 'alchemists_prism') ? shatterProbability(plan.depth, 'good') : plan.shatterProbability;
  return calmed > 0 && currentBoss(run) === 'iron_sky' ? Math.min(STRIKE_MATH.maxShatterPoints / 100, calmed + GAUNTLET.ironSkyPoints) : calmed;
}

type Shatters = (candidate: StrikeCandidate) => boolean;

function strikeAll(board: Board, weather: StrikeWeather, shatters: Shatters): { board: Board; events: readonly StormEvent[] } {
  const events: StormEvent[] = [];
  const pieces = board.pieces.map(piece => {
    const plan = isFlora(piece) ? planStrike(piece.plant, weather, 0) : null;
    if (!isFlora(piece) || !plan) return piece;
    const candidate: StrikeCandidate = { cell: pieceCell(piece), plant: piece.plant, plan, source: 'weather' };
    const result = applyStrike(piece.plant, plan, { nowMs: 0, fixedWeight: true, failed: plan.shatterProbability > 0 && shatters(candidate) });
    events.push({ phase: 4, kind: 'strike', candidate }, { phase: 7, kind: 'resolution', candidate, result });
    return { ...piece, plant: result.plant };
  });
  return { board: { ...board, pieces }, events };
}

function resolveJar(run: GauntletRun, weather: StrikeWeather, wind: Wind, shatters: Shatters): { board: Board; events: readonly StormEvent[] } {
  const { board, events } = weather === 'lightning' && has(run, 'gale_vane') ? strikeAll(run.board, weather, shatters)
    : unleashJar(run.board, { weather, wind }, { nowMs: 0, provenance: 'experiment', fixedWeight: true, decideShatter: shatters });
  if (!has(run, 'alchemists_prism')) return { board, events };
  const refined = new Map<string, Plant>();
  const settled = events.map((event): StormEvent => {
    if (event.kind !== 'resolution' || event.result.outcome !== 'accepted' || event.candidate.plan.reaction.class !== 'bad') return event;
    const plant = { ...event.result.plant, goodReactions: event.result.plant.goodReactions + 1 };
    refined.set(plant.id, plant);
    return { ...event, result: { ...event.result, plant } };
  });
  return { events: settled, board: { ...board, pieces: board.pieces.map(piece => isFlora(piece) && refined.has(piece.plant.id)
    ? { ...piece, plant: refined.get(piece.plant.id)! } : piece) } };
}

export interface GauntletOdds { readonly cell: number; readonly shatterPercent: number; readonly shellPercent: number }

export function gauntletOdds(run: GauntletRun, weather: StrikeWeather, wind: Wind): readonly GauntletOdds[] {
  return resolveJar(run, weather, wind, () => false).events.flatMap(event => {
    if (event.kind !== 'resolution') return [];
    const { cell, plant, plan } = event.candidate;
    const percent = Math.round(riskOf(run, plan) * 100);
    return [{ cell, shatterPercent: plant.glassShell ? 0 : percent, shellPercent: plant.glassShell ? percent : 0 }];
  });
}

const greedBonus = (run: GauntletRun) => has(run, 'barometer_of_greed') ? Math.min(GAUNTLET.greedMax, run.greed * GAUNTLET.greedPerJar) : 0;

export function bankValue(run: GauntletRun, plant: Plant): number {
  const loupe = has(run, 'prismatic_loupe') && plant.strikes.length === WEATHER.maxStrikes ? GAUNTLET.loupeMultiplier : 1;
  return Math.floor(plantAppraisal(plant) * loupe * (1 + greedBonus(run)));
}

function collect(run: GauntletRun, cell: number): GauntletRun {
  const piece = run.board.pieces.filter(isFlora).find(item => pieceCell(item) === cell);
  if (!piece) throw new EngineError('BED_EMPTY', 'There’s nothing in that bed.');
  const value = bankValue(run, piece.plant);
  return { ...run, score: run.score + value, total: run.total + value, greed: 0,
    board: { ...run.board, pieces: run.board.pieces.filter(item => item !== piece) } };
}

function settle(run: GauntletRun): GauntletRun {
  let next = run;
  const barren = currentBoss(run) === 'barren_soil';
  if (next.score < target(next) && (next.jarsLeft === 0 || (barren && !next.board.pieces.length))) {
    // Nothing left to risk. Bank the biggest plant first so a Barometer bonus lands on it.
    while (next.board.pieces.length) {
      const best = next.board.pieces.filter(isFlora).sort((a, b) => plantAppraisal(b.plant) - plantAppraisal(a.plant))[0]!;
      next = collect(next, pieceCell(best));
    }
    if (next.score < target(next)) return { ...next, phase: 'lost' };
  }
  if (next.score >= target(next)) return next.ante + 1 === GAUNTLET.antes ? { ...next, phase: 'won' } : offerInstruments({ ...next, ante: next.ante + 1 });
  return barren ? next : replant(next);
}

export function bankPlant(run: GauntletRun, cell: number): GauntletRun {
  expectPhase(run, 'play');
  return settle(collect(run, cell));
}

export function fireGauntletJar(run: GauntletRun, jar: number, wind: Wind): {
  run: GauntletRun; landed: GauntletRun; events: readonly StormEvent[]; echoed: boolean;
} {
  expectPhase(run, 'play');
  const weather = run.hand[jar];
  if (!weather) throw new EngineError('JAR_UNAVAILABLE', 'That jar is gone.');
  let { capacitorSpent } = run;
  const { board, events } = resolveJar(run, weather, wind, ({ cell, plant, plan }) => {
    const failed = offlineStream(run.seed, 'gauntlet', `${run.shots}-${cell}`, plant.id).nextDouble() < riskOf(run, plan);
    if (!failed || plant.glassShell || capacitorSpent || !has(run, 'storm_capacitor')) return failed;
    capacitorSpent = true;
    return false;
  });
  const reacted = events.some(event => event.kind === 'resolution' && event.result.outcome === 'accepted' &&
    (event.candidate.plan.reaction.class === 'good' || (event.candidate.plan.reaction.class === 'bad' && has(run, 'alchemists_prism'))));
  const echoed = reacted && !run.echoSpent && has(run, 'echo_coil');
  const hand = [...run.hand];
  const deck = [...run.deck];
  if (!echoed) {
    hand.splice(jar, 1);
    const drawn = deck.shift();
    if (drawn) hand.push(drawn);
  }
  const landed: GauntletRun = {
    ...run, capacitorSpent, echoSpent: run.echoSpent || echoed, hand, deck, jarsLeft: run.jarsLeft - Number(!echoed), greed: run.greed + 1,
    shots: run.shots + 1, board: { ...board, pieces: board.pieces.filter(piece => !isFlora(piece) || !piece.plant.terminal) },
  };
  return { events, echoed, landed, run: settle(landed) };
}

/** Saved runs come back exactly as they were. Anything unreadable starts over. */
export function restoreGauntlet(raw: string | undefined): GauntletRun | undefined {
  try {
    const run = JSON.parse(raw ?? 'null') as GauntletRun | null;
    if (run?.version !== 1 || typeof run.seed !== 'string' || !['choose', 'play', 'won', 'lost'].includes(run.phase) ||
        !Number.isInteger(run.ante) || run.ante < 0 || run.ante >= GAUNTLET.antes ||
        ![run.score, run.total, run.jarsLeft, run.greed, run.shots, run.planted].every(value => Number.isSafeInteger(value) && value >= 0) ||
        ![run.hand, run.deck].every(cards => Array.isArray(cards) && cards.every(card => strikes.includes(card))) ||
        ![run.instruments, run.offers].every(ids => Array.isArray(ids) && ids.every(id => Object.hasOwn(instruments, id))) ||
        !Array.isArray(run.bosses) || !run.bosses.every(id => Object.hasOwn(bosses, id)) || typeof run.species !== 'object' || !run.species) return;
    validateBoard(run.board);
    return run.board.rows === 2 ? run : undefined;
  } catch { return; }
}
