import { BELL_JAR, defaultQuietHours, editQuietHours, RAID, WEATHER, type QuietHours } from '@bloomshock/engine';
import { ApiProtocolError } from '../net/api';
import { array, boolean, member, object } from '../net/decode-fields';

export const alertChannelLabels = {
  prismatic_drops: 'Prismatic drops',
  bell_jar_catchup: 'Bell Jar reservations',
  weather_storms: 'Weather and storms',
  guild_totems: 'Guild Storm Totems',
  raids_revenge: 'Raids and revenge',
} as const;
export type AlertChannel = keyof typeof alertChannelLabels;
export const alertChannels = Object.keys(alertChannelLabels) as AlertChannel[];
export const alertWeather = Object.keys(WEATHER.odds) as (keyof typeof WEATHER.odds)[];

export function decodeAlertPreferences(value: unknown) {
  const data = object(value);
  const channels = object(data.channels);
  const filters = object(data.filters);
  return {
    channels: {
      prismatic_drops: boolean(channels.prismatic_drops), bell_jar_catchup: boolean(channels.bell_jar_catchup),
      weather_storms: boolean(channels.weather_storms), guild_totems: boolean(channels.guild_totems),
      raids_revenge: boolean(channels.raids_revenge),
    },
    hardcore: boolean(data.hardcore),
    filters: {
      weather: filters.weather === null ? [...alertWeather] : array(filters.weather, entry => member(entry, alertWeather)),
      bellJarRarities: filters.bellJarRarities === null ? [...BELL_JAR.eligibleRarities] :
        array(filters.bellJarRarities, entry => member(entry, BELL_JAR.eligibleRarities)),
    },
  };
}

export function timeLabel(minutes: number): string {
  const clock = minutes % 1_440;
  return `${String(Math.floor(clock / 60)).padStart(2, '0')}:${String(clock % 60).padStart(2, '0')}`;
}

function timeMinute(raw: string): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(raw.trim());
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) throw new ApiProtocolError('Enter a local time as HH:MM.');
  return Number(match[1]) * 60 + Number(match[2]);
}

export function quietHoursEdit(previous: QuietHours, start: string, end: string, now: number, offset: number): QuietHours {
  const startMinute = timeMinute(start);
  const endMinute = timeMinute(end);
  const durationMinutes = (endMinute - startMinute + 1_440) % 1_440;
  return editQuietHours(previous, startMinute, durationMinutes, now, offset);
}

export const quietHoursRules = RAID.quietHours;
export { defaultQuietHours };
