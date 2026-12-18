import { artRecipes } from './generated/recipes.js';
import type { ArtRecipe, DrawOp, PaintSource, Point, RecipeLayer } from './types.js';

/**
 * Genes / Variants own one visual channel: the foliage fill (pigment) of layer-0-base.
 * Veins (layer-1), specular (layer-2) and reaction overlays always draw above it.
 * These are pure recipe transforms: the 16-slot / 16 MiB atlas bakes the result like any other sprite,
 * and no continuous runtime shader is involved.
 */
export type ArtGene = 'half_moon' | 'ghost';
export type ArtGenePattern = 0 | 1 | 2 | 3;

export const FOLIAGE_LAYER_ID = 'layer-0-base';
export const VEIN_LAYER_ID = 'layer-1-veins';
export const SPECULAR_LAYER_ID = 'layer-2-specular';

/** Mirrors GENE_ART in @bloomshock/engine (asserted equal in tests) so every renderer shares one palette. */
export const GENE_PALETTE = Object.freeze({
  halfMoonBone: 0xffeae4d5,
  halfMoonDeepGreen: 0xff1e4d2b,
  ghostLight: 0xffeae5d8,
  ghostShadow: 0xffcfc8b8,
  slate: 0xff3e4644,
  splitCenter: Object.freeze([0.5, 0.5] as const),
  toneFloor: 0.1,
  toneSpan: 0.42,
  slateShare: 0.22,
});

/** Every flora recipe whose layer-0-base is foliage: the 12 canonical flora plus starfruit_titan. */
export const GENE_FLORA_IDS: readonly string[] = Object.freeze(artRecipes.filter(recipe => recipe.category === 'flora').map(recipe => recipe.id));

export function isFoliageLayer(layer: Pick<RecipeLayer, 'id' | 'layer'>): boolean {
  return layer.layer === 0 && (layer.id === FOLIAGE_LAYER_ID || layer.id.startsWith(FOLIAGE_LAYER_ID + ':'));
}

export function foliageLayers(recipe: ArtRecipe): readonly RecipeLayer[] {
  return recipe.layers.filter(isFoliageLayer);
}

export function supportsGene(recipe: Pick<ArtRecipe, 'category' | 'id'>): boolean {
  return recipe.category === 'flora' && GENE_FLORA_IDS.includes(recipe.id);
}

type Rgb = readonly [number, number, number];
const rgb = (argb: number): Rgb => [(argb >>> 16) & 255, (argb >>> 8) & 255, argb & 255];
const luminance = ([r, g, b]: Rgb) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
const mix = (a: Rgb, b: Rgb, t: number): Rgb => {
  const k = Math.min(1, Math.max(0, t));
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
};
const pack = (alpha: number, [r, g, b]: Rgb) =>
  ((alpha << 24) | (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b)) >>> 0;

function paleRgb(source: Rgb, light: number): Rgb {
  const t = Math.min(1, Math.max(0, (luminance(source) - GENE_PALETTE.toneFloor) / GENE_PALETTE.toneSpan));
  if (t < GENE_PALETTE.slateShare) return mix(rgb(GENE_PALETTE.slate), rgb(GENE_PALETTE.ghostShadow), t / GENE_PALETTE.slateShare);
  return mix(rgb(GENE_PALETTE.ghostShadow), rgb(light), (t - GENE_PALETTE.slateShare) / (1 - GENE_PALETTE.slateShare));
}

/** Matte albino remap of an ARGB colour. Luminance only: the hue of the source never leaks through. */
export function ghostColor(argb: number): number {
  return pack(argb >>> 24, paleRgb(rgb(argb), GENE_PALETTE.ghostLight));
}

/** Half-Moon colours: the pale half is bone-white, the other half is the natural pigment deepened toward green. */
export function halfMoonColor(argb: number, pale: boolean): number {
  if (pale) return pack(argb >>> 24, paleRgb(rgb(argb), GENE_PALETTE.halfMoonBone));
  const deep = mix(rgb(argb), rgb(GENE_PALETTE.halfMoonDeepGreen), 0.35);
  return pack(argb >>> 24, [deep[0] * 0.88, deep[1] * 0.88, deep[2] * 0.88]);
}

