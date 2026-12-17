import { useEffect, useMemo, useState } from 'react';
import { storage } from '../platform/native-storage';
import { breakageScene, parseSeams, recordSeams, type BreakingBucket, type Seams } from '../renderer/breakage';
import type { ConservatoryOccupant } from '../renderer/types';

const seamsKey = (account: string) => 'conservatory.seams.v1:' + account;

/** Gold seams stay in the glasshouse for good. `tutorialAccount` carries the first one over to the player's online garden. */
export function useBreakage(account: string | undefined, occupants: readonly ConservatoryOccupant[],
  beds: readonly { readonly number: number; readonly cell: number }[], tutorialAccount?: string) {
  const [recorded, setRecorded] = useState<{ account: string; seams: Seams }>();
  const saved = useMemo(() => account === undefined ? {} : parseSeams(storage.getString(seamsKey(account)) ??
    (tutorialAccount ? storage.getString(seamsKey(tutorialAccount)) : undefined)), [account, tutorialAccount]);
  const seams = recorded && recorded.account === account ? recorded.seams : saved;
  const living = useMemo((): Seams => {
    const numbers = new Map(beds.map(bed => [bed.cell, bed.number]));
    return Object.fromEntries(occupants.flatMap(({ cellId, weightBucket }): [number, BreakingBucket][] => {
      const bed = numbers.get(cellId);
      return bed === undefined || !weightBucket || weightBucket === 'under10' ? [] : [[bed, weightBucket]];
    }));
  }, [occupants, beds]);
  useEffect(() => {
    if (account === undefined) return;
    const next = recordSeams(seams, living);
    if (next === seams) return;
    storage.set(seamsKey(account), JSON.stringify(next));
    setRecorded({ account, seams: next });
  }, [account, seams, living]);
  // Compare by content. A new array would redraw the whole glasshouse on every sync.
  const key = JSON.stringify(breakageScene(seams, living, beds));
  return useMemo(() => JSON.parse(key) as ReturnType<typeof breakageScene>, [key]);
}
