import { execFileSync, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { GardenStormPayload, StrikeWeather } from '@bloomshock/engine';
import type { ReplayStep, StrikeEventLog } from '../src/services/replay-log.js';
import { loadConfig } from '../src/config.js';
import { cleanReplayStorage, processReplayExports, requestReplayExport } from '../src/services/replay-exports.js';
import { createReplayRenderer } from '../src/services/replay-renderer.js';
import { appraisalTransitionFrames, interpolateAppraisal, replayTimeline } from '../src/services/replay-timeline.js';
import { createHarness } from './support.js';

const atMs = 1_800_000_000_000;
const initial: StrikeEventLog = {
  initial: { rows: 2, columns: 2, pieces: [{ kind: 'flora', cells: [0], plant: {
    id: 'orchid', rarity: 'mythic', baseValue: 400, weightGrams: 5000, strikes: [],
    checksUsed: 0, goodReactions: 0, glassShell: false, overloadUsed: false, releasedTransfers: 0,
  } }] },
  account: 'fixture',
  species: { orchid: 'stormvein_nightglass_orchid_of_the_aurora' },
  steps: (['frost', 'rain', 'lightning', 'blood_moon', 'aurora'] as const).map((weather, index) =>
    ({ kind: 'scripted', atMs: atMs + index, cell: 0, weather, wind: 'N' })),
};
// Load the reference codec in Vitest without adding mobile to the server's NodeNext TypeScript project.
const mobileLogPath = new URL('../../mobile/src/replay/log.ts', import.meta.url).href;
const mobileTimelinePath = new URL('../../mobile/src/replay/timeline.ts', import.meta.url).href;
const { encodeStrikeLog } = await import(/* @vite-ignore */ mobileLogPath) as { encodeStrikeLog(log: StrikeEventLog): string };
const { replayTimeline: mobileTimeline } = await import(/* @vite-ignore */ mobileTimelinePath) as {
  replayTimeline(log: StrikeEventLog): Pick<ReturnType<typeof replayTimeline>, 'durationMs' | 'frames' | 'cues'>;
};
const strikeLog = encodeStrikeLog(initial);
const ffmpegError = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).error as NodeJS.ErrnoException | undefined;
const ffmpegAvailable = ffmpegError?.code !== 'ENOENT';

it.skipIf(!ffmpegAvailable)('exports visibly different plant silhouettes in the same replay scene', async () => {
  const storage = await mkdtemp(join(tmpdir(), 'replay-species-'));
  const config = loadConfig({ NODE_ENV: 'test', REPLAY_STORAGE_DIR: storage });
  const render = createReplayRenderer(config);
  const signal = new AbortController().signal;
  try {
    const frames: Buffer[] = [];
    for (const species of ['night_sail', 'rainspoon']) {
      await render(encodeStrikeLog({ ...initial, species: { orchid: species }, steps: initial.steps.slice(0, 1) }), species, signal);
      frames.push(execFileSync('ffmpeg', ['-v', 'error', '-ss', '0.30', '-i', join(storage, species + '.mp4'),
        '-frames:v', '1', '-vf', 'crop=400:420:160:260', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1_000_000 }));
    }
    const [sail, spoon] = frames;
    let differentPixels = 0;
    for (let i = 0; i < sail!.length; i += 3) {
      const difference = Math.abs(sail![i]! - spoon![i]!) + Math.abs(sail![i + 1]! - spoon![i + 1]!) +
        Math.abs(sail![i + 2]! - spoon![i + 2]!);
      if (difference > 44) differentPixels++;
    }
    expect(differentPixels).toBeGreaterThan(9_000);
  } finally { await rm(storage, { recursive: true }); }
}, 60_000);

it('matches mobile cues and engine results for all V1 step kinds', () => {
  const scripted = initial.steps[0]!;
  const mixed: ReplayStep[] = [
    scripted,
    { kind: 'live', atMs: atMs + 1, weather: 'rain', wind: 'W', seed: 'live:1' },
    { kind: 'offline', atMs: atMs + 2, weather: 'frost', wind: 'N', seed: 'offline:1', epoch: 1, armed: [0] },
    { kind: 'bottle', atMs: atMs + 3, weather: 'blood_moon', wind: 'E', seed: 'bottle:1' },
    { kind: 'queued', atMs: atMs + 4, weather: 'aurora', wind: 'S', seed: 'queued:1', reserved: [0],
      target: { cell: 0, weather: 'aurora', source: 'weather' }, inversion: 'eclipse' },
  ];
  for (const steps of [initial.steps, [scripted], mixed]) {
    const log = { ...initial, steps };
    const expected = mobileTimeline(log);
    expect(replayTimeline(encodeStrikeLog(log))).toMatchObject({
      durationMs: expected.durationMs, frames: expected.frames, cues: expected.cues,
    });
  }
  expect(replayTimeline(strikeLog).eventLog.reactions).toEqual(['conducted', 'overload', 'eclipse']);
});

