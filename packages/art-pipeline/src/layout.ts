import { SLOT_COUNT, SLOT_SIZE, type Rect, type SlotAllocator } from './atlas.js';

const BOARD_DIMENSIONS = {
  '2x2': { rows: 2, columns: 2 },
  '3x4': { rows: 3, columns: 4 },
  '4x4': { rows: 4, columns: 4 },
} as const;

/** Fraction of the front cell down to the planter's soil line, above the front rim. */
const SOIL_LINE = 0.7;

export type BoardSize = keyof typeof BOARD_DIMENSIONS;

export interface GridGeometry {
  readonly x?: number;
  readonly y?: number;
  readonly cellSize: number;
  readonly gap?: number;
}

export interface BoardOccupant {
  readonly id: string;
  readonly cellId: number;
  readonly footprint?: 1 | 2;
  /** Normalized stem anchor from the sprite artwork. Defaults to the bottom center. */
  readonly stemAnchor?: readonly [x: number, y: number];
}

export interface PlacedOccupant extends BoardOccupant {
  readonly footprintRect: Rect;
  readonly spriteRect: Rect;
  readonly sortRow: number;
}

export interface BoardLayout extends Required<GridGeometry> {
  readonly rows: number;
  readonly columns: number;
  readonly occupants: readonly PlacedOccupant[];
  readonly cells: readonly (PlacedOccupant | undefined)[];
}

export function createBoardLayout(size: BoardSize, geometry: GridGeometry, occupants: readonly BoardOccupant[]): BoardLayout {
  const dimensions = BOARD_DIMENSIONS[size];
  if (!Object.hasOwn(BOARD_DIMENSIONS, size)) throw new RangeError(`Unsupported board size ${size}`);
  const { rows, columns } = dimensions;
  const { x = 0, y = 0, cellSize, gap = 0 } = geometry;
  const stride = cellSize + gap;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(cellSize) || cellSize <= 0 ||
      !Number.isFinite(gap) || gap < 0 || !Number.isFinite(x + columns * stride) || !Number.isFinite(y + rows * stride) ||
      x + cellSize === x || y + cellSize === y) {
    throw new RangeError('Board geometry must have a finite origin, positive cell size and nonnegative gap');
  }

  const ids = new Set<string>();
  const cellCount = rows * columns;
  const cells: (PlacedOccupant | undefined)[] = Array(cellCount).fill(undefined);
  const placed: PlacedOccupant[] = [];
  for (const occupant of occupants) {
    const { id, cellId, footprint = 1, stemAnchor } = occupant;
    if (typeof id !== 'string' || id.length === 0) throw new TypeError('Occupant ID must be a nonempty string');
    if (ids.has(id)) throw new Error(`Duplicate occupant ID ${id}`);
    if (!Number.isInteger(cellId) || cellId < 0 || cellId >= cellCount || (footprint !== 1 && footprint !== 2)) {
      throw new RangeError(`Invalid cell or footprint for occupant ${id}`);
    }
    if (stemAnchor !== undefined) {
      const [stemX, stemY] = stemAnchor;
      if (stemAnchor.length !== 2 || !(stemX >= 0 && stemX <= 1 && stemY >= 0 && stemY <= 1)) {
        throw new RangeError(`Invalid stem anchor for occupant ${id}`);
      }
    }
    const row = Math.floor(cellId / columns);
    const column = cellId % columns;
    if (row + footprint > rows || column + footprint > columns) throw new RangeError(`Occupant ${id} extends out of bounds`);

    const width = footprint * cellSize + (footprint - 1) * gap;
    const footprintRect = { x: x + column * stride, y: y + row * stride, width, height: width };
    const spriteSize = width * 1.5;
    const spriteRect = {
      x: footprintRect.x + (width - spriteSize) / 2,
      y: footprintRect.y + (footprint - 1) * stride + cellSize * SOIL_LINE - spriteSize,
      width: spriteSize,
      height: spriteSize,
    };
    const placement = { ...occupant, footprintRect, spriteRect, sortRow: row + footprint - 1 };
    for (let dy = 0; dy < footprint; dy++) {
      for (let dx = 0; dx < footprint; dx++) {
        const coveredCell = cellId + dy * columns + dx;
        const existing = cells[coveredCell];
        if (existing) throw new Error(`Occupants ${existing.id} and ${id} overlap in cell ${coveredCell}`);
        cells[coveredCell] = placement;
      }
    }
    ids.add(id);
    placed.push(placement);
  }
  placed.sort((a, b) => a.sortRow - b.sortRow || a.cellId - b.cellId);
  return { rows, columns, x, y, cellSize, gap, occupants: placed, cells };
}

