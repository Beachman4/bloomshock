import { artRecipes, reactionIds, type ArtRecipe, type Rarity, type ReactionId } from '@bloomshock/art-pipeline';

import { REACTIONS, STRIKE_MATH } from '@bloomshock/engine';

const recipes = new Map<string, ArtRecipe>(artRecipes.map(recipe => [recipe.id, recipe]));
const floraByRarity = new Map<Rarity, string[]>();
for (const recipe of artRecipes) {
  if (recipe.category !== 'flora' || !recipe.rarity || recipe.footprint === 2) continue;
  const roster = floraByRarity.get(recipe.rarity) ?? [];
  roster.push(recipe.id);
  floraByRarity.set(recipe.rarity, roster);
}

export function speciesArtId(speciesId: string, rarity: Rarity): string {
  if (recipes.has(speciesId)) return speciesId;
  if (speciesId === 'ftue_starfruit' || speciesId === 'titan') return 'starfruit_titan';
  const roster = floraByRarity.get(rarity) ?? ['brinewick'];
  const numbered = /^sp_[a-z]+_(\d+)$/.exec(speciesId);
  if (numbered) return roster[Math.max(0, Number(numbered[1]) - 1) % roster.length] ?? roster[0]!;
  let hash = 0;
  for (let i = 0; i < speciesId.length; i++) hash = (Math.imul(hash, 31) + speciesId.charCodeAt(i)) >>> 0;
  return roster[hash % roster.length]!;
}

export function artRecipe(id: string): ArtRecipe | undefined {
  return recipes.get(id);
}

export function displayName(id: string): string {
  return id.replace(/_/g, ' ').replace(/\b[a-z]/g, letter => letter.toUpperCase());
}

export function artReactions(reactions: readonly ReactionId[] = []): readonly ReactionId[] {
  const unique = [...new Set(reactions)].filter(reaction => reactionIds.includes(reaction));
  let good = 0;
  return unique.filter(reaction => REACTIONS[reaction].class === 'bad' || ++good <= STRIKE_MATH.maxGoodReactions);
}
