# Milestone 2 art-pipeline contract

`GAME_DESIGN_DOCUMENT.md` v4.3 (§3.2, §3.3, §4.1, §9.1) is the authority. This file fixes the interfaces between modules and records choices where the GDD is silent. If the two conflict, stop and report.

## 1. Package rules
- ESM, strict TypeScript, explicit `.js` import extensions, no `any`, no runtime dependencies. Vitest tests in `test/*.test.ts`. `tsconfig.json` extends `../../tsconfig.base.json` with `types: ["node"]` and includes `src` and `test`.
- Two entries. `.` (`src/index.ts`) is the runtime entry: it must never reach the compiler, an XML/SVG parser, or a Node built-in. `./build` (`src/compiler.ts`) is build-time only.
- No imports of `@shopify/react-native-skia`. Use small structural interfaces (`{ dispose(): void }`) so it plugs in later.
- Files outside `packages/art-pipeline/` are read-only. Do not run `pnpm install`. Root `node_modules` already has `tsx`, `typescript`, `vitest`, `@types/node`.

## 2. SVG authoring subset
Anything outside this subset is a compile error that names the file and the element.
- Location: `assets/svg/<category>/<asset_id>.svg`. Categories: `architecture`, `pieces`, `flora`, `overlays`, `pets`, `raid`. Ids are snake_case and unique across categories.
- Elements: `svg`, `title`, `metadata`, `defs`, `linearGradient`, `radialGradient`, `stop`, `g`, `path`. No `circle`, `rect`, `filter`, `mask`, `clipPath`, `use`, `text`, `image`, `style` or CSS classes. Draw circles with arc commands.
- Root: `viewBox="0 0 1000 1000"` for everything except `architecture`, which may use another size starting at `0 0`.
- Path data: full SVG grammar, absolute and relative: `M L H V C S Q T A Z`.
- Presentation attributes on `g` (inherited) and `path`: `fill`, `fill-rule`, `fill-opacity`, `stroke`, `stroke-width`, `stroke-linecap`, `stroke-linejoin`, `stroke-miterlimit`, `stroke-opacity`, `opacity`, `data-blend` (`normal` | `screen` | `plus`). Colours: `#rgb`, `#rrggbb`, `none`, `url(#id)`. `opacity` on a `g` multiplies into its children. It is not group compositing, so avoid it on overlapping siblings.
- Gradients: `gradientUnits="userSpaceOnUse"` is mandatory, with `x1 y1 x2 y2` or `cx cy r` (no focal point), no `gradientTransform` or `href`. Stops: `offset`, `stop-color`, `stop-opacity`.
- `transform` on `g`/`path`: `translate`, `rotate` (1 or 3 args), `scale` (uniform, or mirror such as `scale(-1 1)`), and lists of these. Only similarity transforms; skew or non-uniform scale is an error. The compiler bakes them into coordinates, gradient geometry and stroke widths.
- Glow is drawn as stacked wide translucent strokes under a bright thin core. No blur.

### 2.1 Layers
Every asset except `overlays` has exactly three direct child groups of `svg`, in this order: `<g id="layer-0-base">`, `<g id="layer-1-veins">`, `<g id="layer-2-specular">`, each with at least one path.

### 2.2 Subject metadata (`flora`, `pieces`, `pets` mandatory; others optional)
```xml
<metadata>{"rarity":"common","crown_anchor":[0.5,0.30],"stem_anchor":[0.5,0.74],"core_bounds":[0.29,0.29,0.42,0.44]}</metadata>
```
JSON. Coordinates are normalized `0..1` of the viewBox; `core_bounds` is `[x, y, width, height]`. `rarity` is required for flora only: `common | rare | epic | mythic | prismatic`. Flora may carry `"footprint":2` for a 2×2 Titan (default 1).

With `s = max(width, height)` of `core_bounds`: `0.34 <= s <= 0.46`; a box of side `s` centred on `crown_anchor`, and one centred on `stem_anchor`, both lie inside `[0.01, 0.99]²`; `core_bounds` expanded by 30% of its own width/height on every side also lies inside `[0.01, 0.99]²`.

All drawn geometry, including stroke half-width, of every 1000×1000 asset lies inside `[0.01, 0.99]²` (10..990 in viewBox units). This is the slot gutter that stops atlas bleed.

