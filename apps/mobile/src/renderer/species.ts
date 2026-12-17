import { artRecipes, reactionIds, type ArtRecipe, type Rarity, type ReactionId } from '@bloomshock/art-pipeline';

import { canonicalArtIdV1, REACTIONS, SPECIES_RULES, STRIKE_MATH } from '@bloomshock/engine';

const recipes = new Map<string, ArtRecipe>(artRecipes.map(recipe => [recipe.id, recipe]));

const abilityTags: Record<(typeof SPECIES_RULES)[keyof typeof SPECIES_RULES], string> = {
  double_arc: 'Arcs lightning to up to two wet neighbors.',
  clockwise_wind: 'Turns the storm wind clockwise.',
  diagonal_arc: 'Arcs lightning to wet plants diagonally.',
  shelter_downwind: 'Shelters the bed downwind.',
  stop_frost: 'Stops frost from spreading past it.',
  draw_arc: 'Draws nearby lightning arcs when wet.',
};

export function speciesAbility(artId: string): string | undefined {
  if (Object.hasOwn(SPECIES_RULES, artId)) return abilityTags[SPECIES_RULES[artId as keyof typeof SPECIES_RULES]];
}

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
