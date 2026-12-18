import { describe, expect, it, vi } from 'vitest';
import { SKU_REGISTRY } from '@bloomshock/engine';
import { defaultPosthogHost, loadConfig } from '../src/config.js';
import { createPostHogClient, deferPostHog } from '../src/services/posthog.js';
import type { PostHogEvent } from '../src/services/posthog.js';
import { writeTelemetry, ingestTelemetry } from '../src/telemetry.js';
import { recordHerbarium } from '../src/services/genetics.js';
import { MemoryStore } from '../src/store/index.js';
import { createHarness, productionEnv, TestClock } from './support.js';

function jsonResponse(status = 200, body: unknown = { status: 1 }) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function captureCollector() {
  const sent: { url: string; apiKey: string; batch: PostHogEvent[] }[] = [];
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const parsed = JSON.parse(String(init?.body ?? '{}')) as { api_key: string; batch: PostHogEvent[] };
    sent.push({ url, apiKey: parsed.api_key, batch: parsed.batch });
    return jsonResponse(200);
  });
  return {
    sent,
    fetchMock: fetchMock as unknown as typeof fetch,
    events: () => sent.flatMap(entry => entry.batch),
  };
}

describe('PostHog config', () => {
  it('defaults POSTHOG_HOST and validates protocol/origin constraints', () => {
    const dev = loadConfig({ NODE_ENV: 'test', POSTHOG_API_KEY: '  phc_test_key  ', POSTHOG_HOST: 'http://localhost:8000/' });
    expect(dev.posthogApiKey).toBe('phc_test_key');
    expect(dev.posthogHost).toBe('http://localhost:8000');

    const defaults = loadConfig({ NODE_ENV: 'test', POSTHOG_API_KEY: '   ' });
    expect(defaults.posthogApiKey).toBeUndefined();
    expect(defaults.posthogHost).toBe(defaultPosthogHost);

    const prod = loadConfig({ ...productionEnv, POSTHOG_API_KEY: 'phc_live', POSTHOG_HOST: 'https://eu.i.posthog.com' });
    expect(prod.posthogApiKey).toBe('phc_live');
    expect(prod.posthogHost).toBe('https://eu.i.posthog.com');

    for (const badHost of ['http://us.i.posthog.com', 'https://us.i.posthog.com/batch', 'https://user@us.i.posthog.com', 'not-a-url']) {
      expect(() => loadConfig({ ...productionEnv, POSTHOG_HOST: badHost })).toThrow('Invalid POSTHOG_HOST');
    }
  });
});

describe('PostHog client batching, retries, eviction, and no-op', () => {
  it('is a complete no-op when POSTHOG_API_KEY is unset', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200));
    const client = createPostHogClient(
      { posthogHost: defaultPosthogHost },
      new TestClock(),
      fetchMock as unknown as typeof fetch,
    );
    client.capture({ distinct_id: 'acc-1', event: 'account_created' });
    await client.flush();
    await client.close();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('batches events to /batch/ with expected payload shape and splits over batch size', async () => {
    const clock = new TestClock(1_800_000_000_000);
    const collector = captureCollector();
    const client = createPostHogClient(
      { posthogApiKey: 'phc_key_123', posthogHost: 'https://us.i.posthog.com' },
      clock,
      collector.fetchMock,
      { flushIntervalMs: 60_000, flushAt: 500 },
    );
    try {
      for (let i = 0; i < 125; i++) {
        client.capture({ distinct_id: `u-${i}`, event: 'test_event', properties: { index: i } });
      }
      await client.flush();
      expect(collector.sent).toHaveLength(2);
      expect(collector.sent[0]!.url).toBe('https://us.i.posthog.com/batch/');
      expect(collector.sent[0]!.apiKey).toBe('phc_key_123');
      expect(collector.sent[0]!.batch).toHaveLength(100);
      expect(collector.sent[1]!.batch).toHaveLength(25);
      expect(collector.sent[0]!.batch[0]).toEqual({
        distinct_id: 'u-0',
        event: 'test_event',
        timestamp: new Date(1_800_000_000_000).toISOString(),
        properties: { $lib: 'bloomshock-server', index: 0 },
      });
    } finally {
      await client.close();
    }
  });

  it('evicts oldest events when exceeding buffer capacity', async () => {
    const collector = captureCollector();
    const client = createPostHogClient(
      { posthogApiKey: 'phc_cap', posthogHost: 'https://us.i.posthog.com' },
      new TestClock(),
      collector.fetchMock,
      { flushIntervalMs: 60_000, flushAt: 10_000, maxBufferSize: 5, batchSize: 10 },
    );
    try {
      for (let i = 0; i < 8; i++) {
        client.capture({ distinct_id: 'u', event: 'ev', properties: { i } });
      }
      await client.flush();
      expect(collector.events().map(e => e.properties?.i)).toEqual([3, 4, 5, 6, 7]);
    } finally {
      await client.close();
    }
  });

  it('retries transient 5xx failures and drops non-retryable 400 responses', async () => {
    let calls = 0;
    const delivered: PostHogEvent[] = [];
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      calls++;
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { batch: PostHogEvent[] };
      if (calls === 1) return jsonResponse(503);
      if (calls === 2) {
        delivered.push(...parsed.batch);
        return jsonResponse(200);
      }
      return jsonResponse(400);
    });
    const client = createPostHogClient(
      { posthogApiKey: 'phc_retry', posthogHost: 'https://us.i.posthog.com' },
      new TestClock(),
      fetchMock as unknown as typeof fetch,
      { flushIntervalMs: 60_000, retryBaseDelayMs: 1, flushAt: 50 },
    );
    try {
      client.capture({ distinct_id: 'u-1', event: 'transient_ok' });
      await client.flush();
      expect(calls).toBe(2);
      expect(delivered.map(e => e.event)).toEqual(['transient_ok']);

      client.capture({ distinct_id: 'u-2', event: 'bad_payload' });
      await client.flush();
      expect(calls).toBe(3); // 400 dropped without retry
    } finally {
      await client.close();
    }
  });
});

