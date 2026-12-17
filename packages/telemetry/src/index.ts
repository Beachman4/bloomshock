type Validator<T> = (value: unknown) => value is T;
type Rules = Readonly<Record<string, Validator<unknown>>>;
type ValueOfRule<R> = R extends Validator<infer T> ? T : never;
type Props<R extends Rules> = { readonly [K in keyof R]?: ValueOfRule<R[K]> };

const id: Validator<string> = (value): value is string => typeof value === 'string' && value.trim().length > 0;
const integer: Validator<number> = (value): value is number => typeof value === 'number' && Number.isSafeInteger(value);
const count: Validator<number> = (value): value is number => integer(value) && value >= 0;
const finite: Validator<number> = (value): value is number => typeof value === 'number' && Number.isFinite(value);
const bool: Validator<boolean> = (value): value is boolean => typeof value === 'boolean';
// Anonymous fields take opaque tokens or labels. Producers must source them from anonymous IDs and allowlisted labels.
const anonymousToken: Validator<string> = (value): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value);

// Keep placements without fulfilment out of production configuration and /ads/start.
export const ACTIVE_AD_PLACEMENTS = ['harvest_bonus', 'incubator_boost', 'contract_fragment', 'post_raid_shield'] as const;
export const AD_PLACEMENTS = [...ACTIVE_AD_PLACEMENTS, 'restock_peek', 'shatter_seed'] as const;
export const AD_REWARD_STATUSES = ['started', 'client_completed', 'ssv_verified', 'granted', 'compensated', 'expired'] as const;
export type AdPlacement = typeof AD_PLACEMENTS[number];
export type AdRewardStatus = typeof AD_REWARD_STATUSES[number];

const adProperties = {
  attempt_id: id,
  placement: (value): value is AdPlacement => AD_PLACEMENTS.some(placement => placement === value),
  ssv_transaction_id: id,
  status: (value): value is AdRewardStatus => AD_REWARD_STATUSES.some(status => status === value),
} satisfies Rules;
const adEventRules = {
  ad_started: adProperties,
  ad_completed_client: adProperties,
  ad_ssv_received: adProperties,
  ad_reward_granted: adProperties,
  ad_reward_missing_compensated: adProperties,
};

const appRules = {
  install_attributed: { channel: id },
  tutorial_step: { step: count },
  tutorial_completed: { duration_ms: count },
  first_mutation: { plant_id: id, reaction: id },
  first_harvest: { plant_id: id },
  daily_storm_completed: { day: count, score: finite, medal: id },
  daily_storm_shared: { day: count, share_code: id },
  share_artifact_exported: { artifact_type: id, duration_ms: count },
  replay_render_failed: { error_code: id },
  sos_fired: { raid_id: id },
  standing_guard_armed: { guard_id: id },
  standing_guard_fired: { raid_id: id, guard_id: id },
  pact_broken: { pact_id: id },
  revenge_completed: { raid_id: id },
  referral_day0: {},
  referral_qualified: {},
  offer_eligible: { sku_id: id },
  offer_impression: { sku_id: id },
  offer_dismissed: { sku_id: id },
  purchase_started: { sku_id: id },
  purchase_verified: { sku_id: id },
  purchase_refunded: { sku_id: id },
  rewarded_ad_completed: { placement: id },
  currency_minted: {},
  currency_burned: {},
  hatch_resolved: { pet_id: id, prob_table_version: id, active_roster_version: id },
  pity_updated: { c: count },
  pet_fused: { pet_id: id, stars: count },
  raid_inbound_triggered: { raid_id: id },
  raid_settled: { raid_id: id },
  auction_escrowed: { auction_id: id },
  auction_settled: { auction_id: id },
  guild_storm_activated: { guild_id: id, sku_id: id },
  season_settled: { season_id: id },
  ...adEventRules,
} as const satisfies Record<string, Rules>;

const webRules = {
  share_link_clicked: {},
  sos_link_opened: {},
  web_reinforce_tap: { verified: bool },
  daily_storm_web_played: { day: count },
  install_from_share: {},
} as const satisfies Record<string, Rules>;

export type InAppEventName = keyof typeof appRules;
export type AnonymousWebEventName = keyof typeof webRules;
export const IN_APP_EVENT_NAMES = Object.freeze(Object.keys(appRules) as InAppEventName[]);
export const ANONYMOUS_WEB_EVENT_NAMES = Object.freeze(Object.keys(webRules) as AnonymousWebEventName[]);

const currencies = ['appraisal', 'suncoins', 'dewdrops', 'legacy', 'essence', 'dust', 'hatch_ticket', 'guild_voucher'] as const;
export type TelemetryCurrency = typeof currencies[number];
export type BalanceDelta = {
  readonly currency: TelemetryCurrency;
  readonly amount: number;
} & ({ readonly currency: 'dewdrops'; readonly subledger?: 'promo' | 'purchased' }
  | { readonly currency: Exclude<TelemetryCurrency, 'dewdrops'>; readonly subledger?: never });

export interface InAppEnvelope {
  readonly account_id: string;
  readonly cohort_id: string;
  readonly ts_ms: number;
  readonly config_version: string;
  readonly tx_id: string;
  /** Signed changes in native currency units. Use [] when an event changes no balances. */
  readonly balance_delta: readonly BalanceDelta[];
}

