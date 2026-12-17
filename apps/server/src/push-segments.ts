import { pushChannels } from './push.js';
import type { AccountsRow, Json, PushDevicesRow, PushFatigueRow, PushPrefsRow, Reader, Store } from './store/index.js';
import type { PushChannel } from './store/tables/definition.js';

export interface SegmentAudience {
  channel: PushChannel;
  choice: string | undefined;
}

export type IndexedDevices = ReadonlyMap<string, ReadonlySet<string>>;
export const recipientPageSize = 64;

export interface PushSegmentIndex {
  refresh(now: number): Promise<void>;
  recipientPages(audience: SegmentAudience, now: number, accountIds?: readonly string[]): AsyncIterable<IndexedDevices>;
}

type DeviceIdentity = readonly [accountId: string, deviceId: string];

export interface SegmentEntry {
  slot: number;
  revision: number;
  segment: string;
  device: DeviceIdentity;
  refreshAt: number | null;
}

function normalizedFilters(filters: Json | undefined): string[] | null {
  return Array.isArray(filters) ? [...new Set(filters.filter((value): value is string => typeof value === 'string'))].sort() : null;
}

function segmentEntry(device: PushDevicesRow, account: AccountsRow, prefs: readonly PushPrefsRow[],
  fatigue: PushFatigueRow | undefined, now: number): SegmentEntry {
  const muted = Array.isArray(device.muted_channels) ? device.muted_channels : [];
  const channels = pushChannels.filter(channel => !muted.includes(channel) && prefs.find(pref => pref.channel === channel)?.enabled !== false);
  const refreshAt = fatigue?.throttled_until != null && fatigue.throttled_until > now ? fatigue.throttled_until : null;
  const segment = device.revoked_at !== null || account.ejected_at !== null || device.os_muted || channels.length === 0 ? '' : JSON.stringify([
    Math.floor(account.utc_offset_minutes / 60), channels, fatigue?.hardcore ?? false, refreshAt !== null,
    normalizedFilters(prefs.find(pref => pref.channel === 'weather_storms')?.filters),
    normalizedFilters(prefs.find(pref => pref.channel === 'bell_jar_catchup')?.filters),
  ]);
  return { slot: device.segment_slot, revision: device.segment_revision, segment, device: [account.id, device.id],
    refreshAt: segment ? refreshAt : null };
}

export function matchesSegment(segment: string, { channel, choice }: SegmentAudience): boolean {
  if (!segment) return false;
  const [, channels, , , weather, rarities] = JSON.parse(segment) as
    [number, PushChannel[], boolean, boolean, string[] | null, string[] | null];
  const filters = channel === 'weather_storms' ? weather : channel === 'bell_jar_catchup' ? rarities : null;
  return channels.includes(channel) && (filters === null || (choice !== undefined && filters.includes(choice)));
}

export function groupSegmentDevices(devices: Iterable<DeviceIdentity>): IndexedDevices {
  const accounts = new Map<string, Set<string>>();
  for (const [accountId, deviceId] of devices) {
    let entries = accounts.get(accountId);
    if (!entries) accounts.set(accountId, entries = new Set());
    entries.add(deviceId);
  }
  return accounts;
}

export async function readSegmentEntries(reader: Reader, now: number, devices?: readonly PushDevicesRow[]) {
  if (!devices) {
    const [installed, accounts, prefs, fatigue] = await Promise.all([
      reader.find('push_devices', { revoked_at: null }), reader.find('accounts'), reader.find('push_prefs'), reader.find('push_fatigue'),
    ]);
    const accountMap = new Map(accounts.map(account => [account.id, account]));
    const fatigueMap = new Map(fatigue.map(state => [state.account_id, state]));
    const prefsMap = new Map<string, PushPrefsRow[]>();
    for (const pref of prefs) {
      let entries = prefsMap.get(pref.account_id);
      if (!entries) prefsMap.set(pref.account_id, entries = []);
      entries.push(pref);
    }
    return installed.map(device => segmentEntry(device, accountMap.get(device.account_id)!, prefsMap.get(device.account_id) ?? [],
      fatigueMap.get(device.account_id), now));
  }

  const entries: SegmentEntry[] = [];
  const byAccount = new Map<string, PushDevicesRow[]>();
  for (const device of devices) {
    let installed = byAccount.get(device.account_id);
    if (!installed) byAccount.set(device.account_id, installed = []);
    installed.push(device);
  }
  for (const [accountId, installed] of byAccount) {
    const [account, prefs, fatigue] = await Promise.all([
      reader.get('accounts', accountId), reader.find('push_prefs', { account_id: accountId }), reader.get('push_fatigue', accountId),
    ]);
    if (account) entries.push(...installed.map(device => segmentEntry(device, account, prefs, fatigue, now)));
  }
  return entries;
}

export function memoryPushSegmentIndex(store: Store): PushSegmentIndex {
  return {
    async refresh() {},
    async *recipientPages(audience, now, accountIds) {
      const targets = accountIds ? [...new Set(accountIds)] : [undefined];
      for (const accountId of targets) {
        let slot = 0;
        for (;;) {
          const { devices, entries } = await store.read(async reader => {
            const devices = await reader.find('push_devices', {
              revoked_at: null, ...(accountId === undefined ? {} : { account_id: accountId }),
            }, { gt: { segment_slot: slot }, orderBy: [['segment_slot', 'asc']], limit: recipientPageSize });
            return { devices, entries: await readSegmentEntries(reader, now, devices) };
          });
          const members = entries.filter(entry => matchesSegment(entry.segment, audience));
          if (members.length) yield groupSegmentDevices(members.map(entry => entry.device));
          if (devices.length < recipientPageSize) break;
          slot = devices.at(-1)!.segment_slot;
        }
      }
    },
  };
}

export async function readTargetDevices(reader: Reader, accountIds: readonly string[]) {
  const devices: PushDevicesRow[] = [];
  for (const accountId of new Set(accountIds)) {
    devices.push(...await reader.find('push_devices', { account_id: accountId, revoked_at: null }));
  }
  return devices;
}