describe('PostHog post-commit transaction semantics and server telemetry forwarding', () => {
  it('flushes deferred events only after commit and discards them on rollback (MemoryStore & PostgresStore)', async () => {
    for (const storeKind of ['memory', 'pglite'] as const) {
      const collector = captureCollector();
      const posthog = createPostHogClient(
        { posthogApiKey: 'phc_tx', posthogHost: 'https://us.i.posthog.com' },
        new TestClock(),
        collector.fetchMock,
        { flushIntervalMs: 60_000, flushAt: 500 },
      );
      const h = await createHarness({ store: storeKind, overrides: { posthog } });
      try {
        await expect(h.store.transaction(async tx => {
          deferPostHog(tx, { distinct_id: 'acc-rollback', event: 'should_not_emit' });
          throw new Error('boom');
        })).rejects.toThrow('boom');

        await h.store.transaction(async tx => {
          deferPostHog(tx, { distinct_id: 'acc-commit', event: 'committed_event', properties: { storeKind } });
        });

        await posthog.flush();
        expect(collector.events().map(e => e.event)).toEqual(['committed_event']);
        expect(collector.events()[0]?.properties?.storeKind).toBe(storeKind);
      } finally {
        await h.close();
      }
    }
  }, 30_000);

  it('auto-forwards app & web telemetry with revenue enrichment and client dedupe', async () => {
    const collector = captureCollector();
    const clock = new TestClock(1_800_000_000_000);
    const posthog = createPostHogClient(
      { posthogApiKey: 'phc_tel', posthogHost: 'https://us.i.posthog.com' },
      clock,
      collector.fetchMock,
      { flushIntervalMs: 60_000, flushAt: 500 },
    );
    const h = await createHarness({ clock, overrides: { posthog } });
    try {
      const player = await h.guest('device-tel-000000000000000000000001');
      await h.store.transaction(async tx => {
        await writeTelemetry(tx, h.deps.ids, 'app', {
          account_id: player.accountId,
          cohort_id: 'organic',
          ts_ms: clock.now(),
          config_version: h.deps.config.configVersion,
          tx_id: 'tx-buy-1',
          balance_delta: [{ currency: 'dewdrops', amount: 1100, subledger: 'purchased' }],
          event: 'purchase_verified',
          properties: { sku_id: 'bs_dew_999' },
        });
        await writeTelemetry(tx, h.deps.ids, 'app', {
          account_id: player.accountId,
          cohort_id: 'organic',
          ts_ms: clock.now(),
          config_version: h.deps.config.configVersion,
          tx_id: 'tx-ref-1',
          balance_delta: [{ currency: 'dewdrops', amount: -1100, subledger: 'purchased' }],
          event: 'purchase_refunded',
          properties: { sku_id: 'bs_dew_999' },
        });
        await writeTelemetry(tx, h.deps.ids, 'web', {
          anon_web_id: 'anon_web_42',
          ts_ms: clock.now(),
          share_code: 'share_abc',
          artifact_type: 'replay',
          channel: 'web',
          event: 'share_link_clicked',
        });
      });

      const clientEvent = {
        account_id: player.accountId,
        cohort_id: 'organic',
        ts_ms: clock.now(),
        config_version: h.deps.config.configVersion,
        tx_id: 'tx-client-1',
        balance_delta: [],
        event: 'offer_impression',
        properties: { sku_id: 'bs_starter_099' },
      };
      // Ingest twice — second is a duplicate and must not re-emit to PostHog.
      await ingestTelemetry(h.deps, player.accountId, [clientEvent]);
      await ingestTelemetry(h.deps, player.accountId, [clientEvent]);

      await posthog.flush();
      const events = collector.events();

      const verified = events.find(e => e.event === 'purchase_verified');
      expect(verified).toMatchObject({
        distinct_id: player.accountId,
        event: 'purchase_verified',
        properties: {
          $lib: 'bloomshock-server',
          telemetry_family: 'app',
          sku_id: 'bs_dew_999',
          price_cents: SKU_REGISTRY.bs_dew_999.priceCents,
          revenue_usd: 9.99,
        },
      });

      const refunded = events.find(e => e.event === 'purchase_refunded');
      expect(refunded).toMatchObject({
        distinct_id: player.accountId,
        event: 'purchase_refunded',
        properties: {
          sku_id: 'bs_dew_999',
          price_cents: SKU_REGISTRY.bs_dew_999.priceCents,
          revenue_usd: -9.99,
        },
      });

      const webEvent = events.find(e => e.event === 'share_link_clicked');
      expect(webEvent).toMatchObject({
        distinct_id: 'anon_web_42',
        event: 'share_link_clicked',
        properties: {
          telemetry_family: 'web',
          share_code: 'share_abc',
          artifact_type: 'replay',
          channel: 'web',
        },
      });

      expect(events.filter(e => e.event === 'offer_impression')).toHaveLength(1);
    } finally {
      await h.close();
    }
  });

  it('captures server lifecycle events across accounts, oauth, meta-rewards, herbarium, polls, and push', async () => {
    const collector = captureCollector();
    const clock = new TestClock(1_800_000_000_000);
    const posthog = createPostHogClient(
      { posthogApiKey: 'phc_life', posthogHost: 'https://us.i.posthog.com' },
      clock,
      collector.fetchMock,
      { flushIntervalMs: 60_000, flushAt: 500 },
    );
    const h = await createHarness({
      clock,
      overrides: {
        posthog,
        oauthVerifier: async (_provider, token) => ({ sub: 'sub-' + token }),
      },
    });
    try {
      // Guest create + restore (only 1 account_created)
      const deviceKey = 'device-lifecycle-000000000000000001';
      const player = await h.guest(deviceKey);
      await h.guest(deviceKey);

      // OAuth link, sign-in, unlink
      const linkRes = await h.authed(player, {
        method: 'POST', url: '/v1/auth/oauth/link', payload: { provider: 'google', idToken: 'tok-1' },
      });
      expect(linkRes.statusCode).toBe(200);
      // Idempotent re-link should not double-emit oauth_linked
      await h.authed(player, {
        method: 'POST', url: '/v1/auth/oauth/link', payload: { provider: 'google', idToken: 'tok-1' },
      });
      const signInRes = await h.app.inject({
        method: 'POST', url: '/v1/auth/oauth/signin', payload: { provider: 'google', idToken: 'tok-1' },
      });
      expect(signInRes.statusCode).toBe(200);
      const unlinkRes = await h.authed(player, {
        method: 'DELETE', url: '/v1/auth/oauth/google',
      });
      expect(unlinkRes.statusCode).toBe(200);

      // Meta reward claim (idempotent second claim should not double-emit)
      const gift1 = await h.authed(player, { method: 'POST', url: '/v1/rewards/daily-gift/claim' });
      expect(gift1.statusCode).toBe(200);
      const gift2 = await h.authed(player, { method: 'POST', url: '/v1/rewards/daily-gift/claim' });
      expect(gift2.statusCode).toBe(200);

      // Herbarium record
      await h.store.transaction(async tx => {
        const account = (await tx.get('accounts', player.accountId))!;
        const [plant] = await tx.find('plants', { account_id: player.accountId });
        const mutated = await tx.update('plants', plant!.id, {
          gene: 'half_moon', gene_pattern: 1, gene_source: 'roll', peak_shatter_pp: 42,
        });
        await recordHerbarium(tx, h.deps, account, mutated, 'harvest', null, clock.now());
      });

      // Poll vote (using a share replay)
      await h.store.transaction(async tx => {
        await tx.insert('share_replays', {
          code: 'pollcode1', account_id: player.accountId, kind: 'harvest',
          event_log: { speciesId: 'sp_common_01', strikes: ['rain'], shatterPercent: 30 },
          created_at: clock.now(),
        });
      });
      const voteRes = await h.app.inject({
        method: 'POST', url: '/v1/public/poll/pollcode1/vote',
        payload: { predict: 'survive', anonWebId: 'web_voter_9' },
      });
      expect(voteRes.statusCode).toBe(200);

      // Push device register + open
      const regRes = await h.authed(player, {
        method: 'POST', url: '/v1/push/devices', payload: { token: 'fcm-tok-1', platform: 'android' },
      });
      expect(regRes.statusCode).toBe(200);
      const { deviceId } = regRes.json<{ deviceId: string }>();
      await h.store.transaction(async tx => {
        await tx.insert('job_outbox', {
          id: 'job-99', topic: 'push.weather_storms', payload: {},
          created_at: clock.now(), available_at: clock.now(),
        });
        await tx.insert('push_dispatch_log', {
          id: h.deps.ids.next(), device_id: deviceId, account_id: player.accountId,
          status: 'sent', channel: 'weather_storms', job_id: 'job-99', created_at: clock.now(),
        });
      });
      const openRes = await h.authed(player, {
        method: 'POST', url: '/v1/push/opened', payload: { deviceId, notificationId: 'job-99' },
      });
      expect(openRes.statusCode).toBe(200);

      // Account delete
      const delRes = await h.authed(player, {
        method: 'POST', url: '/v1/account/delete', payload: { confirm: true },
      });
      expect(delRes.statusCode).toBe(200);

      await posthog.flush();
      const events = collector.events();

      expect(events.filter(e => e.event === 'account_created')).toHaveLength(1);
      expect(events.find(e => e.event === 'account_created')?.properties).toMatchObject({
        internal_test: false,
        $set: { cohort_id: 'organic', internal_test: false },
      });
      expect(events.filter(e => e.event === 'oauth_linked')).toHaveLength(1);
      expect(events.find(e => e.event === 'oauth_linked')?.properties).toMatchObject({ provider: 'google' });
      expect(events.find(e => e.event === 'oauth_signed_in')?.properties).toMatchObject({ provider: 'google', internal_test: false });
      expect(events.find(e => e.event === 'oauth_unlinked')?.properties).toMatchObject({ provider: 'google' });
      expect(events.filter(e => e.event === 'meta_reward_claimed')).toHaveLength(1);
      expect(events.find(e => e.event === 'meta_reward_claimed')?.properties).toMatchObject({
        source: 'daily-shop-gift',
        reason: 'reward.daily-gift',
      });
      expect(events.find(e => e.event === 'herbarium_recorded')?.properties).toMatchObject({
        gene: 'half_moon', gene_source: 'roll', terminal: 'harvest', peak_shatter_pp: 42,
      });
      expect(events.find(e => e.event === 'poll_voted')).toMatchObject({
        distinct_id: 'web_voter_9',
        properties: { code: 'pollcode1', source: 'replay', prediction: 'survive', outcome: 'survive', correct: true },
      });
      expect(events.find(e => e.event === 'push_device_registered')?.properties).toMatchObject({ platform: 'android' });
      expect(events.find(e => e.event === 'push_opened')?.properties).toMatchObject({ job_id: 'job-99' });
      expect(events.find(e => e.event === 'account_deleted')).toMatchObject({ distinct_id: player.accountId });
    } finally {
      await h.close();
    }
  });

  it('supports standalone MemoryStore(posthog) without buildApp', async () => {
    const collector = captureCollector();
    const posthog = createPostHogClient(
      { posthogApiKey: 'phc_standalone', posthogHost: 'https://us.i.posthog.com' },
      new TestClock(),
      collector.fetchMock,
      { flushIntervalMs: 60_000, flushAt: 50 },
    );
    const store = new MemoryStore(posthog);
    await store.transaction(async tx => {
      deferPostHog(tx, { distinct_id: 'u-solo', event: 'solo_event' });
    });
    await posthog.close();
    expect(collector.events().map(e => e.event)).toEqual(['solo_event']);
  });
});
