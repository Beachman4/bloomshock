import { RAID } from './constants.js';
import { assertMoney, EngineError } from './errors.js';
import { uniformDraw } from './prng.js';
import type { RandomSource, TerminalState } from './types.js';

export const minute = 60_000;
export const hour = 60 * minute;
export const day = 24 * hour;

export function reject(message: string): never {
  throw new EngineError('INVALID_RAID_TRANSITION', message);
}

export function raidPercent(amount: number, percent: number): number {
  assertMoney(amount);
  if (!Number.isInteger(percent) || percent < 0 || percent > 100) reject('Invalid percentage.');
  return Number(BigInt(amount) * BigInt(percent) / 100n);
}

export interface QuietHours {
  readonly startMinute: number;
  readonly durationMinutes: number;
  readonly editedAt?: number;
}

export const defaultQuietHours: QuietHours = Object.freeze({ startMinute: 1380, durationMinutes: 510 });

function quietIntervals(schedule: QuietHours, from: number, to: number): readonly (readonly [number, number])[] {
  const startOffset = schedule.startMinute * minute;
  const first = Math.floor((from - startOffset) / day) * day + startOffset;
  const intervals: [number, number][] = [];
  for (let start = first; start < to; start += day) {
    const left = Math.max(from, start);
    const right = Math.min(to, start + schedule.durationMinutes * minute);
    if (right > left) intervals.push([left, right]);
  }
  return intervals;
}

export function editQuietHours(previous: QuietHours, startMinute: number, durationMinutes: number, now: number, offsetMinutes = 0): QuietHours {
  if (!Number.isInteger(startMinute) || startMinute < 0 || startMinute >= 1440 ||
      !Number.isInteger(durationMinutes) || durationMinutes < 0 || durationMinutes > 510 ||
      (previous.editedAt !== undefined && now < previous.editedAt + 7 * day)) reject('You can change Quiet Hours once every 7 days, up to 8.5 hours.');
  const next = { startMinute, durationMinutes, editedAt: now };
  const local = now + offsetMinutes * minute;
  const intervals = [...quietIntervals(previous, local - day, local), ...quietIntervals(next, local, local + day)];
  const endpoints = intervals.flatMap(([start, end]) => [start, end, start + day, end + day]);
  for (const end of endpoints) {
    if (end < local || end > local + day) continue;
    const quietMs = intervals.reduce((total, [left, right]) =>
      total + Math.max(0, Math.min(end, right) - Math.max(end - day, left)), 0);
    if (quietMs > 510 * minute) reject('That’s more than 8.5 quiet hours in one day. Pick a closer time.');
  }
  return next;
}

export interface RaidAccount {
  readonly balance: number;
  readonly charges: number;
  readonly shields: number;
  readonly lastShieldEarned?: number;
  readonly lastShieldActivated?: number;
  readonly immunityUntil?: number;
  readonly onboardingImmunityUntil?: number;
  readonly voluntaryHold: boolean;
  readonly row?: string;
  readonly sisterInviteRows?: readonly string[];
  readonly guild?: string;
  readonly formerGuilds?: Readonly<Record<string, number>>;
  readonly guards?: readonly StandingGuard[];
  readonly brandedUntil?: number;
  readonly lanternBedId?: string;
}

export interface StandingGuard {
  readonly id: string;
  readonly armedAt: number;
  readonly installed: boolean;
}

export interface RaidFruit {
  readonly privateGarden?: boolean;
  readonly owner: string;
  readonly bedId: string;
  readonly stacks: number;
  readonly suncoins: number;
  readonly cloakUntil?: number;
  readonly overnight?: boolean;
  readonly terminal?: TerminalState;
  readonly releasedTransfers: number;
  readonly hazardBonus?: boolean;
}

export interface BeaconInput {
  readonly quiet: QuietHours;
  /** A server-normalized local clock with a stable midnight for this schedule. */
  readonly offsetMinutes: number;
  readonly p3Muted?: boolean;
  readonly fatigued?: boolean;
}

