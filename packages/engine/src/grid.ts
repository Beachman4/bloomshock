import { SPECIES_RULES, WEATHER, type SpeciesArtId } from './constants.js';
import { applyStrike, planStrike, utcDay } from './chemistry.js';
import type { StrikePlan, StrikeResult } from './chemistry.js';
import { EngineError } from './errors.js';
import type { Board, BoardPiece, CellId, Plant, PlantProvenance, RandomSource, ReactionId, Storm, StrikeWeather, Wind } from './types.js';

export type FloraPiece = Extract<BoardPiece, { plant: Plant }>;

export function isFlora(piece: BoardPiece): piece is FloraPiece {
  return 'plant' in piece;
}

export function pieceCell(piece: BoardPiece): CellId {
  return isFlora(piece) ? Math.min(...piece.cells) : piece.cell;
}

const vectors = { N: [-1, 0], S: [1, 0], E: [0, 1], W: [0, -1] } as const;

function offset(board: Board, cell: CellId, row: number, column: number): CellId | undefined {
  const r = Math.floor(cell / board.columns) + row;
  const c = cell % board.columns + column;
  return r >= 0 && r < board.rows && c >= 0 && c < board.columns ? r * board.columns + c : undefined;
}

function validateAndIndex(board: Board): (BoardPiece | undefined)[] {
  if (!((board.rows === 2 && board.columns === 2) ||
    ((board.rows === 3 || board.rows === 4) && board.columns === 4))) {
    throw new EngineError('INVALID_BOARD_SIZE', 'Expected a 2×2, 3×4, or 4×4 board.');
  }
  const cells: (BoardPiece | undefined)[] = Array(board.rows * board.columns).fill(undefined);
  const ids = new Set<string>();
  for (const piece of board.pieces) {
    const footprint = isFlora(piece) ? piece.cells : [piece.cell];
    if (footprint.length !== (piece.kind === 'titan' ? 4 : 1)) throw new EngineError('INVALID_FOOTPRINT', 'Wrong footprint size.');
    for (const cell of footprint) {
      if (!Number.isInteger(cell) || cell < 0 || cell >= cells.length || cells[cell]) {
        throw new EngineError('INVALID_CELL', 'Pick a free bed.');
      }
      cells[cell] = piece;
    }
    if (piece.kind === 'titan') {
      const anchor = pieceCell(piece);
      if (!footprint.includes(anchor + 1) || !footprint.includes(anchor + board.columns) ||
          !footprint.includes(anchor + board.columns + 1) || anchor % board.columns === board.columns - 1) {
        throw new EngineError('INVALID_TITAN', 'Titan needs a clear 2×2 space.');
      }
    }
    if (isFlora(piece)) {
      if (ids.has(piece.plant.id)) throw new EngineError('DUPLICATE_PLANT', 'Plant IDs must be unique.');
      ids.add(piece.plant.id);
    }
    if (piece.kind === 'copper_reed' && !WEATHER.winds.includes(piece.redirect)) {
      throw new EngineError('INVALID_WIND', 'Point the Reed north, south, east or west.');
    }
  }
  return cells.map(piece => piece && isFlora(piece) && piece.plant.terminal ? undefined : piece);
}

export function validateBoard(board: Board): void {
  validateAndIndex(board);
}

export interface StrikeCandidate {
  readonly cell: CellId;
  readonly plant: Plant;
  readonly plan: StrikePlan;
  readonly source: 'fern' | 'weather' | 'arc';
  readonly from?: CellId;
}

export interface StormOptions {
  readonly nowMs: number;
  readonly decideShatter: (candidate: StrikeCandidate) => boolean;
  readonly strikeGate?: (candidate: StrikeCandidate) => 'apply' | 'skip' | 'queue';
  readonly weightRandom?: (candidate: StrikeCandidate) => RandomSource;
  readonly fixedWeight?: boolean;
  readonly season?: 'S1' | 'S2' | 'S3';
  readonly inversion?: ReactionId;
  readonly account?: string;
  readonly reservedArcTargets?: readonly CellId[];
  /** Opt in only when resolving the open garden. Standardized trays have no species. */
  readonly openGardenArt?: (plant: Plant) => SpeciesArtId;
}

