import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import config from '../vite.config';

const read = (file: string) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const nginx = read('nginx.conf');
const base = 'https://bloomshock.the9grounds.com';

it('serves a per-code raster dare card under the same-origin script policy', () => {
  expect(config.build?.rollupOptions?.input).toContainEqual(expect.stringMatching(/dare\.html$/));
  expect(nginx).toContain("script-src 'self';");
  const location = nginx.slice(nginx.indexOf('location ~ "^/h/'), nginx.indexOf('location ~ "^/d/'));
  expect(location).toContain('(?<dare_code>[A-Za-z0-9_-]{1,64})');
  expect(location).toContain('set $dare_path /h/$dare_code;');
  expect(location).toContain('set $card_code $dare_code;');
  expect(location).toContain('sub_filter __BLOOMSHOCK_PATH__ $dare_path;');
  expect(location).toContain('sub_filter __BLOOMSHOCK_CODE__ $card_code;');
  expect(location).toContain('try_files /dare.html =404;');
  expect(nginx).toContain('try_files /daily.html =404;');
  const html = read('dare.html').replaceAll('__BLOOMSHOCK_PATH__', '/h/abc-12').replaceAll('__BLOOMSHOCK_CODE__', 'abc-12');
  expect(html).toContain('rel="canonical" href="' + base + '/h/abc-12"');
  expect(html).toContain('property="og:url" content="' + base + '/h/abc-12"');
  expect(html).toContain('property="og:image" content="' + base + '/v1/public/og/dare/abc-12.png"');
  expect(html).toContain('property="og:image:type" content="image/png"');
  expect(html).toContain('property="og:image:width" content="1200"');
  expect(html).toContain('property="og:image:height" content="630"');
  expect(html).not.toMatch(/og:video|\.mp4|wasm|<script[^>]*src="https?:/i);
});

it('enforces the same invite UUID shape in nginx as in the mobile parser', () => {
  expect(nginx).toContain('location ~ "^/invite/[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}\\z" { try_files /index.html =404; }');
});

it('keeps the static replay card without any MP4 metadata', () => {
  const html = read('replay.html');
  expect(nginx).toContain('try_files /replay.html =404;');
  expect(html).toContain('property="og:image" content="' + base + '/og/replay.png"');
  expect(html).toContain('name="twitter:card" content="summary_large_image"');
  expect(html).not.toMatch(/og:video|video\.other|\.mp4|__BLOOMSHOCK_CODE__/);
  expect(read('daily.html')).toContain('Five storms in 30 seconds');
});

it('extends nginx media-src with a validated VITE_REPLAY_MEDIA_BASE_URL origin and rejects invalid ones', () => {
  const script = fileURLToPath(new URL('../scripts/configure-nginx.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'bloomshock-nginx-'));
  const out = join(dir, 'web.conf');
  try {
    execFileSync(process.execPath, [script, out], {
      env: { ...process.env, VITE_API_BASE_URL: 'https://bloomshock.the9grounds.com', VITE_REPLAY_MEDIA_BASE_URL: 'https://replays.bloomshock.app/replays/' },
    });
    const rendered = readFileSync(out, 'utf8');
    expect(rendered).toContain("media-src 'self' https://bloomshock.the9grounds.com https://replays.bloomshock.app;");
    expect(rendered).toContain("img-src 'self' https://bloomshock.the9grounds.com;");
    expect(rendered).toContain("connect-src 'self' https://bloomshock.the9grounds.com;");

    for (const invalid of ['https://user:pass@replays.bloomshock.app', 'ftp://replays.bloomshock.app', '//replays.bloomshock.app', 'https://replays.bloomshock.app;evil']) {
      expect(() => execFileSync(process.execPath, [script, out], {
        env: { ...process.env, VITE_API_BASE_URL: '', VITE_REPLAY_MEDIA_BASE_URL: invalid },
        stdio: 'pipe',
      })).toThrow();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
