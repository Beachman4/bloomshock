import { ed25519 } from '@noble/curves/ed25519';
import { record } from '../net/api';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;

function base64(value: string): Uint8Array | undefined {
  if (!value || value.length % 4 === 1 || !/^[A-Za-z0-9_-]+$/.test(value)) return;
  const bytes = new Uint8Array(Math.floor(value.length * 6 / 8));
  let accumulator = 0;
  let bits = 0;
  let index = 0;
  for (const char of value) {
    accumulator = (accumulator << 6) | alphabet.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[index++] = accumulator >>> bits;
    }
  }
  if ((accumulator & ((1 << bits) - 1)) === 0) return bytes;
}

function publicKeyBytes(key: string) {
  const raw = key.trim();
  if (/^[0-9a-f]{64}$/i.test(raw)) {
    return Uint8Array.from(raw.match(/../g)!, pair => Number.parseInt(pair, 16));
  }
  const normalize = key.trim().replace(/-----[^-]+-----|\s/g, '').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const bytes = base64(normalize);
  if (bytes?.length === 32) return bytes;
  const prefix = [0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00];
  if (bytes?.length === 44 && prefix.every((byte, index) => bytes[index] === byte)) return bytes.slice(12);
}

type Priority = 'P1' | 'P2' | 'P3';
export type PushDestination =
  | { kind: 'home' }
  | { kind: 'shop'; epochId: number; seedId: string; price: number }
  | { kind: 'bell_jar'; epochId: number; seedId: string; reservationId?: string }
  | { kind: 'forecast' }
  | { kind: 'raid' | 'raid_settled'; raidId: string };

function integer(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function verifyToken(token: string, key: string) {
  if (token.length > 2048) return;
  const [body, signature, extra] = token.split('.');
  if (!body || !signature || extra !== undefined || signature.length !== 86) return;
  const decoded = base64(body);
  const proof = base64(signature);
  const publicKey = publicKeyBytes(key);
  if (!decoded || !proof || !publicKey) return;
  try {
    if (!ed25519.verify(proof, Uint8Array.from(body, char => char.charCodeAt(0)), publicKey, { zip215: false })) return;
    return record(JSON.parse(String.fromCharCode(...decoded)));
  } catch {
    return;
  }
}

export function routePushPayload(input: unknown, options: {
  publicKey: string; wallNowMs: number; clock_offset_ms: number; opened?: ReadonlySet<string>;
}): PushDestination {
  const data = record(input);
  if (!data || typeof data.signedMicroPayload !== 'string' || typeof data.notificationId !== 'string' ||
      !idPattern.test(data.notificationId) || options.opened?.has(data.notificationId) ||
      options.opened?.has(data.signedMicroPayload)) return { kind: 'home' };
  const payload = verifyToken(data.signedMicroPayload, options.publicKey);
  const expires = payload?.expires_at_ms;
  const now = options.wallNowMs + options.clock_offset_ms;
  if (!payload || !integer(expires) || !Number.isFinite(now)) return { kind: 'home' };
  if (payload.notification_id !== undefined && payload.notification_id !== data.notificationId) return { kind: 'home' };
  const priority: unknown = payload.priority ?? data.priority;
  if (!(['P1', 'P2', 'P3'] satisfies Priority[]).includes(priority as Priority) ||
      (payload.priority !== undefined && data.priority !== undefined && payload.priority !== data.priority)) {
    return { kind: 'home' };
  }
  if (priority === 'P3') {
    const raidId = payload.raid_id ?? payload.raidId;
    if (payload.priority !== 'P3' || typeof raidId !== 'string' || !idPattern.test(raidId) ||
        (data.raidId !== undefined && raidId !== data.raidId)) return { kind: 'home' };
    return { kind: now >= expires ? 'raid_settled' : 'raid', raidId };
  }
  const { shop_epoch_id: epochId, seed_id: seedId, price } = payload;
  const shop = integer(epochId) && typeof seedId === 'string' && idPattern.test(seedId) && integer(price)
    ? { epochId, seedId, price } : undefined;
  if (!shop) return payload.priority === 'P2' && now < expires ? { kind: 'forecast' } : { kind: 'home' };
  const reservation = payload.reservation_id;
  const reservationId = typeof reservation === 'string' && idPattern.test(reservation) ? reservation : undefined;
  if (reservationId || now >= expires) return { kind: 'bell_jar', epochId: shop.epochId, seedId: shop.seedId,
    ...(reservationId ? { reservationId } : {}) };
  return { kind: 'shop', ...shop };
}