export type StormEvent =
  | { readonly phase: 1; readonly kind: 'fern'; readonly cell: CellId; readonly from: CellId }
  | { readonly phase: 2; readonly kind: 'shield'; readonly cell: CellId; readonly from: CellId }
  | { readonly phase: 3; readonly kind: 'bolt'; readonly cell: CellId; readonly redirect?: CellId; readonly outcome: 'hit' | 'absorbed' | 'fizzle' }
  | { readonly phase: 1 | 4 | 6; readonly kind: 'strike' | 'skip' | 'queue'; readonly candidate: StrikeCandidate }
  | { readonly phase: 1 | 5 | 6; readonly kind: 'reaction'; readonly candidate: StrikeCandidate }
  | { readonly phase: 1 | 7; readonly kind: 'resolution'; readonly candidate: StrikeCandidate; readonly result: StrikeResult };

export interface StormResult {
  readonly board: Board;
  readonly events: readonly StormEvent[];
}

function neighbors(board: Board, cell: CellId): CellId[] {
  return Object.values(vectors).flatMap(([r, c]) => {
    const next = offset(board, cell, r, c);
    return next === undefined ? [] : [next];
  });
}

function canopyCoverage(board: Board, pieces: readonly BoardPiece[], wind: Wind) {
  const [wr, wc] = vectors[wind];
  const shields: { cell: CellId; from: CellId }[] = [];
  for (const piece of pieces) {
    if (piece.kind !== 'canopy') continue;
    const cell = offset(board, piece.cell, -wr, -wc);
    if (cell !== undefined) shields.push({ cell, from: piece.cell });
  }
  return shields.sort((a, b) => a.cell - b.cell);
}

export interface StrikeTarget {
  readonly cell: CellId;
  readonly weather: StrikeWeather;
  readonly source: StrikeCandidate['source'];
  readonly from?: CellId;
}

