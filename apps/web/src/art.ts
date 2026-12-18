import { canonicalArtIdV1, SPECIES_ART_V1, type Rarity, type ReactionId, type TrayKind } from '@bloomshock/engine';

const assets = import.meta.glob([
  '../../../packages/art-pipeline/assets/svg/{flora,overlays,pieces,pets}/*.svg',
  '../../../packages/art-pipeline/assets/svg/architecture/copper_filigree.svg',
], {
  eager: true, query: '?url', import: 'default',
});
const urls = new Map(Object.entries(assets).flatMap(([path, url]) => {
  const name = path.split('/').at(-1)?.replace(/\.svg$/, '');
  return name && typeof url === 'string' ? [[name, url] as const] : [];
}));

export const art = (name: string) => urls.get(name);

export function specimenArt(id: string) {
  const [, rarity, index] = /^sp_([a-z]+)_(\d+)$/.exec(id) ?? [];
  const ordinal = Number(index);
  if (rarity && ordinal > 0 && Object.hasOwn(SPECIES_ART_V1, rarity)) {
    return art(canonicalArtIdV1(id, rarity as Rarity)) ?? art('stormvein_orchid');
  }
  if (id === 'ftue_starfruit' || id === 'titan' || id === 'starfruit_titan') {
    return art('starfruit_titan') ?? art('stormvein_orchid');
  }
  return art(id) ?? art('stormvein_orchid');
}
export const label = (id: string) => id.replaceAll('_', ' ').replace(/^./, char => char.toUpperCase());
export const pieceArt: Record<TrayKind, string> = {
  flora: 'rainspoon', titan: 'starfruit_titan', copper_reed: 'copper_reed', mist_fern: 'mist_fern', canopy: 'canopy',
};
export const pieceLabel: Record<TrayKind, string> = {
  flora: 'Rainspoon', titan: 'Titan', copper_reed: 'Copper Reed', mist_fern: 'Mist Fern', canopy: 'Canopy',
};
export const reactionLabel = (id: ReactionId) => label(id);
