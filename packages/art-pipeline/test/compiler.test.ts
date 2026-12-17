import { describe, expect, it } from 'vitest';
import { decodeArtBin } from '../src/binary.js';
import { compileAssets, compileSvg, packAtlasManifest } from '../src/compiler.js';
import type { ArtCategory, ArtRecipe } from '../src/types.js';

const metadata = '<metadata>{"rarity":"rare","crown_anchor":[0.5,0.25],"stem_anchor":[0.5,0.75],"core_bounds":[0.3,0.3,0.4,0.4]}</metadata>';
const drawing = '<path d="M100 100 L200 200"/>';
const layers = (base = drawing) =>
  `<g id="layer-0-base">${base}</g><g id="layer-1-veins">${drawing}</g><g id="layer-2-specular">${drawing}</g>`;
const svg = (contents: string, viewBox = '0 0 1000 1000') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${contents}</svg>`;
const asset = (source: string, id = 'test_plant', category: ArtCategory = 'flora') =>
  ({ source, id, category, file: `assets/svg/${category}/${id}.svg` });

describe('SVG compilation', () => {
  it('bakes nested transforms into paths, gradient geometry, and stroke widths', () => {
    const source = svg(metadata + `<defs><linearGradient id="shine" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="100" y2="20">
      <stop offset="0%" stop-color="#abc" stop-opacity=".5"/><stop offset="1" stop-color="#fff"/>
      </linearGradient></defs>` + layers(`<g transform="translate(300 200)" opacity=".5" data-blend="plus"
        fill="url(#shine)" stroke="#123" stroke-width="20" stroke-linejoin="round">
        <path d="M10 20 L30 40" transform="scale(-2 2)" opacity=".8" fill-opacity=".5" stroke-opacity=".25" fill-rule="evenodd"/>
      </g>`));
    const { recipe, paths } = compileSvg(asset(source));
    expect(recipe).toMatchObject({ width: 1, height: 1, rarity: 'rare', footprint: 1 });
    const [base] = recipe.layers;
    expect(base?.ops).toEqual([
      { path: 0, style: 'fill', paint: { kind: 'linear', from: [0.3, 0.2], to: [0.1, 0.24],
        stops: [{ offset: 0, color: 0x80aabbcc }, { offset: 1, color: 0xffffffff }] },
        fillRule: 'evenodd', opacity: 0.2, blend: 'plus' },
      { path: 0, style: 'stroke', paint: { kind: 'solid', color: 0xff112233 }, opacity: 0.1, blend: 'plus',
        stroke: { width: 0.04, cap: 'butt', join: 'round', miter: 4 } },
    ]);
    expect(paths[0]?.coords).toEqual(Float32Array.of(0.28, 0.24, 0.24, 0.28));
    expect(base?.bounds).toEqual([0.22, 0.22, 0.08, 0.08]);
    expect(paths).toHaveLength(2);
  });

  it('uses tight extrema for the gutter and control points for recipe bounds', () => {
    const source = svg(metadata + layers('<path d="M100 100 Q400 -40 700 100" stroke="#fff" stroke-width="40"/>'));
    expect(compileSvg(asset(source)).recipe.layers[0]?.bounds).toEqual([0.08, -0.06, 0.64, 0.18]);
    expect(() => compileSvg(asset(source.replace('stroke-width="40"', 'stroke-width="41"')))).toThrow(/<path>.*10\.\.990/);
  });

  it('normalizes non-square architecture by the largest dimension', () => {
    expect(compileSvg(asset(svg(layers(), '0 0 2400 1200'), 'room', 'architecture')).recipe)
      .toMatchObject({ width: 1, height: 0.5 });
  });

  it('supports core overscan and exact crown or stem boxes', () => {
    const source = svg(`<g id="anchor-core" data-anchor="core"><path d="M-300 600 L1300 900"/></g>
      <g id="anchor-crown" data-anchor="crown"><path d="M0 0 L1000 1000"/></g>`);
    expect(compileSvg(asset(source, 'eclipse', 'overlays')).recipe.layers).toMatchObject([
      { anchor: 'core', layer: 2, bounds: [-0.3, 0.6, 1.6, 0.3] },
      { anchor: 'crown', layer: 2, bounds: [0, 0, 1, 1] },
    ]);
    const exceeds = source.replace('M0 0', 'M-1 0');
    expect(() => compileSvg(asset(exceeds, 'eclipse', 'overlays'))).toThrow(/<path>.*0\.\.1000/);
  });

  it.each([
    [svg(layers()), /<svg>.*metadata/],
    [svg(metadata.replace('0.5,0.25', '0.5,0.2') + layers()), /<metadata>.*crown_anchor/],
    [svg(metadata.replace('0.3,0.3,0.4,0.4', '0.1,0.3,0.4,0.4') + layers()), /<metadata>.*expansion/],
    [svg(metadata + layers()).replace('layer-0-base', 'layer-1-veins'), /<g .*Expected layer id/],
    [svg(metadata + layers().replace(drawing, '')), /<g .*at least one path/],
    [svg(metadata + layers('<circle r="10"/>')), /<circle>/],
    [svg(metadata + layers('<path d="M0 0" class="stem"/>')), /<path>.*class/],
    [svg(metadata + layers('<path d="M0 0" transform="scale(1 2)"/>')), /<path>.*similarity/],
    [svg(metadata + layers('<path d="M0 0" stroke="url(#missing)"/>')), /<path>.*missing/],
    [svg(metadata + '<defs><radialGradient id="a" cx="1" cy="2" r="3"/></defs>' + layers()), /<radialGradient .*gradientUnits/],
    [svg(metadata + '<defs><radialGradient id="a" gradientUnits="userSpaceOnUse" cx="1" cy="2" r="3" fx="2"/></defs>' + layers()), /<radialGradient .*fx/],
    [svg(metadata + layers()).replace('<metadata>', '<metadata extra="1" extra="2">'), /<metadata>.*Duplicate/],
    [svg(metadata + layers()).replace('></g>', '>&bad;</g>'), /<g>.*entity/],
    ['<!DOCTYPE svg>' + svg(metadata + layers()), /<svg>.*Invalid XML/],
  ])('diagnoses violations with the file and element', (source, message) => {
    const input = asset(source);
    expect(() => compileSvg(input)).toThrow(input.file);
    expect(() => compileSvg(input)).toThrow(message);
  });

  it('deduplicates descriptors across files, sorts ids, and reports bad files together', () => {
    const first = asset(svg(metadata + layers()), 'zebra');
    const second = asset(svg(metadata + layers()), 'alpha');
    const compiled = compileAssets([first, second]);
    expect(compiled.recipes.map(({ id }) => id)).toEqual(['alpha', 'zebra']);
    expect(decodeArtBin(compiled.binary)).toEqual(compiled.paths);
    expect(compiled.paths).toHaveLength(1);
    expect(compileAssets([second, first]).binary).toEqual(compiled.binary);
    expect(() => compileAssets([asset(svg(layers()), 'one'), asset(svg(layers()), 'two')]))
      .toThrow(/one\.svg[\s\S]*two\.svg/);
    expect(() => compileAssets([first, asset(svg(layers()), 'zebra', 'architecture')])).toThrow(/Duplicate asset id zebra/);
  });
});

it('packs all 4 aligned mip rects per layer without overlap across multiple pages', () => {
  const base = compileSvg(asset(svg(metadata + layers()))).recipe;
  const recipes: ArtRecipe[] = Array.from({ length: 48 }, (_, index) => ({ ...base, id: `plant_${index}` }));
  recipes.push({ ...base, id: 'room', category: 'architecture' });
  const manifest = packAtlasManifest(recipes);
  expect(manifest).toHaveLength(144);
  expect(new Set(manifest.map(({ page }) => page)).size).toBeGreaterThan(1);
  const cells = new Set<string>();
  for (const { mips, page } of manifest) {
    expect(mips.map(({ width }) => width)).toEqual([256, 128, 64, 32]);
    for (const { x, y, width, height } of mips) {
      expect(x % width).toBe(0);
      expect(y % height).toBe(0);
      expect(Math.min(x, y)).toBeGreaterThanOrEqual(0);
      expect(Math.max(x + width, y + height)).toBeLessThanOrEqual(2048);
      for (let row = y; row < y + height; row += 32) {
        for (let col = x; col < x + width; col += 32) {
          const cell = `${page}/${row}/${col}`;
          expect(cells.has(cell)).toBe(false);
          cells.add(cell);
        }
      }
    }
  }
});
