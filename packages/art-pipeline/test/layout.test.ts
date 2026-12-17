import { describe, expect, it } from 'vitest';
import { SlotAllocator } from '../src/atlas.js';
import {
  buildDrawAtlasBatch, createBoardLayout, createDrawAtlasBatch, hitTest, pointToCell,
} from '../src/layout.js';

describe('board layout', () => {
  it('maps all three board sizes in row-major order', () => {
    const compact = createBoardLayout('2x2', { cellSize: 20 }, []);
    const standard = createBoardLayout('3x4', { cellSize: 20 }, []);
    const full = createBoardLayout('4x4', { cellSize: 20 }, []);
    expect(pointToCell(compact, 5, 25)).toBe(2);
    expect(pointToCell(standard, 65, 45)).toBe(11);
    expect(pointToCell(full, 65, 65)).toBe(15);
    expect(pointToCell(standard, 65, 65)).toBeUndefined();
  });

  it('anchors unclipped sprites and only hits logical cells, with half-open edges and gaps', () => {
    const layout = createBoardLayout('3x4', { x: 10, y: 20, cellSize: 20, gap: 4 }, [
      { id: 'titan', cellId: 1, footprint: 2 },
      { id: 'front', cellId: 8 },
    ]);
    const titan = layout.occupants[0]!;
    expect(titan.footprintRect).toEqual({ x: 34, y: 20, width: 44, height: 44 });
    expect(titan.spriteRect).toMatchObject({ x: 23, width: 66, height: 66 });
    for (const [x, y] of [[34, 20], [58, 20], [34, 44], [58, 44]] as const) {
      expect(hitTest(layout, x, y)?.id).toBe('titan');
    }
    for (const [x, y] of [[30, 20], [54, 20], [34, 40], [78, 44], [82, 20], [34, 64], [34, 2]] as const) {
      expect(hitTest(layout, x, y)).toBeUndefined();
    }
    expect(pointToCell(layout, 10, 20)).toBe(0);
    expect(pointToCell(layout, 9.99, 20)).toBeUndefined();
    const adjacent = createBoardLayout('2x2', { cellSize: 20 }, []);
    expect(pointToCell(adjacent, 20, 0)).toBe(1);
    expect(pointToCell(adjacent, 40, 0)).toBeUndefined();
    const fractional = createBoardLayout('2x2', { x: 5, y: 5, cellSize: 0.1 }, []);
    expect(pointToCell(fractional, 5.1, 5.1)).toBe(3);
    expect(pointToCell(fractional, 5.2, 5.1)).toBeUndefined();
  });

  it.each([0, 4])('anchors a Titan to the soil line of its front row with gap %i', gap => {
    const cellSize = 20;
    const y = 20;
    const layout = createBoardLayout('3x4', { x: 10, y, cellSize, gap }, [
      { id: 'titan', cellId: 1, footprint: 2 },
      { id: 'front', cellId: 4 },
    ]);
    const [titan, front] = layout.occupants.map(occupant => occupant.spriteRect);
    const soilLine = y + cellSize + gap + 0.7 * cellSize;
    expect(front!.y + front!.height).toBe(soilLine);
    expect(titan!.y + titan!.height).toBe(soilLine);
  });

  it('rejects overlapping, duplicate, invalid and out-of-bounds occupants', () => {
    const geometry = { cellSize: 24 };
    expect(() => createBoardLayout('3x4', geometry, [{ id: 'a', cellId: 3, footprint: 2 }])).toThrow();
    expect(() => createBoardLayout('3x4', geometry, [{ id: 'a', cellId: 9, footprint: 2 }])).toThrow();
    expect(() => createBoardLayout('3x4', geometry, [{ id: 'a', cellId: 1.5 }])).toThrow();
    expect(() => createBoardLayout('3x4', geometry, [{ id: 'a', cellId: 12 }])).toThrow();
    expect(() => createBoardLayout('3x4', geometry, [{ id: 'a', cellId: 0, footprint: 2 }, { id: 'b', cellId: 5 }])).toThrow(/overlap/i);
    expect(() => createBoardLayout('3x4', geometry, [{ id: 'a', cellId: 0 }, { id: 'a', cellId: 1 }])).toThrow(/duplicate/i);
    expect(() => createBoardLayout('3x4', { cellSize: 0 }, [])).toThrow();
  });

  it('sorts by the front row of a Titan and preserves the stem under sway', () => {
    const layout = createBoardLayout('4x4', { cellSize: 32 }, [
      { id: 'front', cellId: 8 },
      { id: 'titan', cellId: 1, footprint: 2, stemAnchor: [0.45, 0.74] },
      { id: 'back', cellId: 3 },
    ]);
    const atlas = new SlotAllocator();
    for (const id of ['front', 'titan', 'back']) {
      const slot = atlas.allocate(id, 'base')!;
      atlas.markClean(slot, slot.revision);
    }
    const buffer = createDrawAtlasBatch();
    const sway = new Float32Array(16);
    sway[1] = 0.05;
    const batch = buildDrawAtlasBatch(layout, atlas, buffer, sway);
    expect(batch).toBe(buffer);
    expect(batch.occupantIds).toEqual(['back', 'titan', 'front']);
    expect(batch.count).toBe(3);
    expect(Array.from(batch.sprites.subarray(0, 12))).toEqual([1024, 0, 512, 512, 512, 0, 512, 512, 0, 0, 512, 512]);
    const { spriteRect } = layout.occupants[1]!;
    const [scos, ssin, tx, ty] = Array.from(batch.transforms.subarray(4, 8)) as [number, number, number, number];
    expect(ssin).toBeGreaterThan(0);
    expect(tx + scos * 512 * 0.45 - ssin * 512 * 0.74).toBeCloseTo(spriteRect.x + spriteRect.width * 0.45, 5);
    expect(ty + ssin * 512 * 0.45 + scos * 512 * 0.74).toBeCloseTo(spriteRect.y + spriteRect.height * 0.74, 5);
  });

  it('writes 16 beds into one batch with caller-provided storage', () => {
    const occupants = Array.from({ length: 16 }, (_, cellId) => ({ id: `bed-${cellId}`, cellId })).reverse();
    const layout = createBoardLayout('4x4', { cellSize: 32 }, occupants);
    const atlas = new SlotAllocator();
    for (const { id } of occupants) {
      const slot = atlas.allocate(id, 'base')!;
      atlas.markClean(slot, slot.revision);
    }
    const sprites = new Float32Array(64);
    const transforms = new Float32Array(64);
    const batch = buildDrawAtlasBatch(layout, atlas, createDrawAtlasBatch(sprites, transforms));
    expect(batch.count).toBe(16);
    expect(batch.sprites).toBe(sprites);
    expect(batch.transforms).toBe(transforms);
    expect(batch.occupantIds).toEqual(Array.from({ length: 16 }, (_, cellId) => `bed-${cellId}`));
    expect(Array.from(batch.transforms.subarray(0, 3))).toEqual([48 / 512, 0, -8]);
    expect(batch.transforms[3]).toBeCloseTo(0.7 * 32 - 48, 5);
    atlas.release('bed-15');
    expect(buildDrawAtlasBatch(layout, atlas, batch).count).toBe(15);
    expect(batch.occupantIds).toHaveLength(15);
  });

  it('skips a slot until its current occupant has a bake and keeps drawing while it rebakes', () => {
    const layout = createBoardLayout('2x2', { cellSize: 32 }, [
      { id: 'first', cellId: 0 }, { id: 'next', cellId: 1 },
    ]);
    const atlas = new SlotAllocator();
    const batch = createDrawAtlasBatch();
    const first = atlas.allocate('first', 'base')!;
    expect(first.hasBaked).toBe(false);
    expect(buildDrawAtlasBatch(layout, atlas, batch).occupantIds).toEqual([]);
    atlas.markClean(first, first.revision);
    expect(first.hasBaked).toBe(true);
    atlas.allocate('first', 'bloom');
    expect(first.dirty).toBe(true);
    expect(buildDrawAtlasBatch(layout, atlas, batch).occupantIds).toEqual(['first']);

    atlas.release('first');
    const next = atlas.allocate('next', 'base')!;
    expect(next.index).toBe(first.index);
    expect(next.hasBaked).toBe(false);
    expect(buildDrawAtlasBatch(layout, atlas, batch).occupantIds).toEqual([]);
    atlas.markClean(next, next.revision);
    expect(buildDrawAtlasBatch(layout, atlas, batch).occupantIds).toEqual(['next']);
  });

  it('rejects overlapping transform and source storage', () => {
    const storage = new Float32Array(128);
    expect(() => createDrawAtlasBatch(storage.subarray(0, 64), storage.subarray(63))).toThrow(/overlap/i);
    expect(() => createDrawAtlasBatch(storage.subarray(0, 64), storage.subarray(64))).not.toThrow();
  });
});
