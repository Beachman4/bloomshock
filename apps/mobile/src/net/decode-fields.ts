import { ApiProtocolError, record } from './api';

export function object(value: unknown) {
  const data = record(value);
  if (!data) throw new ApiProtocolError();
  return data;
}

export function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new ApiProtocolError();
  return value;
}

export function integer(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new ApiProtocolError();
  }
  return value;
}

export function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new ApiProtocolError();
  return value;
}

export function array<T>(value: unknown, decode: (entry: unknown) => T): T[] {
  if (!Array.isArray(value)) throw new ApiProtocolError();
  return value.map(decode);
}

export function member<T extends string>(value: unknown, choices: readonly T[]): T {
  const match = choices.find(choice => choice === value);
  if (match === undefined) throw new ApiProtocolError();
  return match;
}