function resolve(board: Board, storm: Storm, options: StormOptions, single?: StrikeTarget, bottled = false,
  provenance: PlantProvenance = 'ordinary'): StormResult {
  utcDay(options.nowMs);
  const cells = validateAndIndex(board);
  if (!WEATHER.winds.includes(storm.wind) || !Object.hasOwn(WEATHER.odds, storm.weather)) {
    throw new EngineError('INVALID_STORM', 'Expected a supported weather and wind.');
  }
  if (storm.weather === 'clear') return { board, events: [] };
  const weather = storm.weather;
  // Filter before spatial targeting. A strike gate alone would still let another garden
  // block a lane, attract an arc or redirect a bolt through a support piece.
  const eligible = (piece: BoardPiece) => {
    if (!isFlora(piece)) return provenance === 'ordinary';
    return (piece.plant.provenance ?? 'ordinary') === provenance &&
      (provenance !== 'first_front' || (piece.kind === 'flora' && piece.plant.rarity === 'common'));
  };
  for (const [index, piece] of cells.entries()) if (piece && !eligible(piece)) cells[index] = undefined;
  const pieces = board.pieces.filter(eligible).sort((a, b) => pieceCell(a) - pieceCell(b));
  const flora = pieces.filter(isFlora);
  const plants = new Map(flora.map(piece => [pieceCell(piece), piece.plant]));
  const rules = new Map<CellId, typeof SPECIES_RULES[keyof typeof SPECIES_RULES]>();
  if (provenance === 'ordinary' && !options.fixedWeight && options.openGardenArt) {
    for (const piece of flora) {
      const plant = piece.plant;
      if (plant.terminal || (plant.weatherFrozen ?? plant.harvestDisabled) || (plant.readyAtMs ?? 0) > options.nowMs) continue;
      const art = options.openGardenArt(plant);
      if (Object.hasOwn(SPECIES_RULES, art)) rules.set(pieceCell(piece), SPECIES_RULES[art as keyof typeof SPECIES_RULES]);
    }
  }
  const clockwise = { N: 'E', E: 'S', S: 'W', W: 'N' } as const;
  const wind = [...rules.values()].includes('clockwise_wind') ? clockwise[storm.wind] : storm.wind;
  const events: StormEvent[] = [];
  const occupied = new Set(options.reservedArcTargets);

  const stage = (target: StrikeTarget, phase: 1 | 4 | 6): StrikeCandidate | undefined => {
    const plant = plants.get(target.cell);
    if (!plant) return;
    const plan = planStrike(plant, target.weather, options.nowMs, options.inversion);
    if (!plan) return;
    const { cell, source, from } = target;
    const candidate: StrikeCandidate = { cell, plant, plan, source, ...(from === undefined ? {} : { from }) };
    const gate = options.strikeGate?.(candidate) ?? 'apply';
    events.push({ phase, kind: gate === 'apply' ? 'strike' : gate, candidate });
    if (phase !== 1 && gate !== 'skip') occupied.add(candidate.cell);
    return gate === 'apply' ? candidate : undefined;
  };

  const settle = (candidate: StrikeCandidate, phase: 1 | 7) => {
    const failed = candidate.plan.shatterProbability > 0 && options.decideShatter(candidate);
    let random: RandomSource | undefined;
    const result = applyStrike(candidate.plant, candidate.plan, {
      nowMs: options.nowMs, failed,
      ...(options.fixedWeight === undefined ? {} : { fixedWeight: options.fixedWeight }),
      ...(options.weightRandom ? { random: () => (random ??= options.weightRandom!(candidate))() } : {}),
      ...(options.account === undefined ? {} : { account: options.account }),
    });
    plants.set(candidate.cell, result.plant);
    events.push({ phase, kind: 'resolution', candidate, result });
  };

  const targets: StrikeTarget[] = [];
  const [wr, wc] = vectors[wind];
  const downwind = (cell: CellId) => offset(board, cell, -wr, -wc);
  const windward = (cell: CellId) => offset(board, cell, wr, wc);
  const shields = canopyCoverage(board, pieces, wind);
  for (const [from, rule] of rules) {
    const cell = downwind(from);
    if (rule === 'shelter_downwind' && cell !== undefined) shields.push({ cell, from });
  }
  shields.sort((a, b) => a.cell - b.cell);
  const covered = new Set(shields.map(({ cell }) => cell));
  const shielded = (cell: CellId) => {
    const occupant = cells[cell];
    if (occupant?.kind !== 'titan') return covered.has(cell);
    return covered.has(cell) || occupant.cells
      .filter(part => !occupant.cells.includes(windward(part) ?? -1))
      .every(part => covered.has(part));
  };
  if (single) {
    targets.push(single);
  } else {
    const ferns = new Map<CellId, CellId>();
    for (const piece of pieces) {
      if (bottled || piece.kind !== 'mist_fern') continue;
      for (const cell of neighbors(board, piece.cell)) {
        const occupant = cells[cell];
        if (!occupant || !isFlora(occupant) || occupant.plant.strikes.length !== 0) continue;
        const anchor = pieceCell(occupant);
        if (!ferns.has(anchor)) ferns.set(anchor, piece.cell);
      }
    }

    for (const [cell, from] of [...ferns].sort(([a], [b]) => a - b)) {
      events.push({ phase: 1, kind: 'fern', cell, from });
      const candidate = stage({ cell, weather: 'rain', source: 'fern', from }, 1);
      if (candidate) settle(candidate, 1);
    }

    const edge = cells.map((_, cell) => cell).filter(cell => windward(cell) === undefined);
    for (const shield of shields) events.push({ phase: 2, kind: 'shield', ...shield });

    const hit = new Set<CellId>();
    const add = (cell: CellId | undefined) => {
      const piece = cell === undefined ? undefined : cells[cell];
      if (cell === undefined || !piece || !isFlora(piece) || shielded(cell)) return false;
      hit.add(pieceCell(piece));
      return true;
    };

    if (weather === 'lightning') {
      const bolts: CellId[] = [];
      for (const start of edge) {
        let best: CellId | undefined;
        let bestStacks = -1;
        for (let cell: CellId | undefined = start; cell !== undefined; cell = downwind(cell)) {
          const piece = cells[cell];
          if (!piece || shielded(cell)) continue;
          const stacks = isFlora(piece) ? plants.get(pieceCell(piece))!.strikes.length : 0;
          if (stacks > bestStacks) {
            best = cell;
            bestStacks = stacks;
          }
          if (options.season !== 'S3') break;
        }
        if (best !== undefined) bolts.push(best);
      }
      for (const cell of bolts.sort((a, b) => a - b)) {
        const piece = cells[cell]!;
        if (piece.kind === 'copper_reed') {
          const [r, c] = vectors[piece.redirect];
          const redirect = offset(board, cell, r, c);
          events.push({
            phase: 3, kind: 'bolt', cell, outcome: add(redirect) ? 'hit' : 'fizzle',
            ...(redirect === undefined ? {} : { redirect }),
          });
        } else {
          events.push({ phase: 3, kind: 'bolt', cell, outcome: add(cell) ? 'hit' : 'absorbed' });
        }
      }
    } else if (weather === 'frost') {
      for (const cell of edge) {
        if (!add(cell) || rules.get(cell) === 'stop_frost') continue;
        if (options.season === 'S2') {
          add(offset(board, cell, -wr + wc, -wc + wr));
          add(offset(board, cell, -wr - wc, -wc - wr));
        } else {
          add(downwind(cell));
        }
      }
    } else {
      for (let cell = 0; cell < cells.length; cell++) add(cell);
    }
    for (const cell of [...hit].sort((a, b) => a - b)) targets.push({ cell, weather, source: 'weather' });
  }

  const direct = targets.flatMap(target => {
    const candidate = stage(target, 4);
    return candidate ? [candidate] : [];
  });
  for (const candidate of direct) events.push({ phase: 5, kind: 'reaction', candidate });

  const arcs: StrikeCandidate[] = [];
  for (const candidate of direct) {
    if (candidate.plan.reaction.id !== 'conducted' || candidate.source === 'arc') continue;
    const origin = cells[candidate.cell];
    if (!origin || !isFlora(origin)) continue;
    const adjacent = new Set(origin.cells.flatMap(cell => neighbors(board, cell)).flatMap(cell => {
      const piece = cells[cell];
      return piece && isFlora(piece) && !shielded(cell) ? [pieceCell(piece)] : [];
    }));
    const rule = rules.get(candidate.cell);
    if (rule === 'diagonal_arc') {
      for (const r of [-1, 1]) for (const c of [-1, 1]) {
        const cell = offset(board, candidate.cell, r, c);
        if (cell === undefined) continue;
        const piece = cells[cell];
        if (piece && isFlora(piece) && !shielded(cell)) adjacent.add(pieceCell(piece));
      }
    }
    const draw = (cell: CellId) => Number(rules.get(cell) === 'draw_arc');
    const arcTargets = [...adjacent].sort((a, b) => draw(b) - draw(a) || a - b).filter(target => {
      if (target === candidate.cell || occupied.has(target)) return false;
      const plant = plants.get(target)!;
      return plant.strikes.at(-1) === 'rain' && planStrike(plant, 'lightning', options.nowMs, options.inversion);
    });
    for (const cell of arcTargets.slice(0, rule === 'double_arc' ? 2 : 1)) {
      const arc = stage({ cell, weather: 'lightning', source: 'arc', from: candidate.cell }, 6);
      if (!arc) continue;
      events.push({ phase: 6, kind: 'reaction', candidate: arc });
      arcs.push(arc);
    }
  }

  for (const candidate of [...direct, ...arcs].sort((a, b) => a.cell - b.cell)) settle(candidate, 7);
  return {
    board: { ...board, pieces: board.pieces.map(piece => isFlora(piece) && eligible(piece)
      ? { ...piece, plant: plants.get(pieceCell(piece))! } : piece) },
    events,
  };
}

