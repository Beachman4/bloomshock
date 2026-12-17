import { encodeArtBin } from './binary.js';
import type { PathDescriptor } from './binary.js';
import { parseSvgAsset } from './svg.js';
import type { SvgAssetSource } from './svg.js';
import type { ArtRecipe, Bounds, DrawOp, OverlayAnchor, PaintSource, Point, RecipeLayer } from './types.js';

export type { SvgAssetSource } from './svg.js';

export interface AtlasMip {
  readonly level: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface AtlasEntry {
  readonly id: string;
  readonly layer: 0 | 1 | 2;
  readonly anchor?: OverlayAnchor;
  readonly page: number;
  readonly mips: readonly AtlasMip[];
}

export interface CompiledAssets {
  readonly recipes: readonly ArtRecipe[];
  readonly paths: readonly PathDescriptor[];
  readonly binary: Uint8Array<ArrayBuffer>;
  readonly manifest: readonly AtlasEntry[];
}

class PathTable {
  readonly paths: PathDescriptor[] = [];
  private readonly indices = new Map<string, number>();

  add(path: PathDescriptor): number {
    const key = `${path.verbs.join(',')}:${path.coords.join(',')}`;
    const existing = this.indices.get(key);
    if (existing !== undefined) return existing;
    const index = this.paths.length;
    this.paths.push(path);
    this.indices.set(key, index);
    return index;
  }
}

export function compileSvg(source: SvgAssetSource): { readonly recipe: ArtRecipe; readonly paths: readonly PathDescriptor[] } {
  const table = new PathTable();
  return { recipe: compileRecipe(source, table), paths: table.paths };
}

export function compileAssets(sources: readonly SvgAssetSource[]): CompiledAssets {
  const ordered = [...sources].sort((a, b) => compare(a.id, b.id) || compare(a.file, b.file));
  const paths = new PathTable();
  const recipes: ArtRecipe[] = [];
  const filesById = new Map<string, string>();
  const errors: Error[] = [];
  for (const source of ordered) {
    const previous = filesById.get(source.id);
    if (previous !== undefined) {
      errors.push(new Error(`${source.file} <svg>: Duplicate asset id ${source.id} (also in ${previous})`));
    } else {
      filesById.set(source.id, source.file);
    }
    try {
      recipes.push(compileRecipe(source, paths));
    } catch (error) {
      errors.push(error instanceof Error ? error : new Error(String(error)));
    }
  }
  if (errors.length) throw new AggregateError(errors, errors.map((error) => error.message).join('\n'));
  return { recipes, paths: paths.paths, binary: encodeArtBin(paths.paths), manifest: packAtlasManifest(recipes) };
}

function compileRecipe(source: SvgAssetSource, table: PathTable): ArtRecipe {
  const svg = parseSvgAsset(source);
  const extent = Math.max(svg.width, svg.height);
  const unit = (value: number): number => {
    const scaled = value / extent;
    if (!Number.isFinite(scaled)) throw new Error(`${source.file} <path>: Non-finite unit-space geometry`);
    return scaled;
  };
  const normalizePoint = ([x, y]: Point): Point => [unit(x), unit(y)];
  const normalizePaint = (paint: PaintSource): PaintSource => {
    switch (paint.kind) {
      case 'solid':
        return paint;
      case 'linear':
        return { ...paint, from: normalizePoint(paint.from), to: normalizePoint(paint.to) };
      case 'radial':
        return { ...paint, center: normalizePoint(paint.center), radius: unit(paint.radius) };
    }
  };

  const layers: RecipeLayer[] = svg.layers.map(({ id, layer, anchor, paths }) => {
    const ops: DrawOp[] = [];
    let bounds: Bounds | undefined;
    for (const path of paths) {
      if (!path.ops.length || !path.commands.length) continue;
      const verbs: number[] = [];
      const coords: number[] = [];
      for (const [verb, ...points] of path.commands) {
        verbs.push(verb);
        for (const point of points) {
          const coord = Math.fround(unit(point));
          if (!Number.isFinite(coord)) throw new Error(`${source.file} <path>: Coordinate exceeds the binary Float32 range`);
          coords.push(coord || 0);
        }
      }
      const index = table.add({ verbs: Uint8Array.from(verbs), coords: Float32Array.from(coords) });
      for (const op of path.ops) {
        ops.push({
          ...op,
          path: index,
          paint: normalizePaint(op.paint),
          ...(op.stroke ? { stroke: { ...op.stroke, width: unit(op.stroke.width) } } : {}),
        });
      }
      bounds = bounds ? union(bounds, path.bounds) : path.bounds;
    }
    const [x, y, width, height] = bounds ?? [0, 0, 0, 0];
    return { id, layer, ...(anchor ? { anchor } : {}), bounds: [unit(x), unit(y), unit(width), unit(height)], ops };
  });

  return {
    id: source.id, category: source.category,
    width: svg.width / extent, height: svg.height / extent,
    ...svg.subject, layers,
  };
}

function union([ax, ay, aw, ah]: Bounds, [bx, by, bw, bh]: Bounds): Bounds {
  const left = Math.min(ax, bx);
  const top = Math.min(ay, by);
  return [left, top, Math.max(ax + aw, bx + bw) - left, Math.max(ay + ah, by + bh) - top];
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function packAtlasManifest(recipes: readonly ArtRecipe[]): AtlasEntry[] {
  const entries: AtlasEntry[] = [];
  const ordered = [...recipes].sort((a, b) => compare(a.id, b.id));
  for (const recipe of ordered) {
    if (recipe.category === 'architecture') continue;
    for (const { layer, anchor } of recipe.layers) {
      const index = entries.length;
      const page = Math.floor(index / 48);
      const tile = Math.floor(index % 48 / 3);
      const sprite = index % 3;
      const x = (tile % 4) * 512;
      const y = Math.floor(tile / 4) * 512;

      // A tile fits three sprites. The fourth quadrant contains their mips,
      // recursively using its fourth quadrant for each next level.
      let offset = 0;
      const mips = [256, 128, 64, 32].map((size, level): AtlasMip => {
        const mip = {
          level, x: x + offset + (sprite % 2) * size, y: y + offset + Math.floor(sprite / 2) * size,
          width: size, height: size,
        };
        offset += size;
        return mip;
      });
      entries.push({ id: recipe.id, layer, ...(anchor ? { anchor } : {}), page, mips });
    }
  }
  return entries;
}
