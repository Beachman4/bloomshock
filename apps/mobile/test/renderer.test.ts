import { describe, expect, it } from 'vitest';
import { SlotAllocator } from '@bloomshock/art-pipeline';
import { AtlasBaker } from '../src/renderer/atlas-baker';
import { appraisalPopLayout } from '../src/renderer/appraisal-layout';
import { boardCellAt, boardScene, displayBatch, pillarInset, spriteSources, spriteTransform, type SpriteSource } from '../src/renderer/scene';
import { arcPath, bedPoint, incomingEdge, strikePoint, windTravelIcon, windVector } from '../src/renderer/storm-geometry';
import { speciesArtId } from '../src/renderer/species';
import type { ConservatoryOccupant } from '../src/renderer/types';

const titan: ConservatoryOccupant = { id: 'titan', cellId: 4, speciesId: 'titan', rarity: 'mythic', kind: 'titan' };
const reed: ConservatoryOccupant = { id: 'reed', cellId: 12, speciesId: 'copper_reed', rarity: 'common', kind: 'copper_reed' };
const specimen: ConservatoryOccupant = { id: 'orchid', cellId: 2, speciesId: 'stormvein_orchid', rarity: 'rare', reactions: ['eclipse'] };

describe('Appraisal pop layout', () => {
  it.each([336, 387, 411])('keeps four adjacent pops in their own beds on a %i dp canvas', width => {
    const height = 460;
    const layout = boardScene('3x4', width, height, []);
    for (const text of ['✦ 12,400', 'Shattered']) {
      for (let row = 0; row < layout.rows; row++) {
        const beds = layout.trays.slice(row * layout.columns, (row + 1) * layout.columns);
        const pills = beds.map((bed, index) => appraisalPopLayout(text,
          { x: bed.x + (index % 2 ? 0.1 : 0.9) * bed.width, y: bed.y }, width, height, bed));
        for (const [index, pill] of pills.entries()) {
          expect(pill.left).toBeGreaterThanOrEqual(0);
          expect(pill.left + pill.width).toBeLessThanOrEqual(width);
          const next = pills[index + 1];
          if (next) expect(pill.left + pill.width).toBeLessThan(next.left);
        }
      }
    }
  });

  it('compacts a large amount when needed and keeps the large two-column style', () => {
    const anchor = { x: 50, y: 60 };
    expect(appraisalPopLayout('✦ 12,400', anchor, 336, 460, { x: 20, width: 65 }).text).toBe('✦ 12.4K');
    expect(appraisalPopLayout('✦ 12,400', anchor, 336, 460)).toMatchObject({ text: '✦ 12,400', width: 154, fontSize: 28 });
  });
});

