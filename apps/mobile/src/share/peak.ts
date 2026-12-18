import type { GenePattern, GeneVariant } from '@bloomshock/engine';
import { WEB_BASE_URL } from '../links/web-url';
import { provenanceLines, type Provenance } from '../ui/provenance';

export type Peak =
  | { readonly kind: 'replay'; readonly weather: string; readonly strikes: number; readonly artId?: string; readonly url?: string }
  | { readonly kind: 'trophy'; readonly name: string; readonly appraisal: number; readonly artId?: string;
      readonly glassBreaker?: boolean; readonly preserved?: boolean;
      readonly gene?: GeneVariant | undefined; readonly genePattern?: GenePattern | undefined; readonly provenance?: Provenance | undefined }
  | { readonly kind: 'discovery'; readonly name: string; readonly artId?: string }
  | { readonly kind: 'gauntlet'; readonly score: number; readonly instruments: readonly string[] }
  | { readonly kind: 'hatch'; readonly name: string; readonly artId: string; readonly stars: number }
  | { readonly kind: 'raid'; readonly suncoins: number; readonly cleanCuts?: number };

export interface PeakCard {
  readonly title: string;
  readonly subject: string;
  readonly detail: string;
  readonly artId: string;
  readonly url: string;
  readonly gene?: GeneVariant;
  readonly genePattern?: GenePattern;
  /** Victorian Naturalist provenance lines printed beside the specimen. */
  readonly provenance?: readonly (readonly [string, string])[];
}

const count = (value: number) => value.toLocaleString('en-US');
const install = WEB_BASE_URL + '/get';

export function peakCard(peak: Peak): PeakCard {
  switch (peak.kind) {
    case 'replay': return { title: 'Strike replay', subject: peak.weather,
      detail: `${peak.strikes} ${peak.strikes === 1 ? 'strike' : 'strikes'} in my glasshouse`,
      artId: peak.artId ?? 'fulmen_coil', url: peak.url ?? install };
    case 'trophy': return { title: peak.preserved ? 'Preserved trophy' : peak.glassBreaker ? 'Glass-Breaker Harvest' : 'Harvest trophy', subject: peak.name,
      detail: `${peak.glassBreaker ? '250 kg or more · ' : ''}✦ ${count(peak.appraisal)}`,
      artId: peak.artId && peak.artId !== 'ftue_starfruit' ? peak.artId : 'starfruit_titan', url: install,
      ...(peak.gene ? { gene: peak.gene, ...(peak.genePattern === undefined ? {} : { genePattern: peak.genePattern }) } : {}),
      ...(peak.provenance ? { provenance: provenanceLines(peak.provenance) } : {}) };
    case 'discovery': return { title: '#0001 World Discovery', subject: peak.name,
      detail: 'First in the world to finish this recipe', artId: peak.artId ?? 'stormvein_orchid', url: install };
    case 'gauntlet': return { title: 'Gauntlet cleared', subject: `✦ ${count(peak.score)} across three Antes`,
      detail: peak.instruments.join(' · '), artId: 'fulmen_coil', url: install };
    case 'hatch': return { title: 'Mythic hatch', subject: peak.name, detail: `★${peak.stars} companion`, artId: peak.artId, url: install };
    case 'raid': return { title: 'Raid victory', subject: `${count(peak.suncoins)} Suncoins captured`,
      detail: peak.cleanCuts === undefined ? '' : `${peak.cleanCuts} clean ${peak.cleanCuts === 1 ? 'cut' : 'cuts'}`,
      artId: 'red_maw', url: install };
  }
}

export function peakMessage({ title, subject, detail, url, provenance }: PeakCard): string {
  const stamp = provenance?.filter(([label, value]) => value !== '—' && label !== 'Species' && label !== 'Date')
    .map(([label, value]) => `${label}: ${value}`).join(' · ');
  return [`Bloomshock · ${title}`, subject, detail, stamp, url].filter(Boolean).join('\n');
}
