import { editQuietHours } from '@bloomshock/engine';
import { assertAccountActive } from '../auth.js';
import { HttpError } from '../errors.js';
import type { PeriodicJob } from '../jobs.js';
import {
  ignoreWindowMs, planPush, pushChannels, pushDayMs, pushPriorities, pushSigningKey, signPushPayload, throttleMs,
} from '../push.js';
import type { PushCandidate, PushMicroPayload, PushTransport } from '../push.js';
import type { AppDeps } from '../runtime.js';
import type { IndexedDevices } from '../push-segments.js';
import type { Json, PushDispatchLogRow, PushPrefsRow, Transaction } from '../store/index.js';
import type { PushChannel, PushPlatform, Weather } from '../store/tables/definition.js';
import { lockAccounts } from './wallet.js';
import { weatherEpochMs } from './weather.js';
import { deferPostHog } from './posthog.js';
import { reportUtcOffset } from './quiet-hours.js';

export interface DeviceInput {
  token: string;
  platform: PushPlatform;
  osMuted?: boolean;
  mutedChannels?: PushChannel[];
  utcOffsetMinutes?: number;
}

export interface PushFilters { weather?: Weather[]; bellJarRarities?: ('mythic' | 'prismatic')[] }

function filterValues(value: Json): string[] | null {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : null;
}

function preferenceView(prefs: readonly PushPrefsRow[], hardcore: boolean) {
  return { channels: Object.fromEntries(pushChannels.map(channel => [channel,
    prefs.find(pref => pref.channel === channel)?.enabled ?? true])), hardcore,
    filters: {
      weather: filterValues(prefs.find(pref => pref.channel === 'weather_storms')?.filters ?? null),
      bellJarRarities: filterValues(prefs.find(pref => pref.channel === 'bell_jar_catchup')?.filters ?? null),
    } };
}

export function registerPushDevice(deps: AppDeps, accountId: string, input: DeviceInput) {
  return deps.store.transaction(async tx => {
    const [prior] = await tx.find('push_devices', { token: input.token }, { limit: 1 });
    const accounts = await lockAccounts(tx, prior ? [accountId, prior.account_id] : [accountId]);
    const account = accounts.get(accountId)!;
    assertAccountActive(account);
    const now = deps.clock.now();
    if (input.utcOffsetMinutes !== undefined) await reportUtcOffset(tx, account, input.utcOffsetMinutes, now);
    const patch = { account_id: accountId, platform: input.platform, registered_at: now, revoked_at: null,
      os_muted: input.osMuted ?? prior?.os_muted ?? false, muted_channels: input.mutedChannels ?? prior?.muted_channels ?? [] };
    const existing = prior ? await tx.get('push_devices', prior.id, { forUpdate: true }) : undefined;
    if (prior && existing?.account_id !== prior.account_id) {
      throw new HttpError(409, 'DEVICE_REGISTRATION_CHANGED', 'Notifications didn’t turn on. Try again.');
    }
    const device = existing ? await tx.update('push_devices', existing.id, patch) :
      await tx.insert('push_devices', { id: deps.ids.next(), token: input.token, ...patch });
    deferPostHog(tx, {
      distinct_id: accountId,
      event: 'push_device_registered',
      timestamp: new Date(now).toISOString(),
      properties: { platform: device.platform },
    });
    return { deviceId: device.id, platform: device.platform };
  });
}

export function revokeDevice(deps: AppDeps, accountId: string, deviceId: string) {
  return deps.store.transaction(async tx => {
    await lockAccounts(tx, [accountId]);
    const row = await tx.get('push_devices', deviceId, { forUpdate: true });
    if (!row || row.account_id !== accountId) throw new HttpError(404, 'DEVICE_NOT_FOUND', 'This device was not found.');
    if (row.revoked_at === null) await tx.update('push_devices', row.id, { revoked_at: deps.clock.now() });
    return { revoked: true };
  });
}

