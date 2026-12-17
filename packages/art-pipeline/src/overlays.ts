import type { AnchorMetadata, ArtRecipe, OverlayAnchor, ReactionId, RecipeLayer } from './types.js';

export const reactionIds = ['conducted', 'glasswort', 'overload', 'eclipse', 'black_ice', 'fracture', 'short_circuit'] as const satisfies readonly ReactionId[];
const goodReactions: ReadonlySet<string> = new Set(['conducted', 'glasswort', 'overload', 'eclipse', 'black_ice'] satisfies ReactionId[]);

export interface OverlayTransform {
  readonly sx: number;
  readonly sy: number;
  readonly tx: number;
  readonly ty: number;
}

export function overlayTransform(anchor: OverlayAnchor, anchors: AnchorMetadata): OverlayTransform {
  const [x, y, width, height] = anchors.core_bounds;
  if (anchor === 'core') return { sx: width, sy: height, tx: x, ty: y };
  const size = Math.max(width, height);
  const [cx, cy] = anchor === 'crown' ? anchors.crown_anchor : anchors.stem_anchor;
  return { sx: size, sy: size, tx: cx - size / 2, ty: cy - size / 2 };
}

export interface BedDrawLayer {
  readonly layer: RecipeLayer;
  readonly transform: OverlayTransform;
}

const identity: OverlayTransform = { sx: 1, sy: 1, tx: 0, ty: 0 };

export function composeBedRecipe(plant: ArtRecipe, overlays: readonly ArtRecipe[]): BedDrawLayer[] {
  const result = [...plant.layers].sort((a, b) => a.layer - b.layer).map((layer) => ({ layer, transform: identity }));
  if (!overlays.length) return result;
  const anchors = plant.anchors;
  if (!anchors) throw new Error(`Plant ${plant.id} has no overlay anchors`);

  const seen = new Set<string>();
  let goodCount = 0;
  for (const reaction of overlays) {
    if (reaction.category !== 'overlays' || !reactionIds.some((id) => id === reaction.id)) {
      throw new Error(`Invalid reaction overlay ${reaction.id}`);
    }
    if (seen.has(reaction.id)) throw new Error(`Duplicate reaction ${reaction.id}`);
    seen.add(reaction.id);
    if (goodReactions.has(reaction.id) && ++goodCount > 3) throw new Error('At most 3 good reactions are allowed');
    for (const layer of reaction.layers) {
      if (layer.layer !== 2 || !layer.anchor) throw new Error(`Reaction ${reaction.id} has an invalid anchor layer`);
      result.push({ layer, transform: overlayTransform(layer.anchor, anchors) });
    }
  }
  return result;
}