function shatterLog() {
  const steps = initial.steps.slice(0, 4);
  const weather: StrikeWeather = 'aurora';
  for (let seed = 0; seed < 100; seed++) {
    const encoded = encodeStrikeLog({ ...initial, steps: [...steps, {
      kind: 'queued', atMs: atMs + 10, weather, wind: 'N', seed: 'seed:' + seed, reserved: [],
      target: { cell: 0, weather, source: 'weather' },
    }] });
    if (replayTimeline(encoded).kind === 'shatter') return encoded;
  }
  throw new Error('Fixture did not find a shatter');
}

it('features a specimen shattered by the final cue and counts down to zero', () => {
  const timeline = replayTimeline(shatterLog());
  expect(timeline.eventLog).toMatchObject({ appraisal: 0, speciesId: initial.species.orchid });
  expect(timeline.states.at(-1)?.shattered).toBe(true);
  const previous = timeline.states.at(-2)!.appraisal;
  expect(previous).toBeGreaterThan(0);
  expect(interpolateAppraisal(previous, 0, 6)).toBeGreaterThan(0);
  expect(interpolateAppraisal(previous, 0, appraisalTransitionFrames)).toBe(0);
});

it('eases between successive engine appraisals with monotonic integer values and exact endpoints', () => {
  for (const [index, timeline] of [replayTimeline(strikeLog), replayTimeline(shatterLog())].entries()) {
    for (let i = 1; i < timeline.states.length; i++) {
      const start = timeline.states[i - 1]!.appraisal;
      const end = timeline.states[i]!.appraisal;
      const frames = Array.from({ length: appraisalTransitionFrames + 1 }, (_, frame) => interpolateAppraisal(start, end, frame));
      expect(frames[0]).toBe(start);
      expect(frames.at(-1)).toBe(end);
      expect(frames.every((value, j) => Number.isInteger(value) &&
        (j === 0 || (end >= start ? value >= frames[j - 1]! : value <= frames[j - 1]!)))).toBe(true);
      if (i === timeline.states.length - 1) {
        expect(Math.abs(frames[7]! - end)).toBeLessThan(Math.abs(start - end) / 2);
        expect(Math.sign(end - start)).toBe(index === 0 ? 1 : -1);
      }
    }
  }
});

it.each(['memory', 'pglite'] as const)('retries share collisions without overwriting another share (%s)', async store => {
  const storage = await mkdtemp(join(tmpdir(), 'replay-collision-'));
  const config = loadConfig({ NODE_ENV: 'test', REPLAY_STORAGE_DIR: storage });
  const jobId = 'collision-fixture';
  let nextId: string | undefined;
  let sequence = 0;
  const rendered: string[] = [];
  const h = await createHarness({ store, overrides: {
    config, ids: { next() { const value = nextId ?? 'collision-id-' + ++sequence; nextId = undefined; return value; } },
    replayFfmpegProbe: () => true,
    async replayRenderer(_log, code) {
      rendered.push(code);
      await writeFile(join(config.replayStorageDir, code + '.mp4'), 'fixture');
      return config.publicBaseUrl + '/v1/replays/media/' + code + '.mp4';
    },
  } });
  const candidate = (counter: number) => createHmac('sha256', config.serverSecret)
    .update('mp4-export\0' + jobId + (counter ? '\0' + counter : '')).digest('base64url').slice(0, 12);
  try {
    const other = await h.guest();
    const who = await h.guest();
    const unrelated = { account_id: other.accountId, kind: 'trap' as const, event_log: { appraisal: 314 }, created_at: atMs };
    await h.store.transaction(async tx => {
      await tx.insert('replay_exports', {
        id: 'different-job', account_id: other.accountId, replay_id: 'different-log', share_code: candidate(0),
        strike_log: strikeLog, created_at: atMs, available_at: atMs, status: 'failed', error: 'REPLAY_RENDER_FAILED',
      });
      await tx.insert('share_replays', { ...unrelated, code: candidate(1) });
    });
    nextId = jobId;
    const queued = await requestReplayExport(h.deps, who.accountId, strikeLog);
    expect(queued).toMatchObject({ jobId, shareCode: candidate(2), status: 'queued' });

    await h.store.transaction(tx => tx.insert('share_replays', { ...unrelated, code: candidate(2) }));
    await processReplayExports(h.deps);
    expect(await h.store.read(tx => tx.get('replay_exports', jobId))).toMatchObject({
      share_code: candidate(3), status: 'queued', attempts: 0,
    });
    expect(await h.store.read(tx => tx.get('share_replays', candidate(2)))).toMatchObject(unrelated);
    await processReplayExports(h.deps);
    expect(await h.store.read(tx => tx.get('share_replays', candidate(3)))).toMatchObject({ account_id: who.accountId });
    expect(rendered).toEqual([candidate(2), candidate(3)]);
  } finally {
    await h.close();
    await rm(storage, { recursive: true, force: true });
  }
}, 20_000);