describe('Conservatory batch', () => {
  it('starts each new or resized batch at its current bed and sways around the stem', () => {
    const atlas = new SlotAllocator();
    const source = spriteSources([specimen])[0]!;
    const slot = atlas.allocate(source.id, source.key)!;
    atlas.markClean(slot, slot.revision);
    for (const height of [300, 430]) {
      const layout = boardScene('3x4', 380, height, [specimen]);
      const [sprite] = displayBatch(layout, atlas);
      const rect = layout.occupants[0]!.spriteRect;
      const [scale, sine, x, y] = spriteTransform(sprite!, 0);
      expect(scale * slot.rect.width).toBeCloseTo(rect.width);
      expect([sine, x, y]).toEqual([0, expect.closeTo(rect.x), expect.closeTo(rect.y)]);
      const [c, s, tx, ty] = spriteTransform(sprite!, 0.028);
      expect(c * sprite!.stemX - s * sprite!.stemY + tx).toBeCloseTo(x + scale * sprite!.stemX);
      expect(s * sprite!.stemX + c * sprite!.stemY + ty).toBeCloseTo(y + scale * sprite!.stemY);
    }
  });

  it.each([
    ['S', 'arrow_n', 0, -1], ['N', 'arrow_s', 0, 1], ['E', 'arrow_w', -1, 0], ['W', 'arrow_e', 1, 0],
  ] as const)('shows wind from %s in the direction of board travel', (wind, icon, x, y) => {
    expect(windTravelIcon(wind)).toBe(icon);
    expect(windVector[wind]).toEqual({ x, y });
  });

  it('sorts rows, draws a Titan once and hits every cell of its footprint', () => {
    const layout = boardScene('4x4', 370, 425, [reed, titan, specimen]);
    const atlas = new SlotAllocator();
    for (const source of spriteSources([titan, reed, specimen])) {
      const slot = atlas.allocate(source.id, source.key)!;
      atlas.markClean(slot, slot.revision);
    }
    const batch = displayBatch(layout, atlas);
    expect(batch.map(item => item.id)).toEqual(['orchid', 'titan', 'reed']);
    expect(batch[1]!.scale).toBeCloseTo(layout.occupants[1]!.spriteRect.width / 512);
    for (const cell of [4, 5, 8, 9]) {
      const rect = layout.hitRects[cell]!;
      expect(boardCellAt(layout, rect.x + rect.width / 2, rect.y + rect.height / 2)).toBe(titan.cellId);
    }
    const rect = layout.hitRects[0]!;
    expect(boardCellAt(layout, rect.x + rect.width / 2, rect.y - 5)).toBeUndefined();
  });

  it.each([336, 387, 411])('keeps 3x4 and 4x4 tables and trays inside the pillar collars at %i dp', width => {
    for (const size of ['3x4', '4x4'] as const) {
      for (const height of [250, width * 0.85, width, width * 1.5, 690]) {
        const layout = boardScene(size, width, height, []);
        const inset = pillarInset(width, layout.archScale);
        for (const tray of layout.trays) {
          expect(tray.x).toBeGreaterThan(inset);
          expect(tray.x + tray.width).toBeLessThan(width - inset);
        }
        for (const bench of layout.benches) {
          expect(bench.x).toBeGreaterThan(inset);
          expect(bench.right).toBeLessThan(width - inset);
          expect(bench.floor).toBeLessThan(height);
        }
      }
    }
  });

  it('frames a partial board around its unlocked trays and skips locked drop targets', () => {
    const layout = boardScene('2x2', 387, 590, [], [], [0, 1]);
    expect(layout.close).toBe(true);
    expect(layout.benches.map(bench => bench.cells)).toEqual([[0, 1]]);
    expect(layout.benches[0]!.floor).toBeGreaterThan(590 * 0.9);
    // Spread the unlocked cells over two rows to check that their locked neighbors are never selectable.
    const staggered = boardScene('2x2', 387, 590, [], [], [0, 3]);
    for (const [cell, rect] of staggered.hitRects.entries()) {
      expect(boardCellAt(staggered, rect.x + rect.width / 2, rect.y + rect.height / 2))
        .toBe(cell === 0 || cell === 3 ? cell : undefined);
    }
  });

  it('uses the tall board for deeper planting rows and keeps the six-bed garden full width', () => {
    const tall = boardScene('3x4', 387, 690, [specimen]);
    const short = boardScene('3x4', 387, 250, [specimen]);
    expect(tall.trays[8]!.y - tall.trays[0]!.y).toBeGreaterThan(690 * 0.45);
    expect(tall.occupants[0]!.spriteRect.height / tall.trays[2]!.height).toBeGreaterThan(1.5);
    expect(short.occupants[0]!.spriteRect.height / short.trays[2]!.height).toBeLessThan(1.2);
    const garden = boardScene('3x4', 387, 425, [specimen], undefined, [0, 1, 2, 3, 4, 5]);
    expect(garden.benches.map(bench => bench.cells)).toEqual([[0, 1, 2, 3], [4, 5, 6, 7]]);
    expect(garden.active.slice(4, 8)).toEqual([true, true, false, false]);
  });

  it('maps all thirteen assets deterministically without changing named supports', () => {
    const map = ['common', 'rare', 'epic', 'mythic', 'prismatic'].flatMap(rarity =>
      Array.from({ length: 4 }, (_, index) => speciesArtId('sp_' + rarity + '_0' + (index + 1),
        rarity as ConservatoryOccupant['rarity'])));
    expect(new Set([...map, speciesArtId('ftue_starfruit', 'mythic')]).size).toBe(13);
    expect(speciesArtId('mist_fern', 'common')).toBe('mist_fern');
  });

  it('roots the Titan art at the front planter without moving its footprint', () => {
    const layout = boardScene('3x4', 336, 320, [titan]);
    const front = boardScene('3x4', 336, 320, [{ ...specimen, cellId: titan.cellId + layout.columns }]).occupants[0]!;
    const atlas = new SlotAllocator();
    const slot = atlas.allocate(titan.id, titan.speciesId)!;
    atlas.markClean(slot, slot.revision);
    const sprite = displayBatch(layout, atlas)[0]!;
    expect(sprite.ty + sprite.height * sprite.scale).toBeCloseTo(front.spriteRect.y + front.spriteRect.height);
    expect(layout.cells[front.cellId]?.cellId).toBe(titan.cellId);
  });

  it.each([[336, 210], [387, 250]])('keeps compact %ix%i boards legible around a Titan footprint', (width, height) => {
    const layout = boardScene('3x4', width, height, [{ ...titan, cellId: 0 }, specimen]);
    const sprite = layout.cells[0]!.spriteRect;
    expect(sprite.y).toBeGreaterThan(0);
    expect(sprite.x + sprite.width).toBeLessThan(layout.trays[6]!.x);
    for (const cell of [2, 3, 6, 7, 8, 9, 10, 11]) {
      const { x, y, width: w, height: h } = layout.hitRects[cell]!;
      expect(boardCellAt(layout, x + w / 2, y + h / 2)).toBe(cell);
    }
  });
});

