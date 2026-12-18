import { GENE_LABELS, type GeneVariant } from '@bloomshock/engine';

export interface Provenance {
  readonly species: string;
  readonly gene?: GeneVariant | null | undefined;
  readonly weightGrams?: number | null | undefined;
  readonly stormsSurvived?: number | null | undefined;
  readonly peakShatterPercent?: number | null | undefined;
  readonly cultivatedBy?: string | null | undefined;
  readonly recordedAtMs?: number | null | undefined;
  readonly serial?: number | null | undefined;
}

const dash = '—';
export const kg = (grams: number | null | undefined) => grams == null ? dash
  : (grams / 1_000).toLocaleString('en-US', { maximumFractionDigits: grams >= 100_000 ? 0 : 1 }) + ' kg';
const date = (ms: number | null | undefined) => ms == null ? dash
  : new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/**
 * The Victorian Naturalist card's lines, in order: Species · Gene · Weight · Storms Survived · Peak Shatter Odds Beaten ·
 * Cultivated by · Date · Serial. Shared by the native card, share images and accessibility.
 */
export function provenanceLines(card: Provenance) {
  return [
    ['Species', card.species + (card.gene ? ` · ${GENE_LABELS[card.gene].name}` : '')],
    ['Weight', kg(card.weightGrams)],
    ['Storms survived', card.stormsSurvived == null ? dash : String(card.stormsSurvived)],
    ['Peak shatter odds beaten', card.peakShatterPercent ? card.peakShatterPercent + '%' : dash],
    ['Cultivated by', card.cultivatedBy ? '@' + card.cultivatedBy : dash],
    ['Date', date(card.recordedAtMs)],
    ['Serial', card.serial ? 'No. ' + String(card.serial).padStart(4, '0') : dash],
  ] as const;
}
