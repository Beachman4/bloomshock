import { useMemo } from 'react';
import { useStore } from 'zustand';
import { cosmetics } from '../game/native-store';
import type { ProfileCosmetics } from '../net/cosmetics';

export function useProfileCosmetics(account: string | undefined): ProfileCosmetics {
  const current = useStore(cosmetics.store, state => account ? state[account] : undefined);
  return useMemo(() => {
    const data = account ? current ?? cosmetics.read(account) : undefined;
    return { ...data?.saved, ...data?.pending };
  }, [account, current]);
}