export function getPushPreferences(deps: AppDeps, accountId: string) {
  return deps.store.read(async tx => {
    const prefs = await tx.find('push_prefs', { account_id: accountId });
    const fatigue = await tx.get('push_fatigue', accountId);
    return preferenceView(prefs, fatigue?.hardcore ?? false);
  });
}

export function editPushPreferences(deps: AppDeps, accountId: string, channels: Partial<Record<PushChannel, boolean>>, hardcore?: boolean,
  filters?: PushFilters) {
  return deps.store.transaction(async tx => {
    const accounts = await lockAccounts(tx, [accountId]);
    assertAccountActive(accounts.get(accountId)!);
    for (const channel of pushChannels) {
      const enabled = channels[channel];
      const selected = channel === 'weather_storms' ? filters?.weather : channel === 'bell_jar_catchup' ? filters?.bellJarRarities : undefined;
      if (enabled === undefined && selected === undefined) continue;
      const key = { account_id: accountId, channel };
      const patch = { ...(enabled === undefined ? {} : { enabled }), ...(selected === undefined ? {} : { filters: selected }) };
      if (!(await tx.insertIfAbsent('push_prefs', { ...key, ...patch }))) await tx.update('push_prefs', key, patch);
    }
    if (hardcore !== undefined && !(await tx.insertIfAbsent('push_fatigue', { account_id: accountId, hardcore }))) {
      await tx.update('push_fatigue', accountId, { hardcore });
    }
    const prefs = await tx.find('push_prefs', { account_id: accountId });
    const fatigue = await tx.get('push_fatigue', accountId);
    return preferenceView(prefs, fatigue?.hardcore ?? false);
  });
}

export function editAccountQuietHours(deps: AppDeps, accountId: string, startMinute: number, durationMinutes: number) {
  return deps.store.transaction(async tx => {
    const account = (await lockAccounts(tx, [accountId])).get(accountId)!;
    assertAccountActive(account);
    const now = deps.clock.now();
    const offset = account.utc_offset_minutes;
    const minutesPerDay = 1_440;
    // Express the previous UTC interval in the new zone so the engine can measure the rolling cap.
    const previousStart = account.quiet_start_minute + offset - account.quiet_offset_minutes;
    const next = editQuietHours({
      startMinute: (previousStart % minutesPerDay + minutesPerDay) % minutesPerDay,
      durationMinutes: account.quiet_duration_minutes,
      ...(account.quiet_edited_at === null ? {} : { editedAt: account.quiet_edited_at }),
    }, startMinute, durationMinutes, now, offset);
    await tx.insertIfAbsent('quiet_hours_history', {
      account_id: accountId, replaced_at: now, quiet_start_minute: account.quiet_start_minute,
      quiet_duration_minutes: account.quiet_duration_minutes, quiet_offset_minutes: account.quiet_offset_minutes,
    });
    await tx.update('accounts', accountId, {
      quiet_start_minute: next.startMinute, quiet_duration_minutes: next.durationMinutes, quiet_edited_at: now,
      quiet_offset_minutes: offset, quiet_anchor_set: true,
    });
    return { ...next, utcOffsetMinutes: offset };
  });
}

function perNotification(rows: readonly PushDispatchLogRow[]) {
  const notifications = new Map<string, { at: number; opened: boolean }>();
  for (const row of rows) {
    const key = row.job_id ?? row.id;
    const old = notifications.get(key);
    notifications.set(key, { at: Math.min(old?.at ?? row.created_at, row.created_at),
      opened: row.opened_at !== null || (old?.opened ?? false) });
  }
  return [...notifications.values()].sort((a, b) => a.at - b.at);
}

