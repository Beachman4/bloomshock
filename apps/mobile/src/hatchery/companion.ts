import { artRecipes } from '@bloomshock/art-pipeline';
import { hatchRoster } from '@bloomshock/engine';
import { create } from 'zustand';
import { storage } from '../platform/native-storage';
import { petArt } from './hatchery';

export const petArchetypes = artRecipes.filter(recipe => recipe.category === 'pets').map(recipe => recipe.id);
/** Offline hatching is practice, so its companion stays in the offline garden. */
export const practiceCompanions = 'practice';
const key = (account: string) => `companion.perch.v1:${account}`;

const usePicks = create<Readonly<Record<string, string | undefined>>>(() => ({}));

function saved(account: string): string | undefined {
  const pet = storage.getString(key(account));
  return pet && hatchRoster('year1').includes(pet) ? pet : undefined;
}

/** Purely cosmetic and saved on this device. Pass undefined to send the companion home. */
export function perchCompanion(account: string, pet: string | undefined) {
  if (pet) storage.set(key(account), pet);
  else storage.delete(key(account));
  usePicks.setState({ [account]: pet });
}

export function usePerchedCompanion(account: string | undefined): string | undefined {
  return usePicks(picks => account === undefined ? undefined : account in picks ? picks[account] : saved(account));
}

export const companionArt = (pet: string) => petArt(pet, petArchetypes);
