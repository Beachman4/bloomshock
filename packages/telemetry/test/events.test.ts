import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ANONYMOUS_WEB_EVENT_NAMES, IN_APP_EVENT_NAMES, validateAnonymousWebEvent, validateInAppEvent } from '../src/index.js';

const gdd = readFileSync(new URL('../../../GAME_DESIGN_DOCUMENT.md', import.meta.url), 'utf8');
function documentedEvents(family: string): string[] {
  const line = gdd.split(/\r?\n/).find(entry => entry.startsWith(`- *${family}*`));
  if (!line) throw new Error(`Missing GDD event list for ${family}`);
  return [...line.slice(line.indexOf('):') + 2).matchAll(/`([a-z0-9_]+)`/g)].map(match => match[1]!);
}

const app = {
  event: 'hatch_resolved', account_id: 'a', cohort_id: 'b', ts_ms: 1, config_version: 'v1', tx_id: 'tx',
  balance_delta: [{ currency: 'dewdrops', subledger: 'promo', amount: -100 }],
};
const web = { event: 'share_link_clicked', anon_web_id: 'web-1', ts_ms: 1, share_code: 'short-code', artifact_type: 'replay', channel: 'share' };

describe('GDD §10 telemetry', () => {
  it('preserves both GDD lists in order and appends only the M6A ad events', () => {
    const appNames = documentedEvents('In-App Events');
    const webNames = documentedEvents('Anonymous Web Events');
    expect(appNames).toHaveLength(34);
    expect(webNames).toHaveLength(5);
    expect(IN_APP_EVENT_NAMES).toEqual([...appNames, 'ad_started', 'ad_completed_client', 'ad_ssv_received',
      'ad_reward_granted', 'ad_reward_missing_compensated']);
    expect(ANONYMOUS_WEB_EVENT_NAMES).toEqual(webNames);
    for (const event of appNames) expect(validateInAppEvent({ ...app, event }).ok).toBe(true);
    for (const event of webNames) expect(validateAnonymousWebEvent({ ...web, event }).ok).toBe(true);
  });

  it('requires attempt, placement and status on ad events and validates the enums', () => {
    const event = { ...app, event: 'ad_started' };
    const properties = { attempt_id: 'attempt', placement: 'harvest_bonus', status: 'started' };
    expect(validateInAppEvent({ ...event, properties }).ok).toBe(true);
    expect(validateInAppEvent({ ...event, properties: { ...properties, ssv_transaction_id: 'receipt' } }).ok).toBe(true);
    expect(validateInAppEvent(event).ok).toBe(false);
    expect(validateInAppEvent({ ...event, properties: {} }).ok).toBe(false);
    expect(validateInAppEvent({ ...event, properties: { ...properties, status: 'pending' } }).ok).toBe(false);
    expect(validateInAppEvent({ ...event, properties: { ...properties, placement: 'other' } }).ok).toBe(false);
  });

  it.each([
    { fixture: app, validate: validateInAppEvent }, { fixture: web, validate: validateAnonymousWebEvent },
  ])('checks every required field for omission and wrong type', ({ fixture, validate }) => {
    for (const key of Object.keys(fixture)) {
      const missing = Object.fromEntries(Object.entries(fixture).filter(([name]) => name !== key));
      const wrong = { ...fixture, [key]: null };
      for (const value of [missing, wrong]) {
        const result = validate(value);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.errors.map(error => error.path)).toContain(key);
      }
    }
  });

  it('validates optional fields and accumulates precise errors', () => {
    const valid = validateInAppEvent({ ...app, properties: { pet_id: 'pet_m_01', prob_table_version: 'gacha_v1' } });
    expect(valid.ok).toBe(true);
    if (valid.ok && valid.value.event === 'hatch_resolved') expect(valid.value.properties?.pet_id).toBe('pet_m_01');
    const invalid = validateInAppEvent({
      ...app, account_id: ' ', ts_ms: Infinity, unknown: true,
      balance_delta: [{ currency: 'dewdrops', amount: 1.2, subledger: 'tickets' }, { amount: 9 }, { currency: 'dust' }, null],
      properties: { pet_id: 8, extra: true },
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.errors.map(error => error.path)).toEqual(expect.arrayContaining([
      'account_id', 'ts_ms', 'unknown', 'balance_delta[0].amount', 'balance_delta[0].subledger', 'balance_delta[1].currency',
      'balance_delta[2].amount', 'balance_delta[3]', 'properties.pet_id', 'properties.extra',
    ]));
    expect(validateInAppEvent({ ...app, ts_ms: 1.2 }).ok).toBe(false);
    expect(validateInAppEvent({ ...app, ts_ms: NaN }).ok).toBe(false);
    expect(validateInAppEvent({ ...app, event: 'toString' }).ok).toBe(false);
    expect(validateInAppEvent({ ...app, event: 'pity_updated', properties: { c: 1.2 } }).ok).toBe(false);
  });

  it('rejects account identifiers, unknown members, and free-form personal data in anonymous events', () => {
    for (const fixture of [
      { ...web, account_id: 'a' }, { ...web, email: 'person@example.org' }, { ...web, share_code: 'person@example.org' },
      { ...web, channel: 'Jane Doe' }, { ...web, properties: { account_id: 'a' } },
      { ...web, properties: { contact: 'person@example.org' } }, { ...web, event: 'purchase_verified' },
      { ...web, event: 'web_reinforce_tap', properties: { verified: 'true' } },
      { ...web, event: 'daily_storm_web_played', properties: { day: Infinity } },
    ]) expect(validateAnonymousWebEvent(fixture).ok).toBe(false);
    expect(validateAnonymousWebEvent({ ...web, event: 'web_reinforce_tap', properties: { verified: true } }).ok).toBe(true);
  });
});
