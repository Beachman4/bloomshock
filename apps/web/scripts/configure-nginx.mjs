import { readFileSync, writeFileSync } from 'node:fs';

const config = readFileSync(new URL('../nginx.conf', import.meta.url), 'utf8');
const api = process.env.VITE_API_BASE_URL ?? '';
const url = api && !api.startsWith('/') ? new URL(api) : undefined;
if (api.startsWith('//') || (url && (!['http:', 'https:'].includes(url.protocol) ||
    url.username || url.password || !/^https?:\/\/[A-Za-z0-9.:[\]-]+$/.test(url.origin)))) {
  throw new Error('Invalid VITE_API_BASE_URL');
}
const output = url ? config.replace(/(img-src|media-src|connect-src) 'self'/g, '$& ' + url.origin) : config;
writeFileSync(process.argv[2] ?? 'web.conf', output);
