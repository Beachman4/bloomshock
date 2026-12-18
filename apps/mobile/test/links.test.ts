import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { routePushPayload } from '../src/links/push';
import { forgetPushShop, pushShopQuote, rememberPushShop, verifiedPushShop } from '../src/links/push-destinations';
import { parsePublicLink, publicInviter } from '../src/links/routes';
import { ServerClock } from '../src/net/clock';

const keys = generateKeyPairSync('ed25519');
const publicKey = keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
const env = { publicKey, wallNowMs: 9_000, clock_offset_ms: 999 };
const expires_at_ms = 10_000;
const payload = { shop_epoch_id: 23, seed_id: 'sp_mythic_01', price: 500, expires_at_ms };
const notice = (value: object, priority: string) => {
  const body = Buffer.from(JSON.stringify(value)).toString('base64url');
  const signature = sign(null, Buffer.from(body), keys.privateKey).toString('base64url');
  return { priority, notificationId: 'notification-1', signedMicroPayload: body + '.' + signature };
};

describe('public links', () => {
  it.each(['bloomshock://', 'bloomshock:///', 'https://bloomshock.app/', 'https://bloomshock.the9grounds.com/'])('parses %s', host => {
    expect(parsePublicLink(host + 's/abc_def')).toEqual({ kind: 'sos', token: 'abc_def' });
    expect(parsePublicLink(host + 'r/a1-2')).toEqual({ kind: 'replay', code: 'a1-2' });
    expect(parsePublicLink(host + 'h/hold_me?utm_campaign=first-front')).toEqual({ kind: 'hold', code: 'hold_me' });
    expect(parsePublicLink(host + 'd/41/share')).toEqual({ kind: 'daily', day: 41, code: 'share' });
  });
  it.each([
    'https://bloomshock.app.evil.test/s/x', 'http://bloomshock.app/r/x', 'https://bloomshock.app@evil.test/s/token',
    'https://bloomshock.the9grounds.com.evil.test/s/x', 'http://bloomshock.the9grounds.com/r/x', 'bloomshock://r/a%2Fb',
    'bloomshock://d/0/x', 'bloomshock://s/token/extra', 'https://bloomshock.the9grounds.com@evil.test/s/token',
  ])('rejects %s', url => {
    expect(parsePublicLink(url)).toBeUndefined();
  });
  it('recognizes the exact server-issued ranked entry ticket format', () => {
    const entryTicket = '20200.' + 's'.repeat(43);
    expect(parsePublicLink('bloomshock://daily-storm?entryTicket=' + entryTicket)).toEqual({ kind: 'ranked', entryTicket });
  });
  it('accepts UUID referrals only in explicit invite links and keeps UUID replays separate', () => {
    const code = '9fa188f4-7fff-4adb-92dd-f31966c82dab';
    expect(parsePublicLink(`bloomshock://invite/${code}`)).toEqual({ kind: 'invite', code });
    expect(parsePublicLink(`bloomshock://r/${code}`)).toEqual({ kind: 'replay', code });
    expect(publicInviter('invite-7')).toBeUndefined();
    expect(publicInviter(code)).toBe(code);
  });
});

describe('signed push routing', () => {
  it.each(['P1', 'P2'])('routes %s at the server-adjusted expiration boundary', priority => {
    const data = notice(payload, priority);
    expect(routePushPayload(data, env)).toEqual({ kind: 'shop', epochId: 23, seedId: 'sp_mythic_01', price: 500 });
    expect(routePushPayload(data, { ...env, clock_offset_ms: 1_000 })).toEqual({ kind: 'bell_jar', epochId: 23, seedId: 'sp_mythic_01' });
    expect(routePushPayload(data, { ...env, clock_offset_ms: 1_001 })).toEqual({ kind: 'bell_jar', epochId: 23, seedId: 'sp_mythic_01' });
  });
  it('requires the raid ID and P3 priority inside the signed payload', () => {
    const data = notice({ raid_id: 'server-raid', priority: 'P3', expires_at_ms }, 'P3');
    expect(routePushPayload(data, env)).toEqual({ kind: 'raid', raidId: 'server-raid' });
    expect(routePushPayload(data, { ...env, clock_offset_ms: 1_000 })).toEqual({ kind: 'raid_settled', raidId: 'server-raid' });
    expect(routePushPayload({ ...data, raidId: 'other-raid' }, env)).toEqual({ kind: 'home' });
    expect(routePushPayload({ ...data, priority: 'P1' }, env)).toEqual({ kind: 'home' });
    expect(routePushPayload({ ...notice(payload, 'P3'), raidId: 'raid' }, env)).toEqual({ kind: 'home' });
  });
  it('rejects tampering, replay, unsigned and structurally malformed pushes', () => {
    const good = notice(payload, 'P1');
    for (const input of [undefined, { priority: 'P3', raidId: 'raid' }, { ...good, signedMicroPayload: 'a' + good.signedMicroPayload },
      notice({ ...payload, expires_at_ms: '10000' }, 'P1'), notice({ ...payload, price: -1 }, 'P1')]) {
      expect(routePushPayload(input, env)).toEqual({ kind: 'home' });
    }
    expect(routePushPayload(good, { ...env, opened: new Set([good.signedMicroPayload]) })).toEqual({ kind: 'home' });
    expect(routePushPayload(good, { ...env, opened: new Set([good.notificationId]) })).toEqual({ kind: 'home' });
  });
  it('restores the last server offset before the first request', () => {
    const clock = new ServerClock(() => 1000);
    const offsets: number[] = [];
    clock.persistOffset(-20, offset => offsets.push(offset));
    expect(clock.now()).toBe(980);
    clock.observe('1000', 1000, 1000);
    expect(offsets).toEqual([0]);
  });
  it('requires an in-memory shop token and resolves Bell Jar at its locked price', () => {
    const data = notice({ ...payload, priority: 'P1', reservation_id: 'reserved' }, 'P1');
    const destination = routePushPayload(data, env);
    expect(destination).toEqual({ kind: 'bell_jar', epochId: 23, seedId: 'sp_mythic_01', reservationId: 'reserved' });
    if (destination.kind !== 'bell_jar') throw new Error('Expected a verified reservation hint.');
    expect(verifiedPushShop('external-epoch=23')).toBeUndefined();
    const token = rememberPushShop('private-token', destination);
    const slot = { slot: 5, kind: 'flora' as const, rarity: 'mythic' as const, speciesId: 'sp_mythic_01', price: 1000 };
    const stock = { shopEpochId: 23, startsAtMs: 0, expiresAtMs: 20_000, slots: [slot] };
    const reservation = { ...slot, price: 1400, shopEpochId: 23, expiresAtMs: 12_000, lockedBasePrice: 700, reservationId: 'reserved' };
    expect(pushShopQuote(verifiedPushShop(token)!, stock, [reservation], 10_000)).toMatchObject({
      kind: 'reservation', reservation: { price: 1400, lockedBasePrice: 700 },
    });
    expect(pushShopQuote(destination, stock, [], 10_000)).toBeUndefined();
    forgetPushShop(token);
    expect(verifiedPushShop(token)).toBeUndefined();
  });
  it('routes a signed forecast but treats an unsigned tap as home with no data', () => {
    expect(routePushPayload(notice({ priority: 'P2', weather_epoch_id: 10, expires_at_ms }, 'P2'), env)).toEqual({ kind: 'forecast' });
    expect(routePushPayload({ priority: 'P2', weather: 'aurora', epochId: 10 }, env)).toEqual({ kind: 'home' });
  });
});