export function resolveStorm(board: Board, storm: Storm, options: StormOptions): StormResult {
  return resolve(board, storm, options);
}

/** The caller owns the rack and hand revision. A missing scope must never default to an ordinary jar. */
export function unleashJar(board: Board, storm: { weather: StrikeWeather; wind: Wind },
  options: StormOptions & { readonly provenance: PlantProvenance }): StormResult {
  if (!['ordinary', 'first_front', 'experiment'].includes(options.provenance) || !isStrikeWeather(storm.weather)) {
    throw new EngineError('INVALID_STORM', 'Expected a scoped jar with non-clear weather.');
  }
  return resolve(board, storm, options, undefined, true, options.provenance);
}

function isStrikeWeather(weather: Storm['weather']): weather is StrikeWeather {
  return weather !== 'clear' && Object.hasOwn(WEATHER.odds, weather);
}

/** The queued strike already passed spatial targeting in its recorded epoch. */
export function resolveSingleStrike(board: Board, target: StrikeTarget, options: StormOptions, wind: Wind = 'N'): StormResult {
  return resolve(board, { weather: target.weather, wind }, options, target);
}

/** Conservative spatial dependency groups for exact Daily Storm enumeration. */
export function stormPlantGroups(board: Board, storms: readonly Storm[], possibleWet: ReadonlySet<CellId>): FloraPiece[][] {
  const cells = validateAndIndex(board);
  const live = board.pieces.filter(isFlora).filter(piece => !piece.plant.terminal);
  const parents = new Map(live.map(piece => [pieceCell(piece), pieceCell(piece)]));
  const root = (start: CellId) => {
    let cell = start;
    while (parents.get(cell) !== cell) cell = parents.get(cell)!;
    return cell;
  };
  const connect = (a: BoardPiece | undefined, b: BoardPiece | undefined) => {
    if (a && b && isFlora(a) && isFlora(b)) parents.set(root(pieceCell(a)), root(pieceCell(b)));
  };
  for (const storm of storms) {
    const [wr, wc] = vectors[storm.wind];
    const onEdge = (cell: CellId) => offset(board, cell, wr, wc) === undefined;
    if (storm.weather === 'frost') {
      for (let cell = 0; cell < cells.length; cell++) {
        const next = offset(board, cell, -wr, -wc);
        if (onEdge(cell) && next !== undefined) connect(cells[cell], cells[next]);
      }
    }
    if (storm.weather !== 'lightning') continue;
    for (let edge = 0; edge < cells.length; edge++) {
      if (!onEdge(edge)) continue;
      const lane: BoardPiece[] = [];
      for (let cell: CellId | undefined = edge; cell !== undefined; cell = offset(board, cell, -wr, -wc)) {
        const piece = cells[cell];
        if (piece && isFlora(piece)) lane.push(piece);
        if (piece?.kind === 'copper_reed') {
          const [r, c] = vectors[piece.redirect];
          const target = offset(board, cell, r, c);
          const neighbor = target === undefined ? undefined : cells[target];
          if (neighbor && isFlora(neighbor)) lane.push(neighbor);
        }
      }
      for (const piece of lane) connect(lane[0], piece);
    }
    for (const piece of live) {
      if (!possibleWet.has(pieceCell(piece))) continue;
      for (const cell of piece.cells.flatMap(part => neighbors(board, part))) {
        const neighbor = cells[cell];
        if (neighbor && isFlora(neighbor) && possibleWet.has(pieceCell(neighbor))) connect(piece, neighbor);
      }
    }
  }
  const groups = new Map<CellId, FloraPiece[]>();
  for (const piece of live) {
    const key = root(pieceCell(piece));
    const group = groups.get(key);
    if (group) group.push(piece);
    else groups.set(key, [piece]);
  }
  return [...groups.values()];
}

