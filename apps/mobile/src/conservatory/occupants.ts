import { isFlora, matchReaction, pieceCell, type Board, type ReactionId, type StrikeWeather } from '@bloomshock/engine';
import type { ConservatoryOccupant } from '../renderer/types';

export function reactionsFromStrikes(strikes: readonly StrikeWeather[]): readonly ReactionId[] {
  let good = 0;
  return strikes.flatMap((weather, index) => {
    const reaction = matchReaction(strikes[index - 1], weather, good);
    if (reaction.class === 'good') good++;
    return reaction.id ? [reaction.id] : [];
  });
}

export function occupantsFromBoard(board: Board, species: Readonly<Record<string, string>>): readonly ConservatoryOccupant[] {
  return board.pieces.flatMap((piece): ConservatoryOccupant[] => {
    const cellId = pieceCell(piece);
    if (!isFlora(piece)) return [{ id: 'support:' + cellId, cellId, speciesId: piece.kind, rarity: 'common', kind: piece.kind }];
    const { plant } = piece;
    return plant.terminal ? [] : [{
      id: plant.id, cellId, speciesId: species[plant.id] ?? 'flora', kind: piece.kind, rarity: plant.rarity,
      footprint: piece.kind === 'titan' ? 2 : 1, strikes: plant.strikes, reactions: reactionsFromStrikes(plant.strikes),
    }];
  });
}
