import { readFileSync, writeFileSync } from 'node:fs';

function parseOrigin(name, raw, allowRootRelative = false) {
  const value = raw.trim();
  if (!value) return undefined;
  if (value.startsWith('//')) throw new Error('Invalid ' + name);
  if (allowRootRelative && value.startsWith('/')) return undefined;
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Invalid ' + name);
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      !/^https?:\/\/[A-Za-z0-9.:[\]-]+$/.test(url.origin)) {
    throw new Error('Invalid ' + name);
  }
  return url.origin;
}

const config = readFileSync(new URL('../nginx.conf', import.meta.url), 'utf8');
const apiOrigin = parseOrigin('VITE_API_BASE_URL', process.env.VITE_API_BASE_URL ?? '', true);
const replayMediaOrigin = parseOrigin('VITE_REPLAY_MEDIA_BASE_URL', process.env.VITE_REPLAY_MEDIA_BASE_URL ?? '', false);
let output = apiOrigin ? config.replace(/(img-src|media-src|connect-src) 'self'/g, '$& ' + apiOrigin) : config;
if (replayMediaOrigin && replayMediaOrigin !== apiOrigin) {
  output = output.replace(/(media-src 'self'[^;]*)/, '$1 ' + replayMediaOrigin);
}
writeFileSync(process.argv[2] ?? 'web.conf', output);
