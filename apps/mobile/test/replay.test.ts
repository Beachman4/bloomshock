import { describe, expect, it } from 'vitest';
import { isFlora, resolveSingleStrike, validateBoard, type Board, type Plant, type StrikeWeather } from '@bloomshock/engine';
import { readFileSync } from 'node:fs';
import { decodeStrikeLog, encodeStrikeLog, replayStrikeLog, type StrikeEventLog } from '../src/replay/log';
import { authenticatedReplayWorker, exportStormReplay, exportStrikeReplay, fetchReplayExport, type NativeReplayExporter, type ReplayWorkerAdapter } from '../src/replay/exporter';
import { replayTimeline } from '../src/replay/timeline';
import { ApiClient } from '../src/net/api';
import { ServerClock } from '../src/net/clock';

const atMs = Date.UTC(2026, 11, 16);
const initialPlant: Plant = {
  id: 'specimen', rarity: 'mythic', baseValue: 400, weightGrams: 5000,
  glassShell: false, overloadUsed: false, releasedTransfers: 0, strikes: [], checksUsed: 0, goodReactions: 0,
};

function fixture(): StrikeEventLog {
  return {
    initial: { rows: 2, columns: 2, pieces: [{ kind: 'flora', cells: [0], plant: initialPlant },
      { kind: 'flora', cells: [1], plant: { ...initialPlant, id: 'sprout', strikes: ['rain'], checksUsed: 1 } }] },
    account: 'demo:fixture',
    species: { specimen: 'ftue_starfruit', sprout: 'sp_common_01' },
    steps: (['frost', 'rain', 'lightning', 'blood_moon', 'aurora'] as const).map((weather, index) =>
      ({ kind: 'scripted', cell: 0, atMs: atMs + index * 1000, wind: 'N', weather })),
  };
}

