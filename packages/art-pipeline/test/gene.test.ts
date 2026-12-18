import { describe, expect, it } from 'vitest';
import { GENE_ART, geneTone, halfMoonClipPolygon, halfMoonPaleSide } from '../../engine/src/index.js';
import {
  artRecipes, composeBedRecipe, foliageLayers, FOLIAGE_LAYER_ID, GENE_FLORA_IDS, GENE_PALETTE, geneRecipe, ghostColor,
  halfMoonColor, halfMoonMask, isFoliageLayer, reactionIds, SPECULAR_LAYER_ID, VEIN_LAYER_ID,
} from '../src/index.js';
import type { ArtRecipe, PaintSource } from '../src/index.js';

const byId = new Map(artRecipes.map(recipe => [recipe.id, recipe]));
const flora = GENE_FLORA_IDS.map(id => byId.get(id)!);
const overlays = reactionIds.map(id => byId.get(id)!);
const colors = (paint: PaintSource) => paint.kind === 'solid' ? [paint.color] : paint.stops.map(stop => stop.color);
const rgb = (argb: number) => [(argb >>> 16) & 255, (argb >>> 8) & 255, argb & 255] as const;
const saturation = (argb: number) => {
  const [r, g, b] = rgb(argb);
  return (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
};
/** The pale ramp is built only from these near-neutral palette colours, so nothing it produces can be more chromatic. */
const paleCeiling = Math.max(...[GENE_PALETTE.halfMoonBone, GENE_PALETTE.ghostLight, GENE_PALETTE.ghostShadow, GENE_PALETTE.slate]
  .map(saturation)) + 1 / 255;

describe('gene foliage tagging', () => {
  it('covers the 12 canonical flora and the Starfruit Titan, each with one foliage layer beneath veins and specular', () => {
    expect(GENE_FLORA_IDS).toHaveLength(13);
    expect(GENE_FLORA_IDS).toContain('starfruit_titan');
    for (const recipe of flora) {
      expect(foliageLayers(recipe).map(layer => layer.id)).toEqual([FOLIAGE_LAYER_ID]);
      expect(recipe.layers.map(layer => layer.id)).toEqual([FOLIAGE_LAYER_ID, VEIN_LAYER_ID, SPECULAR_LAYER_ID]);
    }
    expect(overlays).toHaveLength(7);
    for (const overlay of overlays) expect(overlay.layers.some(isFoliageLayer)).toBe(false);
  });

  it('mirrors the engine palette so mobile, server MP4 and web share one pigment', () => {
    expect(GENE_PALETTE).toEqual(GENE_ART);
    expect(GENE_PALETTE.halfMoonBone).toBe(0xffeae4d5);
    expect([GENE_PALETTE.ghostLight, GENE_PALETTE.ghostShadow, GENE_PALETTE.slate]).toEqual([0xffeae5d8, 0xffcfc8b8, 0xff3e4644]);
    for (const sample of [0xff10331c, 0xff3c8c55, 0xff9a2d3b, 0xffd8f0e0, 0x80406080]) {
      expect(rgb(ghostColor(sample))).toEqual(geneTone('ghost', rgb(sample)));
      expect(rgb(halfMoonColor(sample, true))).toEqual(geneTone('half_moon', rgb(sample)));
      expect(rgb(halfMoonColor(sample, false))).toEqual(geneTone('half_moon', rgb(sample), false));
      expect(ghostColor(sample) >>> 24).toBe(sample >>> 24);
    }
    for (const pattern of [0, 1, 2, 3] as const) {
      expect(halfMoonMask(pattern)).toEqual(halfMoonClipPolygon(pattern));
      // Polygon interior points agree with the per-pixel side test used by the server raster.
      const [cx, cy] = halfMoonMask(pattern).reduce(([x, y], [px, py], _, all) => [x + px / all.length, y + py / all.length], [0, 0]);
      expect(halfMoonPaleSide(pattern, cx, cy)).toBe(true);
      expect(halfMoonPaleSide(pattern, 1 - cx, 1 - cy)).toBe(false);
    }
  });
});

describe('Ghost (var. albina)', () => {
  it('remaps foliage to a matte bone-white palette with zero hue shift', () => {
    for (const recipe of flora) {
      const ghost = geneRecipe(recipe, 'ghost');
      expect(ghost).not.toBe(recipe);
      expect(geneRecipe(recipe, 'ghost')).toBe(ghost);
      const foliage = ghost.layers.find(isFoliageLayer)!;
      expect(foliage.ops).toHaveLength(foliageLayers(recipe)[0]!.ops.length);
      for (const op of foliage.ops) {
        for (const color of colors(op.paint)) {
          // The ramp runs slate → shadow → light: matte neutrals with no rainbow or prismatic hue.
          expect(saturation(color)).toBeLessThanOrEqual(paleCeiling);
        }
        expect(op.blend).toBe(recipe.layers[0]!.ops[foliage.ops.indexOf(op)]!.blend);
      }
      const veins = ghost.layers.find(layer => layer.id.startsWith(VEIN_LAYER_ID))!;
      for (const op of veins.ops) {
        expect(op.paint).toEqual({ kind: 'solid', color: GENE_PALETTE.slate });
        expect(op.blend).toBe('normal');
      }
      const specular = ghost.layers.find(layer => layer.id.startsWith(SPECULAR_LAYER_ID))!;
      for (const [index, op] of specular.ops.entries()) {
        expect(op.opacity).toBeLessThan(recipe.layers[2]!.ops[index]!.opacity);
        for (const color of colors(op.paint)) expect(color).toBe(GENE_PALETTE.ghostLight);
      }
      expect(ghost.layers.every(layer => layer.clip === undefined)).toBe(true);
    }
  });
});

describe('Half-Moon (var. dimidiata)', () => {
  it('splits foliage into a deep base and a clipped bone half for each of the 4 orientations', () => {
    for (const recipe of flora) {
      for (const pattern of [0, 1, 2, 3] as const) {
        const moon = geneRecipe(recipe, 'half_moon', pattern);
        expect(moon.layers.map(layer => layer.id)).toEqual([
          FOLIAGE_LAYER_ID + ':hm-deep', FOLIAGE_LAYER_ID + ':hm-pale', VEIN_LAYER_ID, SPECULAR_LAYER_ID,
        ]);
        expect(moon.layers[1]!.clip).toEqual(halfMoonMask(pattern));
        expect(moon.layers[0]!.clip).toBeUndefined();
        // Veins and specular stay crisp and untouched above the pigment.
        expect(moon.layers[2]).toBe(recipe.layers[1]);
        expect(moon.layers[3]).toBe(recipe.layers[2]);
        for (const op of moon.layers[1]!.ops) for (const color of colors(op.paint)) {
          expect(saturation(color)).toBeLessThanOrEqual(paleCeiling);
        }
      }
      expect(geneRecipe(recipe, 'half_moon', 0)).not.toBe(geneRecipe(recipe, 'half_moon', 3));
    }
  });
});

describe('gene pigment sits beneath every reaction overlay', () => {
  it('keeps all 7 reaction overlays above the foliage and untouched for every flora', () => {
    for (const recipe of flora) {
      for (const variant of [geneRecipe(recipe, 'ghost'), geneRecipe(recipe, 'half_moon', 2)] as ArtRecipe[]) {
        for (const overlay of overlays) {
          const composed = composeBedRecipe(variant, [overlay]);
          const firstOverlay = composed.findIndex(entry => overlay.layers.includes(entry.layer));
          const lastFoliage = composed.map(entry => entry.layer.layer === 0).lastIndexOf(true);
          expect(firstOverlay).toBeGreaterThan(lastFoliage);
          expect(composed.slice(firstOverlay).map(entry => entry.layer)).toEqual(overlay.layers);
        }
      }
    }
  });

  it('leaves non-flora art and the generated recipes untouched', () => {
    for (const recipe of [...overlays, byId.get('copper_reed')!, byId.get('bed_frame')!]) {
      expect(geneRecipe(recipe, 'ghost')).toBe(recipe);
      expect(geneRecipe(recipe, 'half_moon', 1)).toBe(recipe);
    }
    for (const recipe of flora) expect(geneRecipe(recipe, null)).toBe(recipe);
    expect(artRecipes.some(recipe => recipe.layers.some(layer => layer.clip))).toBe(false);
  });
});