it('reserves replay storage across workers, expires delivery and removes stale orphan files', async () => {
  const storage = await mkdtemp(join(tmpdir(), 'replay-retention-'));
  const config = loadConfig({ NODE_ENV: 'test', REPLAY_STORAGE_DIR: storage, REPLAY_STORAGE_MAX_BYTES: '16',
    REPLAY_RETENTION_MS: '1000' });
  let renders = 0;
  let queuedRender!: () => void;
  const started = new Promise<void>(resolve => { queuedRender = resolve; });
  let finishRender!: () => void;
  const pending = new Promise<void>(resolve => { finishRender = resolve; });
  const h = await createHarness({ store: 'pglite', overrides: { config, replayFfmpegProbe: () => true,
    async replayRenderer(_log, code) {
      if (++renders === 1) {
        queuedRender();
        await pending;
      }
      await writeFile(join(storage, code + '.mp4'), Buffer.alloc(8));
      return config.publicBaseUrl + '/v1/replays/media/' + code + '.mp4';
    },
  } });
  try {
    const first = await h.guest();
    const second = await h.guest();
    const a = await requestReplayExport(h.deps, first.accountId, strikeLog);
    const b = await requestReplayExport(h.deps, second.accountId, strikeLog);
    const rendering = processReplayExports(h.deps);
    await started;
    await processReplayExports(h.deps);
    expect(renders).toBe(1);
    finishRender();
    await rendering;
    await processReplayExports(h.deps);
    expect(await h.store.read(tx => tx.get('replay_exports', b.jobId))).toMatchObject({ status: 'failed', error: 'REPLAY_STORAGE_QUOTA' });
    const media = '/v1/replays/media/' + a.shareCode + '.mp4';
    const response = await h.app.inject({ method: 'GET', url: media, headers: { range: 'bytes=0-1' } });
    expect(response.statusCode, response.body).toBe(206);
    expect(response.headers['cache-control']).toBe('private, max-age=1, must-revalidate');
    const orphan = join(storage, 'stale.mp4');
    const temporary = join(storage, '.11111111-1111-1111-1111-111111111111.mp4');
    const staging = join(storage, '.render-ABC123');
    await Promise.all([writeFile(orphan, 'orphan'), writeFile(temporary, 'temporary'), mkdir(staging), writeFile(join(storage, 'fresh.mp4'), '')]);
    const past = new Date(Date.now() - 3_600_000);
    await Promise.all([utimes(orphan, past, past), utimes(temporary, past, past), utimes(staging, past, past)]);
    h.clock.advance(1_000);
    expect((await h.app.inject(media)).statusCode).toBe(404);
    expect((await h.app.inject('/v1/replays/' + a.shareCode)).statusCode).toBe(404);
    await cleanReplayStorage(h.deps);
    expect(await readdir(storage)).toEqual(['fresh.mp4']);
    expect(await h.store.read(tx => tx.get('replay_exports', a.jobId))).toBeUndefined();
    const replacement = await requestReplayExport(h.deps, first.accountId, strikeLog);
    expect(replacement.shareCode).not.toBe(a.shareCode);
    await processReplayExports(h.deps);
    expect((await h.app.inject('/v1/replays/media/' + replacement.shareCode + '.mp4')).statusCode).toBe(200);
  } finally {
    finishRender();
    await h.close();
    await rm(storage, { recursive: true, force: true });
  }
}, 30_000);

