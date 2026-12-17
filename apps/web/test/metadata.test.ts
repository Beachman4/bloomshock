import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import config from '../vite.config';

const read = (file: string) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const nginx = read('nginx.conf');
const base = 'https://bloomshock.the9grounds.com';

it('serves a per-code dare card under the same-origin script policy', () => {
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
  expect(html).toContain('property="og:image" content="' + base + '/v1/public/og/dare/abc-12.svg"');
  expect(html).toContain('property="og:image:type" content="image/svg+xml"');
  expect(html).not.toMatch(/og:video|\.mp4|wasm|<script[^>]*src="https?:/i);
});

it('keeps the static replay card without any MP4 metadata', () => {
  const html = read('replay.html');
  expect(nginx).toContain('try_files /replay.html =404;');
  expect(html).toContain('property="og:image" content="' + base + '/og/replay.png"');
  expect(html).toContain('name="twitter:card" content="summary_large_image"');
  expect(html).not.toMatch(/og:video|video\.other|\.mp4|__BLOOMSHOCK_CODE__/);
  expect(read('daily.html')).toContain('Five storms in 30 seconds');
});
