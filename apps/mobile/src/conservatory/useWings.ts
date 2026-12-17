import { create } from 'zustand';
import { storage } from '../platform/native-storage';
import type { WingId } from '../renderer/wing-ironwork';
import { chooseWing, reachMilestone, readWings, saveWings, type WingMilestone, type WingProgress } from './wings';

/** Saved on this device and shared by the online and offline gardens. */
export const useWings = create<WingProgress>(() => readWings(storage));

function commit(next: WingProgress) {
  if (next === useWings.getState()) return;
  saveWings(storage, next);
  useWings.setState(next, true);
}

export const recordWingMilestone = (milestone: WingMilestone) => commit(reachMilestone(useWings.getState(), milestone));
export const putUpWing = (wing: WingId | undefined) => commit(chooseWing(useWings.getState(), wing));