it('discards a rendered file that exceeds the storage limit', async () => {
  const storage = await mkdtemp(join(tmpdir(), 'replay-over-quota-'));
  const config = loadConfig({ NODE_ENV: 'test', REPLAY_STORAGE_DIR: storage, REPLAY_STORAGE_MAX_BYTES: '8' });
  const h = await createHarness({ overrides: { config, replayFfmpegProbe: () => true,
    async replayRenderer(_log, code) {
      await writeFile(join(storage, code + '.mp4'), Buffer.alloc(9));
      return config.publicBaseUrl + '/v1/replays/media/' + code + '.mp4';
    },
  } });
  try {
    const who = await h.guest();
    const job = await requestReplayExport(h.deps, who.accountId, strikeLog);
    await processReplayExports(h.deps);
    expect(await h.store.read(tx => tx.get('replay_exports', job.jobId))).toMatchObject({ status: 'failed', error: 'REPLAY_STORAGE_QUOTA' });
    expect(await readdir(storage)).toEqual([]);
  } finally {
    await h.close();
    await rm(storage, { recursive: true, force: true });
  }
});
it('keeps capabilities unavailable when storage is missing even with FFmpeg', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'replay-capability-'));
  const config = loadConfig({ NODE_ENV: 'test', REPLAY_STORAGE_DIR: join(parent, 'missing') });
  const h = await createHarness({ overrides: { config, replayRenderer: createReplayRenderer(config), replayFfmpegProbe: () => true } });
  try {
    const who = await h.guest();
    const caps = await h.authed(who, { method: 'GET', url: '/v1/replays/export/capabilities' });
    expect(caps.json()).toMatchObject({ available: false, reason: 'Replay videos aren’t available right now.' });
  } finally {
    await h.close();
    await rm(parent, { recursive: true });
  }
});

it.skipIf(!ffmpegAvailable)('exports the account-owned storm outcome as an MP4 without a strike log', async () => {
  const storage = await mkdtemp(join(tmpdir(), 'replay-online-'));
  const config = loadConfig({ NODE_ENV: 'test', REPLAY_STORAGE_DIR: storage });
  const h = await createHarness({ store: 'pglite', overrides: { config, replayRenderer: createReplayRenderer(config) } });
  try {
    const who = await h.guest();
    const other = await h.guest();
    const specimen = { plantId: 'orchid', cells: [0], artId: 'stormvein_orchid', strikes: ['aurora', 'rain', 'frost'] } as const;
    const storm: GardenStormPayload = {
      version: 2, stormId: 'a'.repeat(64), resolvedAtMs: h.clock.now(), weather: 'lightning', wind: 'N', source: 'jar',
      rows: 2, columns: 2, preShatterSnapshots: [specimen], preStormSnapshots: [specimen], settlements: [],
      beats: [{ phase: 7, kind: 'resolution', cell: 0, weather: 'lightning', depth: 4, reaction: 'conducted',
        reactionClass: 'bad', shatterProbability: 0.6, outcome: 'shattered' }],
    };
    await h.store.transaction(tx => tx.insert('garden_replays', { account_id: who.accountId, replay: storm }));
    const root = '/v1/replays/export';
    const payload = { stormId: storm.stormId };
    const post = (guest = who, body: object = payload) => h.authed(guest, { method: 'POST', url: root, payload: body });
    expect((await h.app.inject({ method: 'POST', url: root, payload })).statusCode).toBe(401);
    expect((await post(other)).statusCode).toBe(404);
    expect((await post(who, { ...payload, strikeLog })).statusCode).toBe(400);
    expect((await post(who, { strikeLog: JSON.stringify({ gardenStorm: storm }) })).statusCode).toBe(400);
    const request = await post();
    expect(request.statusCode, request.body).toBe(200);
    const { jobId, shareCode } = request.json();
    await h.store.transaction(tx => tx.update('garden_replays', who.accountId, { replay: { ...storm, stormId: 'b'.repeat(64) } }));
    expect((await post()).json()).toMatchObject({ jobId, shareCode, status: 'queued' });
    await processReplayExports(h.deps);
    const status = await h.authed(who, { method: 'GET', url: root + '/' + jobId });
    expect(status.json()).toMatchObject({ status: 'ready', downloadUrl: config.publicBaseUrl + '/v1/replays/media/' + shareCode + '.mp4' });
    const view = (await h.app.inject('/v1/replays/' + shareCode)).json();
    expect(view).toMatchObject({ outcome: 'shatter', speciesId: 'stormvein_orchid', strikes: ['lightning'], reactions: ['conducted'] });
    expect(view).not.toHaveProperty('weightGrams');
    const mp4 = await h.app.inject({ url: '/v1/replays/media/' + shareCode + '.mp4', headers: { range: 'bytes=4-7' } });
    expect(mp4.statusCode).toBe(206);
    expect(mp4.rawPayload.toString('ascii')).toBe('ftyp');
  } finally {
    await h.close();
    await rm(storage, { recursive: true, force: true });
  }
}, 30_000);

