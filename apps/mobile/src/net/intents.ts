import type { StringStorage } from '../platform/storage';
import type { ApiPath } from './api';

export interface PendingIntent {
  readonly path: ApiPath;
  readonly body: string;
  readonly key: string;
}

const mutation = /^(?:\/v1\/(?:garden|auction|gacha|belljar|shop)\/|\/v1\/raid\/(?:lock|cut|revenge|pact|shield)$|\/v1\/guild\/storm\/|\/v1\/commerce\/greenhouse-pass\/claim$)/;
export const durableMutation = (path: ApiPath) => mutation.test(path);
export const guildReservationKey = (account: string) => `totem.reservation.v1:${account}`;

export function definitiveStatus(status: number): boolean {
  return status >= 400 && status < 500 && ![401, 408, 425, 429].includes(status);
}

export class IntentJournal {
  constructor(private readonly storage: StringStorage, readonly nextKey: () => string) {}

  private key(account: string) { return `intents.v1:${account}`; }

  list(account: string): readonly PendingIntent[] {
    this.storage.assertDurable?.();
    const raw = this.storage.getString(this.key(account));
    this.storage.assertDurable?.();
    if (raw === undefined) return [];
    const decoded: unknown = JSON.parse(raw);
    if (!Array.isArray(decoded) || decoded.some(entry => typeof entry?.path !== 'string' ||
        !durableMutation(entry.path) || typeof entry.body !== 'string' || typeof entry.key !== 'string')) {
      throw new Error('Saved actions could not be read. Try again before spending or using a charge.');
    }
    return decoded;
  }

  private write(account: string, intents: readonly PendingIntent[]) {
    this.storage.assertDurable?.();
    this.storage.set(this.key(account), JSON.stringify(intents));
    this.storage.assertDurable?.();
  }

  enqueue(account: string, path: ApiPath, body: string, requestedKey?: string): PendingIntent {
    const intents = this.list(account);
    const existing = intents.find(value => value.path === path && value.body === body);
    if (existing) return existing;
    const intent = { path, body, key: requestedKey ?? this.nextKey() };
    this.write(account, [...intents, intent]);
    return intent;
  }

  finish(account: string, intent: PendingIntent, response?: unknown) {
    if (intent.path === '/v1/guild/storm/reserve' && response !== undefined) {
      this.storage.set(guildReservationKey(account), JSON.stringify(response));
    }
    if (intent.path === '/v1/guild/storm/activate' && response !== undefined) {
      this.storage.delete(guildReservationKey(account));
    }
    this.write(account, this.list(account).filter(value =>
      value.key !== intent.key || value.path !== intent.path || value.body !== intent.body));
  }
}
