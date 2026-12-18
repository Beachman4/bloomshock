import type { GenePattern, GeneVariant } from './types.js';

/**
 * Canonical Gene pigment math shared by every renderer (mobile Skia, server MP4 raster, web).
 * Genes own exactly one visual channel: the foliage fill / pigment beneath veins and reaction overlays.
 * Ghost is a strictly matte albino remap; it never shifts hue (iridescence belongs to Prismatic rarity).
 */
export const GENE_ART = Object.freeze({
  /** Half-Moon variegation (vernacular badge "Half-Moon", fine print var. dimidiata). */
  halfMoonBone: 0xffeae4d5,
  halfMoonDeepGreen: 0xff1e4d2b,
  /** Ghost albino palette (vernacular badge "Ghost", fine print var. albina). */
  ghostLight: 0xffeae5d8,
  ghostShadow: 0xffcfc8b8,
  /** Crisp vein and edge contrast kept on pale foliage. */
  slate: 0xff3e4644,
  /** Point the Half-Moon split line passes through, in sprite unit space. */
  splitCenter: Object.freeze([0.5, 0.5] as const),
  /** Luminance window stretched onto the pale ramp. Below its first quarter, detail keeps the slate edge. */
  toneFloor: 0.1,
  toneSpan: 0.42,
  slateShare: 0.22,
});

export type Rgb = readonly [red: number, green: number, blue: number];

const channel = (argb: number, shift: number) => (argb >>> shift) & 255;
export const argbRgb = (argb: number): Rgb => [channel(argb, 16), channel(argb, 8), channel(argb, 0)];

export function relativeLuminance([red, green, blue]: Rgb): number {
  return (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;
}

function mix(from: Rgb, to: Rgb, amount: number): Rgb {
  const t = Math.min(1, Math.max(0, amount));
  return [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, from[2] + (to[2] - from[2]) * t];
}

/** Maps a luminance in [0, 1] onto a matte pale ramp that keeps dark detail as slate edges. */
export function paleTone(luminance: number, light: number = GENE_ART.ghostLight): Rgb {
  const t = Math.min(1, Math.max(0, (luminance - GENE_ART.toneFloor) / GENE_ART.toneSpan));
  const slate = argbRgb(GENE_ART.slate);
  const shadow = argbRgb(GENE_ART.ghostShadow);
  if (t < GENE_ART.slateShare) return mix(slate, shadow, t / GENE_ART.slateShare);
  return mix(shadow, argbRgb(light), (t - GENE_ART.slateShare) / (1 - GENE_ART.slateShare));
}

/** Deep side of a Half-Moon split: the natural pigment pulled toward deep green and darkened for contrast. */
export function deepTone(rgb: Rgb): Rgb {
  const deep = mix(rgb, argbRgb(GENE_ART.halfMoonDeepGreen), 0.35);
  return [deep[0] * 0.88, deep[1] * 0.88, deep[2] * 0.88];
}

/** Ghost and the pale Half-Moon half share this tone. Rounded to integer channels. */
export function geneTone(gene: GeneVariant, rgb: Rgb, pale = true): Rgb {
  const tone = !pale ? deepTone(rgb) : paleTone(relativeLuminance(rgb), gene === 'ghost' ? GENE_ART.ghostLight : GENE_ART.halfMoonBone);
  return [Math.round(tone[0]), Math.round(tone[1]), Math.round(tone[2])];
}

/**
 * Half-Moon split orientations, in sprite unit space with y pointing down.
 * 0: vertical, pale left · 1: vertical, pale right · 2: diagonal "/", pale upper left · 3: diagonal "\", pale upper right.
 */
export function halfMoonPaleSide(pattern: GenePattern, x: number, y: number): boolean {
  const dx = x - GENE_ART.splitCenter[0];
  const dy = y - GENE_ART.splitCenter[1];
  switch (pattern) {
    case 0: return dx < 0;
    case 1: return dx >= 0;
    case 2: return dx + dy < 0;
    case 3: return dy - dx < 0;
  }
}

/** The pale half as a closed polygon in unit space, for clip paths (Skia, CSS clip-path). */
export function halfMoonClipPolygon(pattern: GenePattern): readonly (readonly [number, number])[] {
  switch (pattern) {
    case 0: return [[0, 0], [0.5, 0], [0.5, 1], [0, 1]];
    case 1: return [[0.5, 0], [1, 0], [1, 1], [0.5, 1]];
    case 2: return [[0, 0], [1, 0], [0, 1]];
    case 3: return [[0, 0], [1, 0], [1, 1]];
  }
}

/** Bounded cache-key suffix for a gene: '', 'hm0'…'hm3' or 'gh'. */
export function geneArtKey(gene?: GeneVariant | null, pattern?: GenePattern | null): string {
  if (gene === 'ghost') return 'gh';
  if (gene === 'half_moon') return 'hm' + (pattern ?? 0);
  return '';
}

export function isGeneVariant(value: unknown): value is GeneVariant {
  return value === 'half_moon' || value === 'ghost';
}

export function isGenePattern(value: unknown): value is GenePattern {
  return value === 0 || value === 1 || value === 2 || value === 3;
}

export const GENE_LABELS = Object.freeze({
  half_moon: Object.freeze({ badge: 'HALF-MOON', name: 'Half-Moon', latin: 'var. dimidiata' }),
  ghost: Object.freeze({ badge: 'GHOST', name: 'Ghost', latin: 'var. albina', fragility: 'FRAGILE +10% SHATTER' }),
});
