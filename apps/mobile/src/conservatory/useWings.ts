import { useMemo } from 'react';
import { create } from 'zustand';
import { cosmetics } from '../game/native-store';
import { useProfileCosmetics } from '../social/useProfileCosmetics';
import { storage } from '../platform/native-storage';
import type { WingId } from '../renderer/wing-ironwork';
import { reachMilestone, readWings, saveWings, wingUnlocked, type WingMilestone, type WingProgress } from './wings';

const useProgress = create<Readonly<Record<string, WingProgress>>>(() => ({}));

export function useWings(account: string): WingProgress {
  const cached = useProgress(accounts => accounts[account]);
  const progress = useMemo(() => cached ?? readWings(storage, account), [cached, account]);
  const { activeWing } = useProfileCosmetics(account);
  if (activeWing === undefined) return progress;
  if (activeWing === null) {
    const { chosen: _ignored, ...withoutChosen } = progress;
    return withoutChosen;
  }
  return { ...progress, chosen: activeWing };
}

export function recordWingMilestone(account: string, milestone: WingMilestone) {
  const previous = useProgress.getState()[account] ?? readWings(storage, account);
  const next = reachMilestone(previous, milestone);
  if (next === previous) return;
  saveWings(storage, account, next);
  useProgress.setState({ [account]: next });
}

export function putUpWing(account: string, wing: WingId | undefined) {
  const progress = useProgress.getState()[account] ?? readWings(storage, account);
  if (!wing || wingUnlocked(progress, wing)) void cosmetics.change(account, { activeWing: wing ?? null });
}
