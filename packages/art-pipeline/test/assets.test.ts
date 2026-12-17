import { readFile } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { findStaleOutputs, getGeneratedOutputs, readSvgFiles } from '../src/build-assets.js';
import { compileAssets } from '../src/compiler.js';
import { overlayTransform } from '../src/overlays.js';
import { pathBounds } from '../src/path.js';
import { parseSvgAsset } from '../src/svg.js';
import type { ArtCategory } from '../src/types.js';

const inventory = {
  architecture: ['conservatory_backdrop', 'conservatory_arch', 'copper_filigree', 'bed_frame', 'soil_bed'],
  pieces: ['copper_reed', 'mist_fern', 'canopy', 'titan_pedestal'],
  overlays: ['conducted', 'glasswort', 'overload', 'eclipse', 'black_ice', 'fracture', 'short_circuit'],
  pets: ['guardian_fox', 'vesper_fox', 'briar_fox', 'harvester_frog', 'lotus_frog', 'gloam_frog',
    'mutator_moth', 'luna_moth', 'ember_moth', 'titan_beetle', 'rhino_beetle', 'scarab_beetle'],
  raid: ['vine_1', 'vine_2', 'vine_3', 'vine_4', 'vine_5', 'vine_6', 'trap', 'decoy', 'thorn', 'sparkle', 'cut_mark'],
} as const satisfies Record<Exclude<ArtCategory, 'flora'>, readonly string[]>;

describe('production assets', { timeout: 30_000 }, () => {
  it('compiles every SVG and contains the full inventory', async () => {
    const { sources, errors } = await readSvgFiles();
    expect(errors).toEqual([]);
    const { recipes } = compileAssets(sources);
    expect(recipes).toHaveLength(sources.length);
    const flora = recipes.filter((recipe) => recipe.category === 'flora');
    expect(flora).toHaveLength(13);
    expect(flora.find(({ id }) => id === 'starfruit_titan')).toMatchObject({ footprint: 2 });
    const launchFlora = flora.filter(({ id }) => id !== 'starfruit_titan');
    expect(launchFlora.map(({ rarity }) => rarity).sort()).toEqual([
      'common', 'common', 'common', 'common', 'epic', 'epic', 'mythic', 'mythic', 'prismatic', 'rare', 'rare', 'rare',
    ]);
    expect(launchFlora.every(({ footprint }) => footprint === 1)).toBe(true);
    const actual = Object.fromEntries(Object.keys(inventory).map((category) => [
      category, recipes.filter((recipe) => recipe.category === category).map(({ id }) => id),
    ]));
    expect(actual).toEqual(Object.fromEntries(Object.entries(inventory).map(([category, ids]) => [category, [...ids].sort()])));
  });

  it('keeps every overlay inside the slot gutter for every plant', async () => {
    const { sources, errors } = await readSvgFiles();
    expect(errors).toEqual([]);
    const { recipes } = compileAssets(sources);
    const flora = recipes.filter((recipe) => recipe.category === 'flora');
    const overlays = sources.filter(({ category }) => category === 'overlays');
    expect(flora).toHaveLength(13);
    expect(overlays).toHaveLength(7);

    for (const source of overlays) {
      const overlay = parseSvgAsset(source);
      for (const layer of overlay.layers) {
        const { anchor } = layer;
        if (!anchor) throw new Error(`Missing anchor for ${source.id}`);
        for (const path of layer.paths) {
          if (!path.commands.some(([verb]) => verb === 1 || verb === 2 || verb === 4)) continue;
          const [x, y, width, height] = pathBounds(path.commands);
          for (const op of path.ops) {
            if (op.opacity === 0) continue;
            const stroke = (op.stroke?.width ?? 0) / 2;
            for (const plant of flora) {
              if (!plant.anchors) throw new Error(`Missing anchors for ${plant.id}`);
              const { sx, sy, tx, ty } = overlayTransform(anchor, plant.anchors);
              const limits = [
                tx + sx * (x - stroke) / 1000, ty + sy * (y - stroke) / 1000,
                tx + sx * (x + width + stroke) / 1000, ty + sy * (y + height + stroke) / 1000,
              ];
              expect(limits.every((value) => value >= 0.01 - 1e-12 && value <= 0.99 + 1e-12),
                `${plant.id} with ${source.id}/${anchor}: ${limits.join(', ')}`).toBe(true);
            }
          }
        }
      }
    }
  });

  it('matches the generated files byte-for-byte after text newline normalization', async () => {
    const { sources, errors } = await readSvgFiles();
    expect(errors).toEqual([]);
    const outputs = await getGeneratedOutputs(compileAssets(sources));
    const stale = await findStaleOutputs(outputs);
    expect(stale.map((file) => file.replaceAll('\\', '/').split('/art-pipeline/').at(-1))).toEqual([]);
  });

  it('emits each recipe and atlas entry on one compact line in both formats', async () => {
    const { sources, errors } = await readSvgFiles();
    expect(errors).toEqual([]);
    const assets = compileAssets(sources);
    const outputs = await getGeneratedOutputs(assets);
    for (const [name, entries] of [['recipes', assets.recipes], ['atlas-manifest', assets.manifest]] as const) {
      const lines = entries.map((entry, index) => `  ${JSON.stringify(entry)}${index + 1 === entries.length ? '' : ','}`);
      const list = ['[', ...lines, ']'].join('\n');
      for (const extension of ['json', 'ts']) {
        const output = [...outputs].find(([file]) => file.endsWith(`/${name}.${extension}`) ||
          file.endsWith(`\\${name}.${extension}`))?.[1];
        expect(typeof output === 'string' && output.includes(list), `${name}.${extension}`).toBe(true);
      }
    }
  });
});

it('keeps the runtime import graph free of the compiler, SVG parser, and Node built-ins', async () => {
  const pending = [new URL('../src/index.ts', import.meta.url)];
  const visited = new Set<string>();
  while (pending.length) {
    const file = pending.pop()!;
    if (visited.has(file.href)) continue;
    visited.add(file.href);
    const path = fileURLToPath(file);
    expect(path, 'build-time module reached from runtime').not.toMatch(/[\\/](?:compiler|svg|path|build-assets|embed)\.ts$/);
    const code = await readFile(file, 'utf8');
    const imports = code.matchAll(/(?:\b(?:from|import)\s+|\b(?:import|require)\s*\(\s*)['"]([^'"\r\n]+)['"]/g);
    for (const [, specifier] of imports) {
      if (!specifier) continue;
      expect(isBuiltin(specifier), `${path} imports ${specifier}`).toBe(false);
      expect(specifier, `${path} imports ${specifier}`).toMatch(/^\.{1,2}\/.*\.js$/);
      pending.push(new URL(specifier.replace(/\.js$/, '.ts'), file));
    }
  }
  expect(visited.size).toBeGreaterThan(4);
});
