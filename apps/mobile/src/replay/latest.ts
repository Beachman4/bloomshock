import type { GardenStormPayload } from '@bloomshock/engine';
import { decodeGardenStorm, type CascadeFrame } from '../conservatory/cascade';
import { reactionsFromStrikes } from '../conservatory/occupants';
import type { ConservatoryOccupant } from '../renderer/types';
import { ApiProtocolError, record } from '../net/api';

export function decodeLatestReplay(value: unknown): GardenStormPayload | null {
  const replay = record(value)?.replay;
  if (replay === null) return null;
  const storm = decodeGardenStorm(replay);
  if (!storm) throw new ApiProtocolError('This replay won’t open.');
  return storm;
}

export function replayOccupants(storm: GardenStormPayload,
  resolutions: CascadeFrame['resolutions'] = []): readonly ConservatoryOccupant[] {
  return (storm.preStormSnapshots ?? storm.preShatterSnapshots).flatMap((specimen): ConservatoryOccupant[] => {
    const cellId = Math.min(...specimen.cells);
    const beats = resolutions.filter(beat => beat.cell === cellId);
    if (beats.some(beat => beat.outcome === 'shattered')) return [];
    const accepted = beats.filter(beat => beat.outcome === 'accepted');
    return [{
      id: specimen.plantId, speciesId: specimen.artId, cellId, rarity: 'common',
      footprint: specimen.cells.length === 4 ? 2 : 1,
      strikes: [...specimen.strikes, ...accepted.map(beat => beat.weather)],
      reactions: [...reactionsFromStrikes(specimen.strikes), ...accepted.flatMap(beat => beat.reaction ? [beat.reaction] : [])],
    }];
  });
}
