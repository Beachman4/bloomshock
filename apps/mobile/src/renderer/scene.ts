import {
  buildDrawAtlasBatch, createBoardLayout,
  type BoardSize, type SlotAllocator,
} from '@bloomshock/art-pipeline';
import { geneArtKey, type GenePattern, type GeneVariant } from '@bloomshock/engine';
import { artReactions, artRecipe, speciesArtId } from './species';
import { bucketSize, type Breakage, type WeightBucket } from './breakage';
import type { ConservatoryOccupant } from './types';
import type { WingId } from './wing-ironwork';

export interface SpriteSource { readonly id: string; readonly key: string; readonly artId: string; readonly reactions: ReturnType<typeof artReactions>;
  readonly weightBucket?: WeightBucket; readonly gene?: GeneVariant | undefined; readonly genePattern?: GenePattern | undefined }

export function spriteSources(occupants: readonly ConservatoryOccupant[]): readonly SpriteSource[] {
  return occupants.map(occupant => {
    const artId = occupant.supportKind ?? (occupant.kind === 'titan' || occupant.footprint === 2 ? 'starfruit_titan'
      : speciesArtId(occupant.speciesId, occupant.rarity));
    const reactions = artReactions(occupant.reactions);
    const { weightBucket } = occupant;
    // Support pieces never carry a gene; only flora foliage is pigmented.
    const gene = occupant.supportKind ? undefined : occupant.gene;
    return { id: occupant.id, artId, reactions, key: spriteKey(artId, reactions, weightBucket, gene, occupant.genePattern),
      ...(weightBucket ? { weightBucket } : {}),
      ...(gene ? { gene, ...(occupant.genePattern === undefined ? {} : { genePattern: occupant.genePattern }) } : {}) };
  });
}

/** Bounded cache key: art × reactions × weight bucket × gene ('', hm0–hm3, gh). Fits the 16-slot atlas like any sprite. */
export function spriteKey(artId: string, reactions: readonly string[], weightBucket: WeightBucket = 'under10',
  gene?: GeneVariant | null, genePattern?: GenePattern | null): string {
  const geneKey = geneArtKey(gene, genePattern);
  return [artId, ...reactions, ...(weightBucket === 'under10' ? [] : [weightBucket]), ...(geneKey ? [geneKey] : [])].join('-');
}

export function pillarInset(width: number, archScale = 1) {
  // The arch recipe's widest pillar collar reaches x=74, plus its 2-unit half stroke.
  return width * (archScale * 76 / 1080 - (archScale - 1) / 2);
}

function visibleGrid(size: BoardSize, unlocked?: readonly number[]) {
  const columns = size === '2x2' ? 2 : 4;
  const rows = Number(size[0]);
  const active = Array.from({ length: rows * columns }, (_, cell) => unlocked === undefined || unlocked.includes(cell));
  const visibleRows = Array.from({ length: rows }, (_, row) => row)
    .filter(row => active.slice(row * columns, (row + 1) * columns).some(Boolean));
  return { columns, rows, active, visibleRows };
}

export function visibleGridLabel(size: BoardSize, unlocked?: readonly number[], occupied?: ReadonlySet<number>) {
  const { visibleRows, columns, active } = visibleGrid(size, unlocked);
  return { grid: `${visibleRows.length} × ${columns}`,
    openBeds: active.filter((open, cell) => open && !occupied?.has(cell)).length };
}