describe('deterministic strike replay', () => {
  it('reproduces the engine board, Arc and resolution events exactly', () => {
    const log = fixture();
    const encoded = encodeStrikeLog(log);
    const decoded = decodeStrikeLog(encoded);
    expect(decoded).toEqual(log);
    expect(encodeStrikeLog(decoded)).toBe(encoded);
    let board = log.initial;
    const expected = log.steps.map(step => {
      const result = resolveSingleStrike(board, { cell: 0, weather: step.weather as StrikeWeather, source: 'weather' },
        { nowMs: step.atMs, decideShatter: () => false, fixedWeight: true }, step.wind);
      board = result.board;
      return result;
    });
    const results = replayStrikeLog(decoded);
    expect(results).toEqual(expected);
    expect(results.at(-1)?.board.pieces.filter(isFlora)[0]?.plant.goodReactions).toBe(3);
    expect(results[2]?.events.some(event => event.kind === 'reaction' && event.candidate.plan.reaction.id === 'conducted')).toBe(true);
  });

  it('keeps a full 16-specimen board below 2 KB', () => {
    const initial: Board = { rows: 4, columns: 4, pieces: Array.from({ length: 16 }, (_, index) => ({
      kind: 'flora', cells: [index], plant: { ...initialPlant, id: 'd8bb627d-fe24-4a91-9a6d-5c165e54c0' + String(index).padStart(2, '0'),
        readyAtMs: atMs, strikes: ['frost', 'blood_moon', 'aurora'], goodReactions: 2, checksUsed: 3, eclipseFrame: true,
        beaconCloakedUntilMs: atMs + 3000 },
    })) };
    validateBoard(initial);
    const species = Object.fromEntries(initial.pieces.filter(isFlora).map(piece => [piece.plant.id, 'sp_mythic_01']));
    const encoded = encodeStrikeLog({
      initial, species, account: '557a7196-2470-4f4c-a45b-e409cdf6773f',
      steps: [{ kind: 'live', atMs, weather: 'rain', wind: 'E', seed: 'weather:37' }],
    });
    expect(Buffer.byteLength(encoded)).toBeLessThan(2048);
    expect(decodeStrikeLog(encoded).initial).toEqual(initial);
  });

  it('rejects unsupported versions, invalid strikes, out-of-bounds cells and oversized payloads', () => {
    const encoded = encodeStrikeLog(fixture());
    expect(() => decodeStrikeLog(encoded.replace(/^\[1,/, '[4,'))).toThrow();
    expect(() => decodeStrikeLog(encoded.replace('"specimen",3,400,5000,0,0', '"specimen",3,400,5000,77,0'))).toThrow();
    expect(() => decodeStrikeLog(encoded.replace('[0,[1]', '[0,[19]'))).toThrow();
    expect(() => decodeStrikeLog(' '.repeat(4097))).toThrow();
    expect(() => decodeStrikeLog(encoded.slice(0, -1))).toThrow();
  });

  it('plans 240 portrait frames for a five-strike replay', () => {
    const timeline = replayTimeline(fixture());
    expect(timeline).toMatchObject({ width: 720, height: 1280, fps: 30, frames: 240, durationMs: 8000 });
    expect(timeline.plan[0]?.cueIndex).toBe(-1);
    expect(timeline.plan.at(-1)?.cueIndex).toBe(4);
  });
});

describe('replay export', () => {
  const encoded = encodeStrikeLog(fixture());
  const native: NativeReplayExporter = {
    capabilities: async () => ({ available: true }),
    exportReplay: async () => { throw new Error('Native encoder failed.'); },
  };

  it('routes tier 3 and failed native encodes through the worker adapter', async () => {
    const worker: ReplayWorkerAdapter = {
      capabilities: async () => ({ available: true }),
      render: async request => {
        expect(request).toMatchObject({ fps: 30, width: 720, height: 1280, peakBytesExclusive: 16_777_216 });
        expect(request.strikeLog).toBe(encoded);
        return { uri: 'https://bloomshock.example/replay.mp4', width: 720, height: 1280, fps: 30 };
      },
    };
    await expect(exportStrikeReplay(encoded, 3, native, worker)).resolves.toMatchObject({ status: 'ready', source: 'server' });
    await expect(exportStrikeReplay(encoded, 2, native, worker)).resolves.toMatchObject({ status: 'ready', source: 'server' });
  });

  it('reports the missing server renderer honestly', async () => {
    await expect(exportStrikeReplay(encoded, 3)).resolves.toMatchObject({ status: 'unavailable' });
    await expect(exportStrikeReplay(encoded, 2, native)).resolves.toEqual({ status: 'failed', reason: 'Native encoder failed.' });
  });

  it('checks capability with the bearer session before submitting the replay worker request', async () => {
    const calls: string[] = [];
    const api = new ApiClient(new ServerClock(() => atMs), 'http://bloomshock.test', async (url, init) => {
      const path = new URL(url).pathname;
      calls.push(path);
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer signed-session');
      if (path.endsWith('/capabilities')) return Response.json({ available: true });
      expect(init.method).toBe('POST');
      expect(JSON.parse(String(init.body))).toMatchObject({ strikeLog: encoded, width: 720, height: 1280, fps: 30 });
      return Response.json({ uri: 'https://media.bloomshock.test/replay.mp4', width: 720, height: 1280, fps: 30 });
    });
    const worker = authenticatedReplayWorker(api);
    expect(await worker.capabilities()).toMatchObject({ available: false });
    expect(calls).toEqual([]);
    api.setToken('signed-session');
    await expect(exportStrikeReplay(encoded, 3, undefined, worker)).resolves.toMatchObject({ status: 'ready', source: 'server' });
    expect(calls).toEqual(['/v1/replays/export/capabilities', '/v1/replays/export']);
  });

  it('polls queued exports, surfaces failure, retries the same log, and fetches a shared job', async () => {
    const requests: string[] = [];
    const progress: string[] = [];
    const root = '/v1/replays/export';
    const job = { jobId: 'job', replayId: 'digest', shareCode: 'owner-code' };
    const ready = { status: 'ready', downloadUrl: 'https://media.test/video.mp4', width: 720, height: 1280, fps: 30 };
    let submits = 0;
    const api = new ApiClient(new ServerClock(() => atMs), 'http://bloomshock.test', async (url, init) => {
      const { pathname, searchParams } = new URL(url);
      requests.push(pathname);
      if (pathname === root + '/capabilities') return Response.json({ available: true, remainingToday: 2 });
      if (pathname === root && init.method === 'POST') {
        submits++;
        expect(JSON.parse(String(init.body)).strikeLog).toBe(encoded);
        return Response.json({ ...job, status: 'queued' });
      }
      expect(pathname).toBe(root + '/job');
      if (searchParams.has('code')) expect(searchParams.get('code')).toBe('share+/');
      return Response.json({ ...job, ...(submits === 1 ? { status: 'failed', error: 'REPLAY_RENDER_TIMEOUT' } : ready) });
    });
    api.setToken('signed-session');
    const worker = authenticatedReplayWorker(api, async () => undefined);
    await expect(exportStrikeReplay(encoded, 3, undefined, worker, { onProgress: state => progress.push(state) }))
      .resolves.toMatchObject({ status: 'failed', reason: 'That video took too long. Try again.' });
    expect(progress).toEqual(['checking', 'submitting', 'queued']);
    await expect(exportStrikeReplay(encoded, 3, undefined, worker)).resolves.toMatchObject({
      status: 'ready', video: { uri: ready.downloadUrl },
    });
    api.setToken(undefined);
    await expect(fetchReplayExport(api, 'job', 'share+/')).resolves.toMatchObject({ jobId: 'job', status: 'ready' });
    expect(requests).toEqual([root + '/capabilities', root, root + '/job', root + '/capabilities', root, root + '/job', root + '/job']);
  });

  it('posts the authoritative storm ID and polls for the resulting MP4', async () => {
    const root = '/v1/replays/export';
    const job = { jobId: 'video-job', replayId: 'storm-replay', shareCode: 'video-code' };
    const uri = 'https://media.bloomshock.test/replay.mp4';
    const calls: string[] = [];
    const api = new ApiClient(new ServerClock(() => atMs), 'https://api.bloomshock.test', async (url, init) => {
      const { pathname } = new URL(url);
      calls.push(pathname);
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer signed-session');
      if (pathname === root + '/capabilities') return Response.json({ available: true });
      if (pathname === root) {
        expect(init.method).toBe('POST');
        expect(JSON.parse(String(init.body))).toEqual({ stormId: 'recorded-storm' });
        return Response.json({ ...job, status: 'queued' });
      }
      return Response.json({ ...job, status: 'ready', downloadUrl: uri, width: 720, height: 1280, fps: 30 });
    });
    api.setToken('signed-session');
    await expect(exportStormReplay('recorded-storm', authenticatedReplayWorker(api, async () => undefined)))
      .resolves.toMatchObject({ status: 'ready', source: 'server', video: { uri } });
    expect(calls).toEqual([root + '/capabilities', root, root + '/video-job']);
  });

  it('wires both playback modes to the MP4 action alongside the replay card', () => {
    const player = readFileSync(new URL('../src/replay/ReplayPlayer.tsx', import.meta.url), 'utf8');
    expect(player.match(/<PeakShareButton label="Share replay card"/g)).toHaveLength(2);
    expect(player).toContain('<VideoExportButton key={encoded} encoded={encoded} />');
    expect(player).toContain('<VideoExportButton key={storm.stormId} stormId={storm.stormId} />');
    expect(player).toContain('exportStrikeReplay(source.encoded');
    expect(player).toContain('exportStormReplay(source.stormId');
    expect(player).toContain('await Linking.openURL(target)');
  });
});
