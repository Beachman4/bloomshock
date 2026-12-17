import { cosmetics } from '../game/native-store';
import { practiceCosmetics } from '../net/cosmetics';
import { useProfileCosmetics } from '../social/useProfileCosmetics';

export const practiceCompanions = practiceCosmetics;

export function perchCompanion(account: string, pet: string | undefined) {
  void cosmetics.change(account, { perchedPetId: pet ?? null });
}

export function usePerchedCompanion(account: string | undefined): string | undefined {
  return useProfileCosmetics(account).perchedPetId ?? undefined;
}