export function boardScene(size: BoardSize, width: number, height: number, occupants: readonly ConservatoryOccupant[],
  sources = spriteSources(occupants), unlocked?: readonly number[], breakage: readonly Breakage[] = [], wing?: WingId) {
  const { columns, rows, active, visibleRows } = visibleGrid(size, unlocked);
  const close = size === '2x2' && unlocked !== undefined && visibleRows.length === 1;
  const visibleCount = Math.max(1, visibleRows.length);
  const gap = columns === 2 ? 6 : 4;
  const archScale = columns === 4 ? 1.12 : 1;
  const inset = pillarInset(width, archScale) + 5;
  const compact = height < width * 0.75;
  const cellSize = Math.max(1, Math.min((width - 2 * inset - (columns - 1) * gap) / (columns + 0.26),
    height / (visibleCount * 1.18 + (compact ? 0.68 : close ? 0.6 : 0.45))));
  const frontY = height * (close ? 0.64 : 0.88) - cellSize * 0.82;
  const depthCount = Math.max(1, visibleCount - 1);
  const strideY = columns === 4 && !compact
    ? Math.min((frontY - height * 0.18) / depthCount,
      Math.max(cellSize * 1.18, height * (visibleCount < 3 ? 0.35 : 0.46) / depthCount))
    : cellSize * 1.18;
  const stages = Array.from({ length: rows }, (_, row) => {
    const index = visibleRows.indexOf(row);
    const depth = index < 0 ? rows - row - 1 : visibleCount - index - 1;
    const scale = 1 - depth * 0.048;
    const s = cellSize * scale;
    const step = (cellSize + gap) * scale;
    return { row, depth, x: (width - (s + (columns - 1) * step)) / 2, y: frontY - depth * strideY, s, step };
  });
  const trays = stages.flatMap(stage => Array.from({ length: columns }, (_, column) => ({
    x: stage.x + stage.step * column, y: stage.y, width: stage.s, height: stage.s,
  })));
  const hitRects = trays.map(tray => ({ x: tray.x, y: tray.y + tray.height * 0.18,
    width: tray.width, height: tray.height * 0.72 }));
  const benches = stages.flatMap(stage => {
    const cells = Array.from({ length: columns }, (_, column) => stage.row * columns + column);
    if (!cells.some(cell => active[cell])) return [];
    const first = trays[cells[0]!]!;
    const last = trays[cells[cells.length - 1]!]!;
    const x = first.x - stage.s * 0.10;
    const right = last.x + last.width + stage.s * 0.10;
    const lip = stage.y + stage.s * 0.91;
    const floor = stage.depth === 0 ? height * (close ? 0.94 : 0.98)
      : Math.min(height * 0.95, lip + stage.s * 0.55);
    const apron = stage.s * (columns === 4 ? 0.15 : 0.10);
    return [{ cells, x, right, lip, floor, apron, size: stage.s, depth: stage.depth }];
  });
  const logical = createBoardLayout(size, { cellSize, gap }, occupants.map((occupant, index) => ({
    id: occupant.id, cellId: occupant.cellId, footprint: occupant.footprint ?? (occupant.kind === 'titan' ? 2 : 1),
    stemAnchor: artRecipe(sources[index]!.artId)?.anchors?.stem_anchor ?? [0.5, 1],
  })));
  const recipes = new Map(sources.map(source => [source.id, artRecipe(source.artId)]));
  const sizes = new Map(occupants.map(occupant => [occupant.id, bucketSize(occupant.weightBucket)]));
  const strikes = new Map(occupants.map(occupant => [occupant.id, occupant.strikes]));
  const placed = logical.occupants.map(occupant => {
    const recipe = recipes.get(occupant.id);
    const anchors = recipe?.anchors;
    const footprint = occupant.footprint ?? 1;
    const first = hitRects[occupant.cellId]!;
    const rear = footprint - 1;
    const left = hitRects[occupant.cellId + rear * columns]!;
    const right = hitRects[occupant.cellId + rear * (columns + 1)]!;
    const rearRight = hitRects[occupant.cellId + rear]!;
    const front = trays[occupant.cellId + rear * columns]!;
    const extent = right.x + right.width - left.x;
    const bottom = front.y + front.height * 0.69;
    const previousCell = occupant.cellId - columns;
    const previous = active[previousCell] ? trays[previousCell] : undefined;
    const headroom = previous ? bottom - (previous.y + previous.height * 0.86) : bottom;
    const hero = recipe?.id === 'starfruit_titan';
    const plantScale = columns === 4 && !compact ? Math.min(1.9, strideY / cellSize) : 1;
    const size = sizes.get(occupant.id)!;
    const spriteSize = close
      ? Math.min(bottom - height * 0.12, front.width * (hero ? 1.96 : 1.68) * size)
      : Math.max(1, Math.min(headroom - (!previous && columns === 4 ? height * 0.065 : 0), (footprint === 2 ? extent : front.width * 1.06 * plantScale) * size));
    const centerX = left.x + (extent - spriteSize) / 2;
    const spriteX = (close || plantScale > 1) && recipe ? recipe.layers.reduce((position, { bounds: [artX, , artWidth] }) =>
      Math.min(width - inset - (artX + artWidth) * spriteSize, Math.max(inset - artX * spriteSize, position)),
    centerX) : centerX;
    const x = Math.min(first.x, left.x);
    const artId = recipe?.id;
    const sways = artId !== 'copper_reed' && artId !== 'mist_fern' && artId !== 'canopy';
    return { ...occupant, sways, footprintRect: { x, y: first.y, width: Math.max(right.x + right.width, rearRight.x + rearRight.width) - x,
      height: left.y + left.height - first.y },
    spriteRect: { x: spriteX, y: bottom - spriteSize, width: spriteSize, height: spriteSize },
    crownTop: bottom - spriteSize + Math.min(...(recipe?.layers.map(layer => layer.bounds[1]) ?? [0])) * spriteSize,
    heart: anchors && { x: spriteX + anchors.crown_anchor[0] * spriteSize,
      y: bottom - (1 - anchors.crown_anchor[1]) * spriteSize },
    depth: stages[occupant.sortRow]!.depth, strikes: strikes.get(occupant.id) };
  });
  const byId = new Map(placed.map(occupant => [occupant.id, occupant]));
  return { ...logical, occupants: placed, cells: logical.cells.map(occupant => occupant && byId.get(occupant.id)),
    trays, hitRects, active, benches, close, archScale, breakage, wing };
}

