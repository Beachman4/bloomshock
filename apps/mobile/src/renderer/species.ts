import { artRecipes, reactionIds, type ArtRecipe, type Rarity, type ReactionId } from '@bloomshock/art-pipeline';

import { canonicalArtIdV1, REACTIONS, STRIKE_MATH } from '@bloomshock/engine';

const recipes = new Map<string, ArtRecipe>(artRecipes.map(recipe => [recipe.id, recipe]));

export function speciesArtId(speciesId: string, rarity: Rarity): string {
  if (recipes.has(speciesId)) return speciesId;
  return canonicalArtIdV1(speciesId, rarity);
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
