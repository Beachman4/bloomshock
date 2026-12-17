import { WEB_BASE_URL } from '../links/web-url';

export type Peak =
  | { readonly kind: 'replay'; readonly weather: string; readonly strikes: number; readonly artId?: string; readonly url?: string }
  | { readonly kind: 'trophy'; readonly name: string; readonly appraisal: number; readonly artId?: string;
      readonly glassBreaker?: boolean; readonly preserved?: boolean }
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
      artId: peak.artId ?? 'ftue_starfruit', url: install };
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

export function peakMessage({ title, subject, detail, url }: PeakCard): string {
  return [`Bloomshock · ${title}`, subject, detail, url].filter(Boolean).join('\n');
}