export type BoardScene = ReturnType<typeof boardScene>;

export function tierMounts(benches: BoardScene['benches']) {
  return benches.flatMap((upper, index) => {
    const lower = benches[index + 1];
    const bottom = lower?.lip ?? upper.floor;
    const gauge = Math.max(2, upper.size * 0.065);
    return (['x', 'right'] as const).map(edge => {
      const sign = edge === 'x' ? -1 : 1;
      const x = upper[edge] - sign * gauge * 0.50;
      const foot = lower ? lower[edge] - sign * gauge * 0.50 : x + sign * gauge * 0.65;
      const y = upper.lip - gauge * 2.1;
      const rail = `M${x - gauge} ${y}H${x + gauge}L${foot + gauge * 0.63} ${bottom}H${foot - gauge * 0.63}Z`;
      const bracket = `M${x} ${upper.lip}l${-sign * gauge * 4.3} 0q${sign * gauge * 3.1} ${gauge * 0.55} ${sign * gauge * 4.3} ${gauge * 4.3}Z`;
      const shoe = `M${foot - gauge * 1.55} ${bottom - gauge * 0.8}h${gauge * 3.1}v${gauge * 0.8}h-${gauge * 3.1}Z`;
      return { x, y, bottom, foot, gauge, lip: upper.lip, rail, bracket, shoe };
    });
  });
}

export function boardCellAt(layout: BoardScene, x: number, y: number): number | undefined {
  const cell = layout.hitRects.findIndex((rect, index) => layout.active[index] &&
    x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height);
  return cell < 0 ? undefined : layout.cells[cell]?.cellId ?? cell;
}

export function displayBatch(layout: BoardScene, slots: Pick<SlotAllocator, 'get'>) {
  const batch = buildDrawAtlasBatch(layout, slots);
  const occupants = new Map(layout.occupants.map(occupant => [occupant.id, occupant]));
  return batch.occupantIds.map((id, index) => {
    const { stemAnchor = [0.5, 1], cellId, depth, sways } = occupants.get(id)!;
    const [x, y, width, height] = batch.sprites.subarray(index * 4, index * 4 + 4);
    const [scale, , tx, ty] = batch.transforms.subarray(index * 4, index * 4 + 4);
    return { id, cellId, depth, sways, x: x!, y: y!, width: width!, height: height!, scale: scale!,
      tx: tx!, ty: ty!, stemX: stemAnchor[0] * width!, stemY: stemAnchor[1] * height! };
  });
}

export function spriteSway(time: number, cell: number, depth: number, direction: number) {
  'worklet';
  const phase = cell * 0.5;
  return (0.021 * Math.sin(1.25 * time + phase) + 0.007 * Math.sin(2.1 * time + 1.7 * phase)) * (1 - 0.08 * depth) * direction;
}

export function spriteTransform(sprite: Pick<ReturnType<typeof displayBatch>[number], 'scale' | 'tx' | 'ty' | 'stemX' | 'stemY'>, angle: number) {
  'worklet';
  const { scale, tx, ty, stemX, stemY } = sprite;
  const cosine = Math.cos(angle) * scale;
  const sine = Math.sin(angle) * scale;
  return [cosine, sine, tx + (scale - cosine) * stemX + sine * stemY,
    ty + (scale - cosine) * stemY - sine * stemX] as const;
}
