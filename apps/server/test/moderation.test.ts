import { expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { isBlocked, moderationJobs, publicHandle } from '../src/services/moderation.js';
import { createHarness } from './support.js';

it('dedupes reports, alerts before and at the SLA, and ejects a repeat offender through operator action', async () => {
  const secret = 'test-moderation-operator-secret';
  const h = await createHarness({ overrides: { config: loadConfig({ NODE_ENV: 'test', MODERATION_OPERATOR_SECRET: secret }) } });
  try {
    const author = await h.guest();
    const reporter = await h.guest();
    const handle = 'StormAuthor';
    expect((await h.authed(author, { method: 'POST', url: '/v1/profile/handle', payload: { handle } })).statusCode).toBe(200);
    const start = h.clock.now();
    const body = { targetType: 'handle', targetId: handle, reason: 'Offensive display name' };
    const report = () => h.app.inject({ method: 'POST', url: '/v1/moderation/report', payload: body });
    const filed = await report();
    expect(filed.statusCode, filed.body).toBe(200);
    const first = filed.json<{ reportId: string }>().reportId;
    expect(filed.json()).toEqual({ reportId: first, status: 'open', dueAtMs: start + 86_400_000 });
    expect((await report()).json()).toEqual(filed.json());
    for (let i = 0; i < 3; ++i) expect((await report()).statusCode).toBe(200);
    expect((await report()).statusCode).toBe(429);
    const sweep = () => moderationJobs[0]!.run(h.deps);
    const jobs = () => h.store.read(tx => tx.find('job_outbox'));
    h.clock.set(start + 86_400_000 - 3_600_001);
    await sweep();
    expect(await jobs()).toHaveLength(0);
    h.clock.advance(1);
    await sweep();
    await sweep();
    expect((await jobs()).map(job => job.topic)).toEqual(['moderation.sla.warning']);
    h.clock.set(start + 86_400_000);
    await sweep();
    await sweep();
    expect((await jobs()).map(job => job.topic)).toEqual(['moderation.sla.warning', 'moderation.sla.breached']);

    const block = (path: string) => h.authed(reporter, { method: 'POST', url: '/v1/moderation/' + path, payload: { targetHandle: handle } });
    expect((await block('block')).statusCode).toBe(200);
    expect(await h.store.read(tx => isBlocked(tx, author.accountId, reporter.accountId))).toBe(true);
    expect(await h.store.read(tx => publicHandle(tx, author.accountId, reporter.accountId))).toBeNull();
    expect((await block('unblock')).statusCode).toBe(200);
    expect(await h.store.read(tx => publicHandle(tx, author.accountId, reporter.accountId))).toBe(handle);

    const action = (reportId: string, auth: string) => h.app.inject({
      method: 'POST', url: '/v1/moderation/action', headers: { 'x-moderation-authorization': auth },
      payload: { reportId, decision: 'uphold', resolution: 'Policy violation confirmed' },
    });
    expect((await action(first, 'invalid')).statusCode).toBe(401);
    expect((await action(first, secret)).json()).toMatchObject({ status: 'resolved', ejected: false });
    await h.store.transaction(tx => tx.insert('share_replays', {
      code: 'offending-replay', account_id: author.accountId, kind: 'harvest', event_log: {}, created_at: h.clock.now(),
    }));
    const second = await h.authed(reporter, { method: 'POST', url: '/v1/moderation/report',
      payload: { targetType: 'replay', targetId: 'offending-replay', reason: 'Repeated policy violation' } });
    expect(second.statusCode, second.body).toBe(200);
    expect((await action(second.json<{ reportId: string }>().reportId, secret)).json()).toMatchObject({ ejected: true });
    expect(await h.store.read(tx => publicHandle(tx, author.accountId))).toBeNull();
    expect((await h.authed(author, { method: 'GET', url: '/v1/me' })).statusCode).toBe(403);
    expect((await h.app.inject('/v1/moderation/contact')).json()).toEqual({ email: 'moderation@bloomshock.the9grounds.com' });
  } finally { await h.close(); }
}, 30_000);
