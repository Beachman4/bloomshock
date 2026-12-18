import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createR2ReplayStore, signS3Request } from '../src/services/replay-r2.js';

describe('R2 replay object store', () => {
  const r2Config = {
    endpoint: 'https://abc123.r2.cloudflarestorage.com',
    bucket: 'bloomshock-replays',
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    publicBaseUrl: 'https://replays.bloomshock.app',
    prefix: 'replays',
    region: 'auto',
  };

  it('signs SigV4 PUT requests with deterministic headers', () => {
    const signed = signS3Request({
      method: 'PUT',
      endpoint: r2Config.endpoint,
      bucket: r2Config.bucket,
      key: 'replays/AbCd1234.mp4',
      region: 'auto',
      accessKeyId: r2Config.accessKeyId,
      secretAccessKey: r2Config.secretAccessKey,
      payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      contentType: 'video/mp4',
      cacheControl: 'public, max-age=2592000, immutable',
      now: new Date('2026-12-18T00:00:00.000Z'),
    });
    expect(signed.url).toBe('https://abc123.r2.cloudflarestorage.com/bloomshock-replays/replays/AbCd1234.mp4');
    expect(signed.headers['x-amz-date']).toBe('20261218T000000Z');
    expect(signed.headers['content-type']).toBe('video/mp4');
    expect(signed.headers.Authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/20261218\/auto\/s3\/aws4_request, SignedHeaders=cache-control;content-type;host;x-amz-content-sha256;x-amz-date, Signature=[a-f0-9]{64}$/,
    );
  });

  it('uploads and deletes MP4 objects via fetch and tolerates 404 on delete', async () => {
    const calls: Array<{ url: string; method: string; headers: Record<string, string>; bodyLen?: number | undefined }> = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({
        url: String(input),
        method: init?.method ?? 'GET',
        headers,
        bodyLen: init?.body instanceof Uint8Array ? init.body.byteLength : undefined,
      });
      if (init?.method === 'DELETE' && String(input).endsWith('missing.mp4')) {
        return new Response(null, { status: 404 });
      }
      return new Response(null, { status: 200 });
    };

    const store = createR2ReplayStore(r2Config, fakeFetch);
    const url = await store.put('share123.mp4', new Uint8Array([1, 2, 3, 4]));
    expect(url).toBe('https://replays.bloomshock.app/replays/share123.mp4');
    expect(store.publicUrl('share123.mp4')).toBe(url);
    await store.delete('share123.mp4');
    await store.delete('missing.mp4');

    expect(calls.map(c => `${c.method} ${c.url}`)).toEqual([
      'PUT https://abc123.r2.cloudflarestorage.com/bloomshock-replays/replays/share123.mp4',
      'DELETE https://abc123.r2.cloudflarestorage.com/bloomshock-replays/replays/share123.mp4',
      'DELETE https://abc123.r2.cloudflarestorage.com/bloomshock-replays/replays/missing.mp4',
    ]);
    expect(calls[0]!.bodyLen).toBe(4);
    expect(calls[0]!.headers['content-type']).toBe('video/mp4');
  });

  it('validates REPLAY_R2_* config in loadConfig', () => {
    expect(loadConfig({ NODE_ENV: 'test' }).replayR2).toBeUndefined();
    expect(() => loadConfig({
      NODE_ENV: 'test',
      REPLAY_R2_ENDPOINT: r2Config.endpoint,
      REPLAY_R2_BUCKET: r2Config.bucket,
    })).toThrow(/Incomplete REPLAY_R2_/);

    const parsed = loadConfig({
      NODE_ENV: 'test',
      REPLAY_R2_ENDPOINT: r2Config.endpoint + '/',
      REPLAY_R2_BUCKET: r2Config.bucket,
      REPLAY_R2_ACCESS_KEY_ID: r2Config.accessKeyId,
      REPLAY_R2_SECRET_ACCESS_KEY: r2Config.secretAccessKey,
      REPLAY_R2_PUBLIC_BASE_URL: r2Config.publicBaseUrl + '/',
      REPLAY_R2_PREFIX: '/custom/replays/',
    });
    expect(parsed.replayR2).toEqual({
      endpoint: r2Config.endpoint,
      bucket: r2Config.bucket,
      accessKeyId: r2Config.accessKeyId,
      secretAccessKey: r2Config.secretAccessKey,
      publicBaseUrl: r2Config.publicBaseUrl,
      prefix: 'custom/replays',
      region: 'auto',
    });
  });
});