async function updateFatigue(tx: Transaction, accountId: string, now: number) {
  const prior = await tx.get('push_fatigue', accountId);
  const cutoff = now - ignoreWindowMs;
  const since = prior?.evaluated_at ?? -1;
  if (cutoff <= since) return prior;
  const rows = await tx.find('push_dispatch_log', { account_id: accountId, status: 'sent' }, { gt: { created_at: since } });
  const notifications = perNotification(rows);
  let consecutive = prior?.consecutive_ignored ?? 0;
  let throttled = prior?.throttled_until ?? null;
  for (const item of notifications) {
    if (item.at > cutoff) break;
    if (item.opened) consecutive = 0;
    else if (++consecutive === 4) {
      const ignoredAt = item.at + ignoreWindowMs;
      if (throttled === null || throttled <= ignoredAt) throttled = ignoredAt + throttleMs;
      consecutive = 0;
    }
  }
  const state = { consecutive_ignored: consecutive, throttled_until: throttled, evaluated_at: cutoff };
  if (prior) return tx.update('push_fatigue', accountId, state);
  return tx.insert('push_fatigue', { account_id: accountId, ...state });
}

export function recordPushOpen(deps: AppDeps, accountId: string, deviceId: string, jobId: string) {
  return deps.store.transaction(async tx => {
    const accounts = await lockAccounts(tx, [accountId]);
    assertAccountActive(accounts.get(accountId)!);
    const device = await tx.get('push_devices', deviceId);
    const [row] = await tx.find('push_dispatch_log', { account_id: accountId, device_id: deviceId, job_id: jobId }, { forUpdate: true });
    if (!row || device?.account_id !== accountId || (row.status !== 'sent' && row.status !== 'queued')) {
      throw new HttpError(404, 'PUSH_NOT_FOUND', 'This notification was not found.');
    }
    if (row.opened_at === null) {
      const now = deps.clock.now();
      await tx.update('push_dispatch_log', row.id, { opened_at: now });
      const fatigue = await updateFatigue(tx, accountId, now);
      if (fatigue) await tx.update('push_fatigue', accountId, { consecutive_ignored: 0 });
      deferPostHog(tx, {
        distinct_id: accountId,
        event: 'push_opened',
        timestamp: new Date(now).toISOString(),
        properties: { job_id: jobId },
      });
    }
    return { opened: true };
  });
}

const titles = {
  prismatic_drops: ['Prismatic seed in the shop!', 'Grab it before the stock changes.'],
  bell_jar_catchup: ['Your Bell Jar saved a seed', 'Buy it before it expires.'],
  weather_storms: ['Storm coming', 'Check the forecast and get your plants ready.'],
  guild_totems: ['Your guild has a storm', 'Come watch it roll in.'],
  raids_revenge: ['Raid incoming!', 'Shield up or harvest before they hit.'],
} as const;

interface DispatchInput {
  channel: PushChannel;
  accountIds?: readonly string[];
  guildId?: string;
  weatherEpochId?: number;
  reservationId?: string;
  expiresAtMs?: number;
  data?: Record<string, string>;
  micro?: PushMicroPayload;
  notification?: { title: string; body: string };
}