it.skipIf(!ffmpegAvailable)(ffmpegAvailable ? 'renders and serves a real FFmpeg export' : 'renders and serves a real export (FFmpeg is not on PATH)', async () => {
  const storage = await mkdtemp(join(tmpdir(), 'replay-integration-'));
  const config = loadConfig({ NODE_ENV: 'test', REPLAY_STORAGE_DIR: storage });
  const h = await createHarness({ store: 'pglite', overrides: { config, replayRenderer: createReplayRenderer(config) } });
  try {
    const who = await h.guest();
    const root = '/v1/replays/export';
    const caps = await h.authed(who, { method: 'GET', url: root + '/capabilities' });
    expect(caps.json()).toMatchObject({ available: true });
    for (const invalid of ['', ' '.repeat(4097), strikeLog.replace('orchid",3', 'evil%{expr:1}",3'), strikeLog.replace('[0,[0]', '[0,[9]')]) {
      const rejected = await h.authed(who, { method: 'POST', url: root, payload: { strikeLog: invalid } });
      expect(rejected.statusCode).toBe(400);
      expect(rejected.json()).toMatchObject({ error: { code: 'INVALID_REPLAY_LOG' } });
    }
    const queued = await h.authed(who, { method: 'POST', url: root, payload: { strikeLog, frames: 240 } });
    expect(queued.statusCode, queued.body).toBe(200);
    const { jobId, shareCode } = queued.json();
    expect(shareCode).toMatch(/^[A-Za-z0-9_-]{12}$/);
    const file = shareCode + '.mp4';
    const media = '/v1/replays/media/' + file;
    expect(queued.json()).toMatchObject({ status: 'queued' });
    expect((await h.app.inject(media)).statusCode).toBe(404);

    const start = performance.now();
    await processReplayExports(h.deps);
    const elapsed = performance.now() - start;
    const ready = await h.authed(who, { method: 'GET', url: root + '/' + jobId });
    expect(ready.json()).toMatchObject({ status: 'ready', downloadUrl: config.publicBaseUrl + media });
    const publicUrl = '/v1/replays/' + shareCode;
    expect((await h.app.inject(publicUrl)).json()).toMatchObject({
      code: shareCode, videoUrl: media, appraisal: replayTimeline(strikeLog).eventLog.appraisal,
    });
    const path = join(storage, file);
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries',
      'stream=codec_name,width,height,pix_fmt,r_frame_rate:format=duration', '-of', 'json', path], { encoding: 'utf8' }));
    expect(probe.streams).toMatchObject([
      { codec_name: 'h264', width: 720, height: 1280, pix_fmt: 'yuv420p', r_frame_rate: '30/1' },
      { codec_name: 'aac' },
    ]);
    expect(Number(probe.format.duration)).toBe(8);
    const volume = spawnSync('ffmpeg', ['-hide_banner', '-i', path, '-vn', '-af', 'volumedetect', '-f', 'null', '-'],
      { encoding: 'utf8', windowsHide: true });
    const peak = Number(/max_volume: (-?[\d.]+) dB/.exec(volume.stderr)?.[1]);
    expect(peak).toBeGreaterThanOrEqual(-6);
    expect(peak).toBeLessThanOrEqual(-4);
    const shatterQueued = await h.authed(who, { method: 'POST', url: root, payload: { strikeLog: shatterLog() } });
    expect(shatterQueued.statusCode, shatterQueued.body).toBe(200);
    const shatterCode: string = shatterQueued.json().shareCode;
    const shatterStart = performance.now();
    await processReplayExports(h.deps);
    const shatterElapsed = performance.now() - shatterStart;
    expect((await h.app.inject('/v1/replays/' + shatterCode)).json()).toMatchObject({ outcome: 'shatter', appraisal: 0 });
    if (process.env.REPLAY_TEST_SHATTER) {
      await copyFile(join(storage, shatterCode + '.mp4'), process.env.REPLAY_TEST_SHATTER);
      console.info(JSON.stringify({ shatterElapsedMs: shatterElapsed, shareCode: shatterCode }));
    }
    if (process.env.REPLAY_TEST_SAMPLE) {
      await copyFile(path, process.env.REPLAY_TEST_SAMPLE);
      console.info(JSON.stringify({ elapsedMs: elapsed, peakDb: peak, shareCode, ...probe }));
    }

    const head = await h.app.inject({ method: 'HEAD', url: media });
    expect(head.statusCode).toBe(200);
    expect(head.rawPayload).toHaveLength(0);
    expect(head.headers).toMatchObject({
      'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=300, must-revalidate',
    });
    const length = Number(head.headers['content-length']);
    expect(length).toBeGreaterThan(1000);
    for (const [range, start, end] of [['bytes=0-1', 0, 1], ['bytes=-4', length - 4, length - 1],
      ['bytes=' + (length - 2) + '-', length - 2, length - 1]] as const) {
      const response = await h.app.inject({ url: media, headers: { range } });
      expect(response.statusCode).toBe(206);
      expect(response.headers['content-range']).toBe('bytes ' + start + '-' + end + '/' + length);
      expect(response.rawPayload).toHaveLength(end - start + 1);
    }
    const og = await h.app.inject({ url: '/media/replays/' + file, headers: { range: 'bytes=4-11' } });
    expect(og.statusCode).toBe(206);
    expect(og.rawPayload.toString('ascii', 0, 4)).toBe('ftyp');
    for (const range of ['bytes=0-1,3-4', 'bytes=9-3', 'bytes=' + length + '-', 'bytes=-0']) {
      const response = await h.app.inject({ url: media, headers: { range } });
      expect(response.statusCode).toBe(416);
      expect(response.headers['content-range']).toBe('bytes */' + length);
      expect(response.headers['cache-control']).toBeUndefined();
    }
    for (const filename of ['%2E%2E%2F' + file, '%5C' + file, 'a%00b.mp4', '%2F' + file,
      'C:%5C' + file, file + '.txt', 'a'.repeat(65) + '.mp4', 'a%ED%A0%80b.mp4', 'a%b.mp4', file + '%0a']) {
      const response = await h.app.inject('/v1/replays/media/' + filename);
      expect(response.statusCode, filename).toBe(404);
      expect(response.headers['cache-control']).toBeUndefined();
    }
    for (const update of [{ privacy_enabled: true }, { privacy_enabled: false, ejected_at: atMs }]) {
      await h.store.transaction(tx => tx.update('accounts', who.accountId, update));
      for (const url of [media, '/media/replays/' + file, publicUrl]) {
        const response = await h.app.inject(url);
        expect(response.statusCode).toBe(404);
        expect(String(response.headers['cache-control'])).not.toContain('immutable');
      }
    }
  } finally {
    await h.close();
    await rm(storage, { recursive: true, force: true });
  }
}, 30_000);