### 2.3 Reaction overlays
Ids: `conducted`, `glasswort`, `overload`, `eclipse`, `black_ice`, `fracture`, `short_circuit`. Root children are one to three groups `<g id="anchor-crown" data-anchor="crown">`, `anchor-stem` / `stem`, `anchor-core` / `core`. All of them belong to Layer 2 (Specular/Reaction) of the bed composite. No subject metadata.
Each group is authored in the 1000×1000 box, which maps onto the plant like this (normalized):
- `crown`, `stem`: box side = `s`, box centre = the anchor point. Geometry stays inside `[0,1]²`.
- `core`: the box maps exactly (possibly non-uniformly) onto `core_bounds`. Geometry may overscan to `[-0.3, 1.3]²` (viewBox `-300..1300`), which is how halos and carapaces sit outside the plant.
Overlays must change the **silhouette**, not just the colour, must remain distinguishable at 64 px and in greyscale, and up to three can stack on one plant. They leave the plant readable (no large opaque fills over the core).

## 3. Compiled format
Coordinates compile to unit space: viewBox units divided by `max(viewBoxWidth, viewBoxHeight)`.
- Verbs (Skia `PathVerb` values): `Move=0` (2 floats), `Line=1` (2), `Quad=2` (4), `Conic=3` (unused), `Cubic=4` (6), `Close=5` (0). `H/V` become Line, `S/T` are reflected into Cubic/Quad, `A` becomes cubics (zero radius → Line, radii scaled up when too small, coincident endpoints dropped).
- `PathDescriptor = { verbs: Uint8Array; coords: Float32Array }`.
- `generated/art.bin`, little endian: `u32 magic 'BSAP'`, `u32 version = 1`, `u32 pathCount`, `u32 verbByteLength`, `u32 coordFloatCount`; then `pathCount` records of 4×`u32` (`verbOffset, verbCount, coordOffset, coordCount`, offsets local to their section); then the coords section (4-byte aligned); then verbs. Identical descriptors are stored once. Decoding makes typed-array views and copies nothing (it copies only if the supplied buffer is misaligned).
- `src/generated/recipes.ts` (and the same data in `generated/recipes.json`): one `ArtRecipe` per asset.
- `generated/atlas-manifest.json` and `src/generated/atlas-manifest.ts`: static mipmapped Texture Atlas layout.
- Generated files are committed, byte-for-byte deterministic, and `build-assets.ts --check` exits non-zero if any is stale.

```ts
// src/types.ts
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
export interface RecipeLayer { readonly id: string; readonly layer: 0 | 1 | 2; readonly anchor?: OverlayAnchor; readonly bounds: Bounds; readonly ops: readonly DrawOp[] }
export interface ArtRecipe {
  readonly id: string; readonly category: ArtCategory;
  readonly width: number; readonly height: number; // unit space, larger side = 1
  readonly rarity?: Rarity; readonly footprint?: 1 | 2; readonly anchors?: AnchorMetadata;
  readonly layers: readonly RecipeLayer[];
}
```
A path with both fill and stroke emits two ops, fill first. `bounds` is conservative (control points plus stroke half-width).

