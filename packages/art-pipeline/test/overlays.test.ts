import { describe, expect, it } from 'vitest';
import { composeBedRecipe, overlayTransform } from '../src/overlays.js';
import type { AnchorMetadata, ArtRecipe, OverlayAnchor, ReactionId, RecipeLayer } from '../src/types.js';

const anchors: AnchorMetadata = {
  crown_anchor: [0.5, 0.25], stem_anchor: [0.625, 0.75], core_bounds: [0.25, 0.375, 0.5, 0.25],
};
const layers: RecipeLayer[] = ([0, 1, 2] as const).map((layer) => ({ id: `layer-${layer}`, layer, bounds: [0, 0, 1, 1], ops: [] }));
const plant: ArtRecipe = { id: 'test_plant', category: 'flora', width: 1, height: 1, anchors, layers };
const overlay = (id: ReactionId, groups: readonly OverlayAnchor[] = ['core']): ArtRecipe => ({
  id, category: 'overlays', width: 1, height: 1,
  layers: groups.map((anchor) => ({ id: `${id}-${anchor}`, anchor, layer: 2, bounds: [0, 0, 1, 1], ops: [] })),
});

describe('bed reaction composition', () => {
  it('centers square anchors and maps core x and y independently', () => {
    expect(overlayTransform('crown', anchors)).toEqual({ sx: 0.5, sy: 0.5, tx: 0.25, ty: 0 });
    expect(overlayTransform('stem', anchors)).toEqual({ sx: 0.5, sy: 0.5, tx: 0.375, ty: 0.5 });
    expect(overlayTransform('core', anchors)).toEqual({ sx: 0.5, sy: 0.25, tx: 0.25, ty: 0.375 });
  });

  it('preserves reaction and anchor-group order after the plant layers', () => {
    const result = composeBedRecipe({ ...plant, layers: [layers[2]!, layers[0]!, layers[1]!] }, [
      overlay('eclipse', ['stem', 'core']), overlay('fracture'), overlay('conducted', ['crown']),
      overlay('short_circuit'), overlay('black_ice'),
    ]);
    expect(result.map(({ layer }) => layer.id)).toEqual([
      'layer-0', 'layer-1', 'layer-2', 'eclipse-stem', 'eclipse-core', 'fracture-core',
      'conducted-crown', 'short_circuit-core', 'black_ice-core',
    ]);
    expect(result[1]?.transform).toEqual({ sx: 1, sy: 1, tx: 0, ty: 0 });
    expect(result[3]?.transform).toEqual({ sx: 0.5, sy: 0.5, tx: 0.375, ty: 0.5 });
  });

  it('rejects duplicates in either reaction class and a fourth good reaction', () => {
    expect(() => composeBedRecipe(plant, [overlay('eclipse'), overlay('eclipse')])).toThrow(/Duplicate reaction/);
    expect(() => composeBedRecipe(plant, [overlay('fracture'), overlay('fracture')])).toThrow(/Duplicate reaction/);
    expect(() => composeBedRecipe(plant, ['conducted', 'fracture', 'eclipse', 'glasswort', 'black_ice'].map((id) => overlay(id as ReactionId))))
      .toThrow(/3 good reactions/);
  });
});