export function pushInput(topic: string, payload: Json): DispatchInput | undefined {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
  const values = Object.fromEntries(Object.entries(payload));
  const topicChannel = topic.slice('push.'.length);
  const requested = Object.hasOwn(pushPriorities, topicChannel) ? pushChannels.find(channel => channel === topicChannel) : undefined;
  const raid = topic === 'push.raid-inbound' || topic === 'push.standing-guard';
  const channel = raid ? 'raids_revenge' : topic === 'push.guild-storm' ? 'guild_totems' : requested;
  if (!channel) return;
  const recipients = typeof values.accountId === 'string' ? [values.accountId] :
    Array.isArray(values.accountIds) ? values.accountIds.filter((id): id is string => typeof id === 'string') : undefined;
  if (raid && !recipients?.length) return;
  const guildId = channel === 'guild_totems' && typeof values.guildId === 'string' ? values.guildId : undefined;
  if (channel === 'guild_totems' && !guildId && !recipients?.length) return;
  const micro = typeof values.shop_epoch_id === 'number' && Number.isSafeInteger(values.shop_epoch_id) && values.shop_epoch_id >= 0 &&
    typeof values.seed_id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(values.seed_id) &&
    typeof values.price === 'number' && Number.isSafeInteger(values.price) && values.price >= 0 &&
    typeof values.expires_at_ms === 'number' && Number.isSafeInteger(values.expires_at_ms) && values.expires_at_ms >= 0
    ? { shop_epoch_id: values.shop_epoch_id, seed_id: values.seed_id, price: values.price, expires_at_ms: values.expires_at_ms } : undefined;
  if ((channel === 'prismatic_drops' || channel === 'bell_jar_catchup') && !micro) return;
  const data: Record<string, string> = {};
  if (raid && typeof values.raidId === 'string') data.raidId = values.raidId;
  if (typeof values.weather === 'string') data.weather = values.weather;
  if (guildId) data.guildId = guildId;
  const expiresAtMs = typeof values.expiresAtMs === 'number' ? values.expiresAtMs : undefined;
  if (expiresAtMs !== undefined) data.expiresAtMs = String(expiresAtMs);
  if (topic === 'push.standing-guard' && typeof values.signal === 'string') {
    data.signal = values.signal;
    const notification = values.signal === 'saved' ? { title: 'You saved the plant!', body: 'You bought enough time and the raid failed.' } :
      values.signal === 'replay' ? { title: 'The raid you guarded is over', body: 'See how it went.' } :
      { title: 'Your guard kicked in!', body: 'You bought your friend more time.' };
    return { channel, ...(recipients ? { accountIds: recipients } : {}), data, notification };
  }
  const weatherEpochId = channel === 'weather_storms' && typeof values.epochId === 'number' && Number.isSafeInteger(values.epochId)
    ? values.epochId : undefined;
  const reservationId = channel === 'bell_jar_catchup' && typeof values.reservationId === 'string' ? values.reservationId : undefined;
  if (channel === 'bell_jar_catchup' && (!reservationId || recipients?.length !== 1)) return;
  return { channel, ...(recipients ? { accountIds: recipients } : {}), ...(micro ? { micro } : {}),
    ...(weatherEpochId === undefined ? {} : { weatherEpochId }),
    ...(reservationId ? { reservationId } : {}),
    ...(guildId ? { guildId } : {}), ...(expiresAtMs === undefined ? {} : { expiresAtMs }), data };
}