function pointToAxis(point: number, origin: number, count: number, cellSize: number, gap: number): number | undefined {
  const stride = cellSize + gap;
  // Compare to the same absolute cell origins as the layout to preserve fractional edges.
  for (let index = count - 1; index >= 0; index--) {
    const start = origin + index * stride;
    if (point >= start) {
      const nextStart = origin + (index + 1) * stride;
      const end = gap === 0 ? nextStart : Math.min(nextStart, start + cellSize);
      return point < end ? index : undefined;
    }
  }
  return undefined;
}

export function pointToCell(layout: BoardLayout, x: number, y: number): number | undefined {
  const column = pointToAxis(x, layout.x, layout.columns, layout.cellSize, layout.gap);
  const row = pointToAxis(y, layout.y, layout.rows, layout.cellSize, layout.gap);
  return row === undefined || column === undefined ? undefined : row * layout.columns + column;
}

export function hitTest(layout: BoardLayout, x: number, y: number): PlacedOccupant | undefined {
  const cell = pointToCell(layout, x, y);
  return cell === undefined ? undefined : layout.cells[cell];
}

export interface DrawAtlasBatch {
  /** Packed x, y, width, height. Read count sprites, each containing four floats. */
  readonly sprites: Float32Array;
  /** Packed scos, ssin, tx, ty. Transforms are relative to the source rect origin. */
  readonly transforms: Float32Array;
  readonly occupantIds: string[];
  count: number;
}

export function createDrawAtlasBatch(
  sprites = new Float32Array(SLOT_COUNT * 4),
  transforms = new Float32Array(SLOT_COUNT * 4),
): DrawAtlasBatch {
  if (sprites.length < SLOT_COUNT * 4 || transforms.length < SLOT_COUNT * 4) {
    throw new RangeError(`Draw atlas buffers must hold ${SLOT_COUNT * 4} floats each`);
  }
  const writeBytes = SLOT_COUNT * 4 * Float32Array.BYTES_PER_ELEMENT;
  if (sprites.buffer === transforms.buffer && Math.abs(sprites.byteOffset - transforms.byteOffset) < writeBytes) {
    throw new RangeError('Draw atlas sprites and transforms must not overlap');
  }
  return { sprites, transforms, occupantIds: [], count: 0 };
}

const MAX_SWAY = 0.08;

/** Persists no frame state. Pass a reusable batch and sway angles indexed by anchor cell ID. */
export function buildDrawAtlasBatch(
  layout: BoardLayout,
  atlas: Pick<SlotAllocator, 'get'>,
  batch = createDrawAtlasBatch(),
  swayRadians?: ArrayLike<number>,
): DrawAtlasBatch {
  const { sprites, transforms, occupantIds } = batch;
  let count = 0;
  for (let index = 0; index < layout.occupants.length; index++) {
    const occupant = layout.occupants[index]!;
    const slot = atlas.get(occupant.id);
    if (!slot?.hasBaked) continue;
    const offset = count * 4;
    sprites[offset] = slot.rect.x;
    sprites[offset + 1] = slot.rect.y;
    sprites[offset + 2] = slot.rect.width;
    sprites[offset + 3] = slot.rect.height;

    const rect = occupant.spriteRect;
    const scale = rect.width / SLOT_SIZE;
    const sway = swayRadians?.[occupant.cellId] ?? 0;
    let scos = scale;
    let ssin = 0;
    let tx = rect.x;
    let ty = rect.y;
    if (sway !== 0 && Number.isFinite(sway)) {
      const angle = Math.max(-MAX_SWAY, Math.min(MAX_SWAY, sway));
      const stemX = SLOT_SIZE * (occupant.stemAnchor?.[0] ?? 0.5);
      const stemY = SLOT_SIZE * (occupant.stemAnchor?.[1] ?? 1);
      scos = scale * Math.cos(angle);
      ssin = scale * Math.sin(angle);
      tx += (scale - scos) * stemX + ssin * stemY;
      ty += (scale - scos) * stemY - ssin * stemX;
    }
    transforms[offset] = scos;
    transforms[offset + 1] = ssin;
    transforms[offset + 2] = tx;
    transforms[offset + 3] = ty;
    occupantIds[count] = occupant.id;
    count++;
  }
  occupantIds.length = count;
  batch.count = count;
  return batch;
}