export function raidBeacon(account: RaidAccount, fruit: RaidFruit, clock: BeaconInput, now: number) {
  const local = now + clock.offsetMinutes * minute;
  const start = Math.floor((local - clock.quiet.startMinute * minute) / day) * day + clock.quiet.startMinute * minute;
  const inQuiet = local < start + clock.quiet.durationMinutes * minute;
  const lantern = account.lanternBedId === fruit.bedId;
  return {
    exposed: !fruit.privateGarden && !fruit.terminal && account.voluntaryHold && fruit.stacks >= (lantern ? 2 : 3) &&
      now >= (account.onboardingImmunityUntil ?? -Infinity) &&
      now >= (fruit.cloakUntil ?? -Infinity) && now >= (account.immunityUntil ?? -Infinity) && (!inQuiet || !!fruit.overnight),
    lantern,
    overnightWindow: inQuiet ? start - clock.offsetMinutes * minute : null,
  };
}

export function raidEligible(a: RaidAccount, b: RaidAccount, now: number): boolean {
  const recentlyLeft = (guilds: RaidAccount['formerGuilds'], guild: string) =>
    guilds !== undefined && Object.hasOwn(guilds, guild) &&
    now - (guilds[guild] ?? -Infinity) < RAID.exGuildHours * hour;
  return !(a.row && (a.row === b.row || b.sisterInviteRows?.includes(a.row))) &&
    !(b.row && a.sisterInviteRows?.includes(b.row)) &&
    !(a.guild && (a.guild === b.guild || recentlyLeft(b.formerGuilds, a.guild))) &&
    !(b.guild && recentlyLeft(a.formerGuilds, b.guild)) &&
    !(a.formerGuilds && b.formerGuilds && Object.getOwnPropertyNames(a.formerGuilds).some(guild =>
      recentlyLeft(a.formerGuilds, guild) && recentlyLeft(b.formerGuilds, guild)));
}

export function nemesisEligible(a: RaidAccount, b: RaidAccount, now: number): boolean {
  return !!a.row && !!b.row && raidEligible(a, b, now);
}

export function drawRaidNemesis(
  accounts: Readonly<Record<string, RaidAccount>>, accountId: string, now: number, random: RandomSource,
): string | undefined {
  const account = accounts[accountId] ?? reject('Unknown account.');
  const candidates = Object.keys(accounts).filter(id => id !== accountId && nemesisEligible(account, accounts[id]!, now)).sort();
  return candidates.length ? candidates[Math.floor(uniformDraw(random) * candidates.length)] : undefined;
}

export function raidStakingEnabled(medianMatchSeconds: number, regionalSignOff: boolean): boolean {
  return regionalSignOff && medianMatchSeconds >= 0 && medianMatchSeconds < RAID.trophyStaking.medianMatchUnderSeconds;
}

export type Vine = 'real' | 'decoy' | 'trap';

export interface RaidVine {
  readonly kind: Vine;
  readonly tell: Vine;
}

export function createRaidBoard(overnight: boolean, random: RandomSource, trapSlot?: number): readonly RaidVine[] {
  if (!overnight && (!Number.isInteger(trapSlot) || trapSlot! < 0 || trapSlot! >= 6)) reject('Choose a defender trap slot.');
  const slots: Vine[] = overnight ? ['real', 'real', 'real', 'decoy', 'trap', 'trap'] : ['real', 'real', 'real', 'real', 'decoy'];
  for (let i = slots.length - 1; i > 0; i--) {
    const other = Math.floor(uniformDraw(random) * (i + 1));
    [slots[i], slots[other]] = [slots[other]!, slots[i]!];
  }
  if (!overnight) slots.splice(trapSlot!, 0, 'trap');
  return slots.map(kind => {
    const other = (['real', 'decoy', 'trap'] as const).filter(vine => vine !== kind);
    return { kind, tell: uniformDraw(random) < RAID.vines.tellProbability ? kind : other[Math.floor(uniformDraw(random) * other.length)]! };
  });
}