it('cleans partial files after failure and rejects a filtergraph-like share code', async () => {
  const storage = await mkdtemp(join(tmpdir(), 'replay-failure-'));
  try {
    const renderer = createReplayRenderer(loadConfig({ REPLAY_STORAGE_DIR: storage, REPLAY_FONT_PATH: join(storage, 'absent.ttf') }));
    await expect(renderer(strikeLog, "x':textfile=secret", new AbortController().signal)).rejects.toThrow('Invalid replay share code');
    await expect(renderer(strikeLog, 'failed-job', new AbortController().signal)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readdir(storage)).toEqual([]);
  } finally { await rm(storage, { recursive: true }); }
});

it.skipIf(!ffmpegAvailable)(ffmpegAvailable ? 'kills an in-progress FFmpeg render and removes temporary files' :
  'kills an in-progress render (FFmpeg is not on PATH)', async () => {
  const storage = await mkdtemp(join(tmpdir(), 'replay-abort-'));
  const controller = new AbortController();
  try {
    const renderer = createReplayRenderer(loadConfig({ REPLAY_STORAGE_DIR: storage }));
    const abort = setTimeout(() => controller.abort(), 250);
    try {
      await expect(renderer(strikeLog, 'aborted-job', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
      expect(await readdir(storage)).toEqual([]);
    } finally { clearTimeout(abort); }
  } finally { await rm(storage, { recursive: true }); }
});
