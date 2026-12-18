export type ArtCategory = 'architecture' | 'pieces' | 'flora' | 'overlays' | 'pets' | 'raid';
export type Rarity = 'common' | 'rare' | 'epic' | 'mythic' | 'prismatic';
export type ReactionId = 'conducted' | 'glasswort' | 'overload' | 'eclipse' | 'black_ice' | 'fracture' | 'short_circuit';
export type OverlayAnchor = 'crown' | 'stem' | 'core';
export type Point = readonly [x: number, y: number];
export type Bounds = readonly [x: number, y: number, width: number, height: number];
export interface AnchorMetadata { readonly crown_anchor: Point; readonly stem_anchor: Point; readonly core_bounds: Bounds }
export interface GradientStop { readonly offset: number; readonly color: number } // color = 0xAARRGGBB
export type PaintSource =
  | { readonly kind: 'solid'; readonly color: number }
  | { readonly kind: 'linear'; readonly from: Point; readonly to: Point; readonly stops: readonly GradientStop[] }
  | { readonly kind: 'radial'; readonly center: Point; readonly radius: number; readonly stops: readonly GradientStop[] };
export interface DrawOp {
  readonly path: number; // index into art.bin
  readonly style: 'fill' | 'stroke';
  readonly paint: PaintSource;
  readonly opacity: number;
  readonly blend: 'normal' | 'screen' | 'plus';
  readonly fillRule?: 'nonzero' | 'evenodd';
  readonly stroke?: { readonly width: number; readonly cap: 'butt' | 'round' | 'square'; readonly join: 'miter' | 'round' | 'bevel'; readonly miter: number };
}
export interface RecipeLayer {
  readonly id: string; readonly layer: 0 | 1 | 2; readonly anchor?: OverlayAnchor; readonly bounds: Bounds; readonly ops: readonly DrawOp[];
  /** Optional unit-space polygon the layer is clipped to (gene variants only; never emitted by the asset compiler). */
  readonly clip?: readonly Point[];
}
export interface ArtRecipe {
  readonly id: string; readonly category: ArtCategory;
  readonly width: number; readonly height: number; // unit space, larger side = 1
  readonly rarity?: Rarity; readonly footprint?: 1 | 2; readonly anchors?: AnchorMetadata;
  readonly layers: readonly RecipeLayer[];
}
