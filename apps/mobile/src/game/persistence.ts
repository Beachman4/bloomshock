import { validateBoard } from '@bloomshock/engine';
import { record } from '../net/api';
import type { StringStorage } from '../platform/storage';
import type { LocalGarden } from './model';

const KEY = 'garden.demo';
const SCHEMA = 1;

export function loadDemo(storage: StringStorage): LocalGarden | undefined {
  try {
    const raw: unknown = JSON.parse(storage.getString(KEY) ?? 'null');
    const envelope = record(raw);
    if (envelope?.version !== SCHEMA) return undefined;
    const garden = record(envelope.garden);
    const offline = record(garden?.offline);
    const board = record(offline?.board);
    const ftue = record(garden?.ftue);
    if (garden?.mode !== 'demo' || typeof garden.userId !== 'string' || typeof ftue?.primaryId !== 'string' ||
        !['plant', 'first_storm', 'lightning', 'blood_moon', 'siren', 'aurora', 'what_if', 'harvest', 'north_wing',
          'raid_ready', 'raid', 'consignment', 'welcome_plant', 'push', 'complete'].includes(String(ftue.step)) ||
        !['createdAtMs', 'updatedAtMs', 'unlockedBeds', 'suncoins', 'demoTickets', 'utcOffsetMinutes']
          .every(key => typeof garden[key] === 'number' && Number.isSafeInteger(garden[key])) ||
        !['seeds', 'trophies', 'overnightBeds', 'bellJar', 'purchasedSlots', 'events'].every(key => Array.isArray(garden[key])) ||
        !['species', 'bottle', 'quietHours', 'fracture'].every(key => record(garden[key]) !== undefined) ||
        !Array.isArray(offline?.queue) || !Array.isArray(board?.pieces)) {
      return undefined;
    }
    // The versioned envelope is produced exclusively by saveDemo.
    const saved = envelope.garden as LocalGarden;
    validateBoard(saved.offline.board);
    return saved;
  } catch {
    return undefined;
  }
}

export function saveDemo(storage: StringStorage, garden: LocalGarden): void {
  storage.set(KEY, JSON.stringify({ version: SCHEMA, garden }));
}