`src/overlays.ts` (runtime, pure): `overlayTransform(anchor, anchors: AnchorMetadata) → { sx, sy, tx, ty }` mapping overlay unit space into plant unit space, and `composeBedRecipe(plant, overlays)` returning the ordered draw list (plant layers 0, 1, 2, then each overlay's groups in reaction order, at most 3 **good** reactions: conducted, glasswort, overload, eclipse, black_ice).

### 3.1 Static atlas manifest
Each `flora`, `pieces`, `pets`, `raid` asset is one sprite per layer; overlays one per anchor group (architecture is excluded, it is drawn once as a cached picture). Pages are 2048×2048 with base sprite sizes 256 px, power-of-two aligned, with mips 256 → 128 → 64 → 32. Every mip level has its own explicit rect, with no overlaps and nothing out of page. Entries: `{ id, layer, anchor?, page, mips: [{ level, x, y, width, height }] }`.

## 4. Runtime interfaces
- `src/atlas.ts`: dynamic atlas allocator, GPU tiers, LRU tracker, bake queue. `src/layout.ts`: grid geometry, z-sort, hit-test, `drawAtlas` batch. `src/raid-tells.ts`: shader-free tells.
- Dynamic atlas: 2048×2048 RGBA8888, 16,777,216 bytes, 16 slots of 512×512. One slot per occupant; a Titan is one occupant and uses one slot.
- A new occupant stays out of the draw batch until its first successful bake. Later dirty revisions keep drawing the previous bake. Snapshot errors, cancellation and queue flush leave the allocation and its pixels available for retry.
- After a snapshot succeeds, the baker must validate the revision, clear the entire slot rect to transparent before copying the new pixels, then call `markClean`.
- Grid is row-major, 4 columns, as in the engine contract I-01: `2×2`, `3×4` (3 rows × 4 columns), `4×4`.
- A sprite is drawn at `1.5 ×` its footprint width and horizontally centred. Its bottom edge rests on the soil line 70% down its front cell, so roots sit in `soil_bed` behind the front rim of `bed_frame`. The overflow is never clipped and never hit-tested. A Titan rests on and sorts by its front (bottom) row.

## 5. Shaders
- Sources `src/shaders/*.sksl` are the truth. `src/shaders/embed.ts` exports `renderShaderSources(files: Readonly<Record<string, string>>): string` (pure, deterministic), and `build-assets.ts` writes the result to `src/shaders/sources.generated.ts`. Constants: `WEATHER_COMPOSITE_SKSL`, `BIOLUM_PULSE_SKSL`, `LIGHTNING_ARC_SKSL`.
- `weather_composite` and `biolum_pulse` are image filters with exactly one child, `uniform shader image;`. `biolum_pulse` wraps the single `drawAtlas` layer, so it adds no draw call per bed. `lightning_arc` is a plain additive shader with premultiplied output.
- Budget: 1 full-screen composite plus at most 2 RuntimeEffects. Tier 3 uses 0 RuntimeEffects and only the tint path of the composite (one undisplaced sample, no refraction).

## 6. Interpretations (GDD silent)
- **A-01** Tier 3's LRU cap is not in the GDD. We use 16 MB, half of Tier 2.
- **A-02** The 16 MB dynamic atlas is a fixed surface outside the `SkImage` LRU cap.
- **A-03** "Serial queue (max 2 jobs)": one snapshot runs at a time, and at most 2 jobs are admitted (one running, one waiting). A third is refused, and its slot stays dirty until the next frame.
- **A-04** Startup tier: under 4 GB RAM is always Tier 3. Otherwise the benchmark's p95 frame time decides: `<= 8.33 ms` Tier 1, `<= 16.67 ms` Tier 2, above that Tier 3.
- **A-05** The launch flora set is 12 species (one season's count in §5.3) plus `starfruit_titan`: 4 Common, 3 Rare, 2 Epic, 2 Mythic, 1 Prismatic. The GDD names none, so the names are ours.
- **A-06** Raid vines are drawn identically in style whatever they hide. Which tell plays, and its 70% reliability, is the server's decision. This package only supplies animations.

- **A-07** Pulse acceptance on production art (`tools/verify-skia.mjs`, 256 px): at least 60% of vein pixels swing by more than 8, mean vein swing is at least 20, and under 4% of base pixels move (10% for `pearlstorm`). Warm, pale art (`copper_reed`, `starfruit_titan`) cannot separate its veins from its flesh more sharply by colour alone.

## 7. Art direction
Dark-botanical editorial: engraved Victorian herbarium plate lit by bioluminescence. For adults; no cute faces, no cartoon outlines, no voxel look. Each subject must be recognisable from its silhouette alone.
- Base: near-black obsidian `#07090d`–`#141a22`, bottle green `#0d2a24`–`#1f4a3c`, aubergine `#1d1226`–`#3a2148`, oxidised copper `#7a4526`–`#c98350`, verdigris `#3f7f6f`.
- Veins (luminous): cyan `#5ff2e0`, acid green `#b6ff6a`, violet `#b48cff`, ember `#ff7a3d`, crimson `#ff3355`, amber `#ffc65c`, prismatic pale `#f4f0ff`.
- Specular: thin, sharp glints in cool white `#e9fbff`, low coverage. Light comes from the upper left.
- Petals and leaves taper, overlap and have veins that follow their form. Avoid stars-of-ellipses, perfect radial clones and empty flat shapes. Subjects must separate from a `#0a0d12` background (rim light or lighter edge tones).