export interface AnonymousWebEnvelope {
  readonly anon_web_id: string;
  readonly ts_ms: number;
  readonly share_code: string;
  readonly artifact_type: string;
  readonly channel: string;
}

type EventUnion<S extends Readonly<Record<string, Rules>>, Envelope> = {
  [Name in keyof S]: Envelope & { readonly event: Name } &
    (Name extends keyof typeof adEventRules ? { readonly properties: AdEventProperties }
      : keyof S[Name] extends never ? { readonly properties?: Readonly<Record<string, never>> }
        : { readonly properties?: Props<S[Name]> });
}[keyof S];

export type AdEventName = keyof typeof adEventRules;
type AdEventProperties = Required<Omit<Props<typeof adProperties>, 'ssv_transaction_id'>> &
  Pick<Props<typeof adProperties>, 'ssv_transaction_id'>;

export type InAppEvent = EventUnion<typeof appRules, InAppEnvelope>;
export type AnonymousWebEvent = EventUnion<typeof webRules, AnonymousWebEnvelope>;

export interface TelemetryError {
  readonly path: string;
  readonly message: string;
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: readonly TelemetryError[] };

function object(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function rejectUnknown(value: Record<string, unknown>, allowed: readonly string[], path: string, errors: TelemetryError[]): void {
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !allowed.includes(key)) {
      errors.push({ path: path ? `${path}.${String(key)}` : String(key), message: 'Unknown field.' });
    }
  }
}

function checkFields(value: Record<string, unknown>, rules: Rules, path: string, errors: TelemetryError[], required: boolean): void {
  for (const [key, validate] of Object.entries(rules)) {
    const field = path ? `${path}.${key}` : key;
    if (!Object.hasOwn(value, key)) {
      if (required) errors.push({ path: field, message: 'Required field.' });
    } else if (!validate(value[key])) {
      errors.push({ path: field, message: 'Invalid value.' });
    }
  }
}

function validateDeltas(value: unknown, errors: TelemetryError[]): void {
  if (!Array.isArray(value)) {
    errors.push({ path: 'balance_delta', message: 'Expected an array of currency changes.' });
    return;
  }
  for (let i = 0; i < value.length; i++) {
    const delta: unknown = value[i];
    const path = `balance_delta[${i}]`;
    if (!object(delta)) {
      errors.push({ path, message: 'Expected a currency change.' });
      continue;
    }
    const dewdrops = delta.currency === 'dewdrops';
    rejectUnknown(delta, dewdrops ? ['currency', 'amount', 'subledger'] : ['currency', 'amount'], path, errors);
    checkFields(delta, {
      currency: (entry): entry is TelemetryCurrency => currencies.some(currency => currency === entry),
      amount: integer,
    }, path, errors, true);
    if (dewdrops) {
      checkFields(delta, {
        subledger: (entry): entry is 'promo' | 'purchased' => entry === 'promo' || entry === 'purchased',
      }, path, errors, false);
    }
  }
}

const appEnvelope = { account_id: id, cohort_id: id, ts_ms: count, config_version: id, tx_id: id };
const webEnvelope = {
  anon_web_id: anonymousToken, ts_ms: count, share_code: anonymousToken, artifact_type: anonymousToken, channel: anonymousToken,
};

function validate<T>(value: unknown, schema: Readonly<Record<string, Rules>>, family: 'app' | 'web'): ValidationResult<T> {
  const errors: TelemetryError[] = [];
  if (!object(value)) return { ok: false, errors: [{ path: '$', message: 'Expected an event object.' }] };
  const envelope = family === 'app' ? appEnvelope : webEnvelope;
  const allowed = [...Object.keys(envelope), 'event', 'properties'];
  if (family === 'app') allowed.push('balance_delta');
  rejectUnknown(value, allowed, '', errors);
  checkFields(value, envelope, '', errors, true);
  if (family === 'app') validateDeltas(value.balance_delta, errors);
  const name = Object.hasOwn(value, 'event') ? value.event : undefined;
  const known = typeof name === 'string' && Object.hasOwn(schema, name);
  const adEvent = family === 'app' && typeof name === 'string' && Object.hasOwn(adEventRules, name);
  if (!known) errors.push({ path: 'event', message: 'Expected a known event name for this family.' });
  if (Object.hasOwn(value, 'properties')) {
    if (!object(value.properties)) errors.push({ path: 'properties', message: 'Expected a properties object.' });
    else if (known) {
      const rules = schema[name]!;
      rejectUnknown(value.properties, Object.keys(rules), 'properties', errors);
      if (adEvent) {
        const { ssv_transaction_id, ...required } = adProperties;
        checkFields(value.properties, required, 'properties', errors, true);
        checkFields(value.properties, { ssv_transaction_id }, 'properties', errors, false);
      } else checkFields(value.properties, rules, 'properties', errors, false);
    }
  } else if (adEvent) errors.push({ path: 'properties', message: 'Required field.' });
  return errors.length ? { ok: false, errors } : { ok: true, value: value as T };
}

export function validateInAppEvent(value: unknown): ValidationResult<InAppEvent> {
  return validate(value, appRules, 'app');
}

export function validateAnonymousWebEvent(value: unknown): ValidationResult<AnonymousWebEvent> {
  return validate(value, webRules, 'web');
}
