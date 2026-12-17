import { HttpError } from '../errors.js';

const substitutions: Readonly<Record<string, string>> = {
  '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '@': 'a', '$': 's', '!': 'i',
};

const bannedFragments = /(?:fuck|shit|bitch|cunt|nigg[ae]|faggot|kike|chink|rape(?:r|ist)|retard|whore|nazis?)/;
const bannedWords = /^(?:ass|asshole|bastard|cock|dick|fag|piss|slut|twat)$/;

export function normalizeForModeration(input: string): string {
  return [...input.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')]
    .map(character => substitutions[character] ?? character)
    .join('');
}

export function containsProfanity(input: string): boolean {
  const normalized = normalizeForModeration(input);
  const words = normalized.split(/[^a-z]+/);
  const joined = words.join('');
  return bannedFragments.test(joined) || words.some(word => bannedWords.test(word)) || bannedWords.test(joined);
}

export function checkVisibleString(input: string): void {
  if (containsProfanity(input)) throw new HttpError(422, 'PROFANITY', 'Choose wording without profanity or slurs.');
}

export function checkHandle(handle: string): void {
  if (!/^[A-Za-z0-9_]{3,20}$/.test(handle)) {
    throw new HttpError(422, 'INVALID_HANDLE', 'Handles must have 3 to 20 letters, digits or underscores.');
  }
  checkVisibleString(handle);
}
