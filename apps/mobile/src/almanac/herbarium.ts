import { isGenePattern, isGeneVariant, type GenePattern, type GeneVariant } from '@bloomshock/engine';
import { array, boolean, integer, object, text } from '../net/decode-fields';

/** One gene specimen pressed into the Herbarium when it was harvested or preserved. Entries are permanent. */
export interface HerbariumEntry {
  readonly entryId: string;
  readonly speciesId: string;
  readonly artId: string;
  readonly rarity: string;
  readonly gene: GeneVariant;
  readonly genePattern: GenePattern | null;
  readonly source: string;
  readonly terminal: 'harvest' | 'preserve';
  readonly weightGrams: number;
  readonly stormsSurvived: number;
  readonly peakShatterPercent: number;
  readonly recordedAtMs: number;
}

export interface HerbariumGoal {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly target: number;
  readonly progress: number;
  readonly unlocked: boolean;
  readonly claimed: boolean;
  readonly reward: { readonly label: string; readonly hatchTickets?: number; readonly promoDewdrops?: number };
}

export interface Herbarium {
  readonly entries: readonly HerbariumEntry[];
  readonly goals: readonly HerbariumGoal[];
  readonly counts: { readonly halfMoon: number; readonly ghost: number };
}

export const emptyHerbarium: Herbarium = { entries: [], goals: [], counts: { halfMoon: 0, ghost: 0 } };

export const herbariumQueryKey = (accountId: string | undefined) => ['herbarium', accountId] as const;

/** Unknown genes are skipped, so a newer server never breaks an older app. */
export function decodeHerbarium(value: unknown): Herbarium {
  const data = object(value);
  const counts = object(data.counts ?? {});
  const entries = array(data.entries, item => {
    const row = object(item);
    if (!isGeneVariant(row.gene)) return null;
    const entry: HerbariumEntry = {
      entryId: text(row.entryId), speciesId: text(row.speciesId), artId: text(row.artId), rarity: text(row.rarity),
      gene: row.gene,
      genePattern: row.gene === 'half_moon' && isGenePattern(row.genePattern) ? row.genePattern : null,
      source: typeof row.source === 'string' ? row.source : 'roll',
      terminal: row.terminal === 'preserve' ? 'preserve' : 'harvest',
      weightGrams: integer(row.weightGrams), stormsSurvived: integer(row.stormsSurvived),
      peakShatterPercent: integer(row.peakShatterPercent ?? 0, 0, 100), recordedAtMs: integer(row.recordedAtMs),
    };
    return entry;
  }).filter((entry): entry is HerbariumEntry => entry !== null);
  const goals = array(data.goals, item => {
    const row = object(item);
    const reward = object(row.reward ?? {});
    return {
      id: text(row.id), title: text(row.title), description: text(row.description),
      target: integer(row.target, 1), progress: integer(row.progress), unlocked: boolean(row.unlocked), claimed: boolean(row.claimed),
      reward: {
        label: text(reward.label),
        ...(typeof reward.hatchTickets === 'number' ? { hatchTickets: reward.hatchTickets } : {}),
        ...(typeof reward.promoDewdrops === 'number' ? { promoDewdrops: reward.promoDewdrops } : {}),
      },
    } satisfies HerbariumGoal;
  });
  return {
    entries, goals,
    counts: {
      halfMoon: typeof counts.halfMoon === 'number' ? counts.halfMoon : entries.filter(entry => entry.gene === 'half_moon').length,
      ghost: typeof counts.ghost === 'number' ? counts.ghost : entries.filter(entry => entry.gene === 'ghost').length,
    },
  };
}

/** Goals ready to claim, for a tab dot. */
export function claimableGoals(herbarium: Herbarium): number {
  return herbarium.goals.filter(goal => goal.unlocked && !goal.claimed).length;
}