export type BottleMode = 'personal' | 'daily_storm' | 'championship' | 'guild_cup' | 'open_exhibition';

export interface BottleState {
  readonly lastBottledDay?: number;
  readonly jar?: { readonly weather: StrikeWeather; readonly expiresAtMs: number };
}

function checkBottleMode(mode: BottleMode): void {
  if (mode !== 'personal' && mode !== 'open_exhibition') {
    throw new EngineError('BOTTLE_DISABLED', 'You can’t use bottled storms here.');
  }
}

export function bottleStorm(state: BottleState, active: Storm, nowMs: number, mode: BottleMode): BottleState {
  checkBottleMode(mode);
  const day = utcDay(nowMs);
  if (!WEATHER.winds.includes(active.wind) || !Object.hasOwn(WEATHER.odds, active.weather)) {
    throw new EngineError('INVALID_STORM', 'Expected a supported weather and wind.');
  }
  if (active.weather === 'clear' || day <= (state.lastBottledDay ?? -1) || (state.jar && state.jar.expiresAtMs > nowMs)) {
    throw new EngineError('BOTTLE_UNAVAILABLE', 'You need an active storm and an empty jar. You can bottle one storm a day.');
  }
  return { lastBottledDay: day, jar: { weather: active.weather, expiresAtMs: nowMs + WEATHER.bottle.expiryHours * 3_600_000 } };
}

export function unleashBottle(state: BottleState, board: Board, wind: Wind, mode: BottleMode, options: StormOptions) {
  checkBottleMode(mode);
  utcDay(options.nowMs);
  if (!state.jar || state.jar.expiresAtMs <= options.nowMs) throw new EngineError('BOTTLE_EMPTY', 'There’s no storm in your jar.');
  return {
    ...resolve(board, { weather: state.jar.weather, wind }, options, undefined, true),
    bottle: state.lastBottledDay === undefined ? {} : { lastBottledDay: state.lastBottledDay },
  };
}