export async function dispatchPush(deps: AppDeps, transport: PushTransport, jobId: string, input: DispatchInput): Promise<void> {
  const weather = input.weatherEpochId === undefined ? undefined :
    await deps.store.read(tx => tx.get('weather_epochs', input.weatherEpochId!));
  if (input.weatherEpochId !== undefined && !weather) return;
  const expires = input.micro?.expires_at_ms ?? input.expiresAtMs ?? (weather ? weather.starts_at + weatherEpochMs : undefined);
  if (expires !== undefined && deps.clock.now() >= expires) return;
  const signature = input.micro ? signPushPayload(input.micro, pushSigningKey(deps.config.pushSigningKey ?? '')) : undefined;
  const choice = input.channel === 'weather_storms' ? weather?.weather ?? input.data?.weather :
    input.channel === 'bell_jar_catchup' ? /^sp_(mythic|prismatic)_/.exec(input.micro?.seed_id ?? '')?.[1] : undefined;
  const targetAccounts = input.accountIds ?? (input.guildId ?
    await deps.store.read(async tx => (await tx.find('guild_members', { guild_id: input.guildId!, left_at: null })).map(row => row.account_id)) :
    undefined);
  const payload = { ...input.data, ...(weather ? { weather: weather.weather, weatherEpochId: String(weather.id) } : {}),
    ...(expires === undefined ? {} : { expiresAtMs: String(expires) }) };
  const reserve = (indexed: IndexedDevices) => deps.store.transaction(async tx => {
    const now = deps.clock.now();
    if (expires !== undefined && now >= expires) return [];
    const accounts = await lockAccounts(tx, indexed.keys());
    if (input.reservationId) {
      const row = await tx.get('bell_jar_reservations', input.reservationId);
      if (!row || !accounts.has(row.account_id) || row.claimed_at !== null || row.replaced_at !== null || row.expires_at <= now) return [];
    }
    const candidates: PushCandidate[] = [];
    for (const [accountId, account] of accounts) {
      if (account.ejected_at !== null || account.deleted_at !== null) continue;
      if (input.guildId && !input.accountIds &&
        !(await tx.find('guild_members', { guild_id: input.guildId, account_id: accountId, left_at: null }, { limit: 1 })).length) continue;
      const prefs = await tx.find('push_prefs', { account_id: accountId });
      const channels = Object.fromEntries(prefs.map(row => [row.channel, row.enabled]));
      const selected = filterValues(prefs.find(pref => pref.channel === input.channel)?.filters ?? null);
      if (selected !== null && (!choice || !selected.includes(choice))) continue;
      const fatigue = await updateFatigue(tx, accountId, now);
      const logs = await tx.find('push_dispatch_log', { account_id: accountId }, { gt: { created_at: now - pushDayMs } });
      const deliveries = perNotification(logs.filter(row => row.job_id !== jobId && (row.status === 'sent' || row.status === 'queued')))
        .map(row => row.at);
      for (const deviceId of indexed.get(accountId) ?? []) {
        const device = await tx.get('push_devices', deviceId);
        if (!device || device.account_id !== accountId || device.revoked_at !== null) continue;
        candidates.push({ deviceId: device.id, accountId, token: device.token, offsetMinutes: account.utc_offset_minutes,
          quietOffsetMinutes: account.quiet_offset_minutes,
          quiet: { startMinute: account.quiet_start_minute, durationMinutes: account.quiet_duration_minutes },
          channels, osMuted: device.os_muted, mutedChannels: Array.isArray(device.muted_channels)
            ? device.muted_channels.filter((item): item is string => typeof item === 'string') : [],
          hardcore: fatigue?.hardcore ?? false, throttledUntil: fatigue?.throttled_until ?? null, deliveries });
      }
    }
    const planned = planPush(input.channel, candidates, now);
    return Promise.all(planned.map(async batch => {
      const reserved = [];
      for (const recipient of batch.recipients) {
        const log = await tx.insertIfAbsent('push_dispatch_log', {
          id: deps.ids.next(), device_id: recipient.deviceId, account_id: recipient.accountId,
          status: 'queued', channel: input.channel, job_id: jobId, created_at: now,
        });
        if (log) reserved.push({ token: recipient.token, log });
      }
      return { batch, reserved };
    }));
  });
  let transportError: unknown;
  const send = async ({ batch, reserved }: Awaited<ReturnType<typeof reserve>>[number]) => {
    if (!reserved.length) return;
    const [title, body] = titles[input.channel];
    const response = await transport.sendEachForMulticast({
      tokens: reserved.map(recipient => recipient.token), channel: batch.channel,
      data: { ...payload, notificationId: jobId, priority: batch.priority, ...(signature ? { signedMicroPayload: signature } : {}) },
      notification: input.notification ?? { title, body },
    }).catch((error: unknown) => { transportError ??= error; return undefined; });
    await deps.store.transaction(async tx => {
      await lockAccounts(tx, reserved.map(({ log }) => log.account_id));
      for (const [index, { log }] of reserved.entries()) {
        const result = response?.responses[index];
        await tx.update('push_dispatch_log', log.id, { status: result?.success ? 'sent' : 'failed' });
        if (!result?.success && result && ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'].includes(result.error.code)) {
          const device = await tx.get('push_devices', log.device_id, { forUpdate: true });
          if (device && device.account_id === log.account_id && device.registered_at <= log.created_at) {
            await tx.update('push_devices', device.id, { revoked_at: deps.clock.now() });
          }
        }
      }
    });
  };
  for await (const indexed of deps.pushSegments.recipientPages({ channel: input.channel, choice }, deps.clock.now(), targetAccounts)) {
    if (expires !== undefined && deps.clock.now() >= expires) break;
    for (const batch of await reserve(indexed)) await send(batch);
  }
  if (transportError !== undefined) throw transportError;
}

export const pushJobs: readonly PeriodicJob[] = [
  { name: 'push-segments', intervalMs: 5_000, run: deps => deps.pushSegments.refresh(deps.clock.now()) },
];