describe('Storm drawing geometry', () => {
  it('joins the two unlocked beds with a stable, branching path that varies by flicker seed', () => {
    const layout = boardScene('2x2', 387, 590, [{ ...specimen, cellId: 1 }], undefined, [0, 1]);
    const from = strikePoint(layout, 0)!;
    const to = strikePoint(layout, 1)!;
    const sprite = layout.occupants[0]!.spriteRect;
    expect(from).toEqual(bedPoint(layout, 0));
    expect(to.y).toBeGreaterThan(sprite.y);
    expect(to.y).toBeLessThan(sprite.y + sprite.height / 2);
    expect(to.y).toBeLessThan(bedPoint(layout, 1)!.y);
    const path = arcPath(from, to, 2);
    expect(path.main.startsWith(`M${from.x} ${from.y}`)).toBe(true);
    expect(path.main.endsWith(`L${to.x} ${to.y}`)).toBe(true);
    expect(path.branches.match(/M/g)).toHaveLength(3);
    expect(arcPath(from, to, 2)).toEqual(path);
    expect(arcPath(from, to, 3).main).not.toBe(path.main);
    const bridge = arcPath(from, to, 2, 90);
    const crownHeight = Math.min(from.y, to.y);
    const yCoordinates = bridge.main.split(/[ML]/).filter(Boolean).map(point => Number(point.split(' ')[1]));
    expect(Math.min(...yCoordinates)).toBeLessThan(crownHeight - 15);
    expect(bridge.main.endsWith(`L${to.x} ${to.y}`)).toBe(true);
    expect(bedPoint(layout, 2)).toBeUndefined();
  });

  it('marks the incoming edge and moves streaks away from it', () => {
    const layout = boardScene('3x4', 387, 357, []);
    const south = layout.hitRects[8]!;
    expect(incomingEdge(layout, 'S')).toContain(` ${south.y + south.height}`);
    expect(incomingEdge(layout, 'S').match(/M/g)).toHaveLength(8);
    expect(incomingEdge(layout, 'W').match(/M/g)).toHaveLength(6);
    expect(windVector).toEqual({ N: { x: 0, y: 1 }, S: { x: 0, y: -1 }, E: { x: -1, y: 0 }, W: { x: 1, y: 0 } });
  });
});

interface Image { readonly name: string; disposed: boolean; dispose(): void }
function image(name: string): Image {
  return { name, disposed: false, dispose() { this.disposed = true; } };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const source = (id: string, key: string): SpriteSource => ({ id, key, artId: 'brinewick', reactions: [] });
const turn = () => new Promise<void>(resolve => setImmediate(resolve));

describe('atlas lifecycle', () => {
  it('drops stale snapshots, then publishes only the current revision', async () => {
    const first = deferred<Image>();
    const stale = image('stale');
    const clean = image('clean');
    const current = image('atlas');
    let published: Pick<SlotAllocator, 'get'> | undefined;
    const copies: string[] = [];
    const baker = new AtlasBaker<Image>({
      bake: item => item.key === 'old' ? first.promise : Promise.resolve(clean),
      copy: async (_previous, changes) => {
        copies.push(...changes.map(change => change.image.name));
        return current;
      },
      publish: (atlas, slots) => { if (atlas) published = slots; },
    });
    baker.update([source('bed-1', 'old')]);
    baker.update([source('bed-1', 'new')]);
    first.resolve(stale);
    await turn();
    expect(stale.disposed).toBe(true);
    expect(clean.disposed).toBe(true);
    expect(copies).toEqual(['clean']);
    expect(published?.get('bed-1')).toMatchObject({ contentKey: 'new', hasBaked: true, dirty: false });
  });

  it('keeps published atlas slots unchanged while their replacement is pending', async () => {
    const replacement = deferred<Image>();
    const frames: Pick<SlotAllocator, 'get'>[] = [];
    const baker = new AtlasBaker<Image>({
      bake: item => item.key === 'first' ? Promise.resolve(image('first')) : replacement.promise,
      copy: async () => image('atlas'),
      publish: (atlas, slots) => { if (atlas) frames.push(slots); },
    });
    baker.update([source('bed-1', 'first')]);
    await turn();
    baker.update([source('bed-1', 'replacement')]);
    expect(frames[0]?.get('bed-1')).toMatchObject({ contentKey: 'first', dirty: false });
    replacement.resolve(image('replacement'));
    await turn();
    expect(frames[1]?.get('bed-1')).toMatchObject({ contentKey: 'replacement', dirty: false });
  });

  it('cancels and disposes a late background snapshot before rebuilding on foreground', async () => {
    const first = deferred<Image>();
    const suspended = image('suspended');
    const drawing = image('replacement');
    const frames: (Image | null)[] = [];
    let bakes = 0;
    const baker = new AtlasBaker<Image>({
      bake: () => ++bakes === 1 ? first.promise : Promise.resolve(image('active')),
      copy: async () => drawing, publish: value => { frames.push(value); },
    });
    baker.update([source('bed-1', 'new')]);
    baker.suspend();
    first.resolve(suspended);
    baker.resume();
    await turn();
    expect(suspended.disposed).toBe(true);
    expect(frames).toEqual([null, drawing]);
  });
});