/** The pale half of a Half-Moon split as a unit-space polygon (see `halfMoonClipPolygon` in the engine). */
export function halfMoonMask(pattern: ArtGenePattern): readonly Point[] {
  switch (pattern) {
    case 0: return [[0, 0], [0.5, 0], [0.5, 1], [0, 1]];
    case 1: return [[0.5, 0], [1, 0], [1, 1], [0.5, 1]];
    case 2: return [[0, 0], [1, 0], [0, 1]];
    case 3: return [[0, 0], [1, 0], [1, 1]];
  }
}

/** Remaps every colour of a paint source. Geometry (gradient points, radii, offsets) is untouched. */
export function geneFillTransform(paint: PaintSource, map: (argb: number) => number): PaintSource {
  if (paint.kind === 'solid') return { kind: 'solid', color: map(paint.color) };
  const stops = paint.stops.map(stop => ({ offset: stop.offset, color: map(stop.color) }));
  return paint.kind === 'linear'
    ? { kind: 'linear', from: paint.from, to: paint.to, stops }
    : { kind: 'radial', center: paint.center, radius: paint.radius, stops };
}

const remapOps = (ops: readonly DrawOp[], map: (argb: number) => number): DrawOp[] =>
  ops.map(op => ({ ...op, paint: geneFillTransform(op.paint, map) }));

function ghostLayer(layer: RecipeLayer): RecipeLayer {
  if (isFoliageLayer(layer)) return { ...layer, id: layer.id + ':ghost', ops: remapOps(layer.ops, ghostColor) };
  if (layer.id === VEIN_LAYER_ID) {
    // Screen-blended light veins vanish on pale foliage. Ghost keeps them as crisp dark botanical slate.
    return { ...layer, id: layer.id + ':ghost', ops: layer.ops.map(op => ({
      ...op, blend: 'normal' as const, paint: { kind: 'solid' as const, color: GENE_PALETTE.slate },
      opacity: Math.min(0.85, Math.max(0.3, op.opacity * 2.2)),
    })) };
  }
  if (layer.id === SPECULAR_LAYER_ID) {
    // Strictly matte: the shine drops to a faint bone sheen with no hue.
    return { ...layer, id: layer.id + ':ghost', ops: layer.ops.map(op => ({
      ...op, blend: 'normal' as const, paint: geneFillTransform(op.paint, () => GENE_PALETTE.ghostLight), opacity: op.opacity * 0.3,
    })) };
  }
  return layer;
}

function halfMoonLayers(layer: RecipeLayer, pattern: ArtGenePattern): RecipeLayer[] {
  if (!isFoliageLayer(layer)) return [layer];
  return [
    { ...layer, id: layer.id + ':hm-deep', ops: remapOps(layer.ops, argb => halfMoonColor(argb, false)) },
    { ...layer, id: layer.id + ':hm-pale', ops: remapOps(layer.ops, argb => halfMoonColor(argb, true)), clip: halfMoonMask(pattern) },
  ];
}

const cache = new Map<string, ArtRecipe>();

/**
 * Returns the recipe with gene pigment applied to its foliage. Stable object identity per
 * (recipe, gene, pattern), so renderers that cache by layer identity keep working.
 */
export function geneRecipe(recipe: ArtRecipe, gene?: ArtGene | null, pattern?: ArtGenePattern | null): ArtRecipe {
  if (!gene || !supportsGene(recipe)) return recipe;
  const key = recipe.id + ':' + gene + ':' + (gene === 'half_moon' ? pattern ?? 0 : '');
  const cached = cache.get(key);
  if (cached) return cached;
  const layers = gene === 'ghost'
    ? recipe.layers.map(ghostLayer)
    : recipe.layers.flatMap(layer => halfMoonLayers(layer, pattern ?? 0));
  const transformed: ArtRecipe = { ...recipe, layers };
  cache.set(key, transformed);
  return transformed;
}
