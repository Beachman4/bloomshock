import type { ReactionId, TrayKind } from '@bloomshock/engine';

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
const flora = {
  common: ['rainspoon', 'brinewick', 'gutter_umbel', 'sootlace_crozier'],
  rare: ['stormvein_orchid', 'blackglass_thistle', 'undertow_bell'],
  epic: ['ferric_lantern', 'red_maw'],
  mythic: ['starfruit_titan', 'fulmen_coil', 'night_sail'],
  prismatic: ['pearlstorm'],
};

export function specimenArt(id: string) {
  const [, rarity, index] = /^sp_([a-z]+)_(\d{2})$/.exec(id) ?? [];
  const ordinal = Number(index);
  if (rarity && ordinal > 0 && Object.hasOwn(flora, rarity)) {
    const choices = flora[rarity as keyof typeof flora];
    const name = choices[(ordinal - 1) % choices.length];
    if (name) return art(name) ?? art('stormvein_orchid');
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
