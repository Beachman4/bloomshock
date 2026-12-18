import { LEGACY_WEB_BASE_URL, WEB_BASE_URL } from './web-url';

export type PublicLink =
  | { kind: 'sos'; token: string }
  | { kind: 'replay'; code: string }
  | { kind: 'hold'; code: string }
  | { kind: 'invite'; code: string }
  | { kind: 'daily'; day: number; code: string }
  | { kind: 'ranked'; entryTicket: string };

const codePattern = /^[A-Za-z0-9_-]{1,64}$/;
const ticketPattern = /^[0-9]{1,10}\.[A-Za-z0-9_-]{43}$/;
const invitePattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const dailyEntryAfterTutorialKey = 'daily.entry-after-ftue';

const webPrefixes = [
  WEB_BASE_URL + '/',
  ...(WEB_BASE_URL.toLowerCase() === LEGACY_WEB_BASE_URL ? [] : [LEGACY_WEB_BASE_URL + '/']),
];

export function parsePublicLink(raw: string): PublicLink | undefined {
  const scheme = /^bloomshock:\/\/\/?/i.exec(raw)?.[0];
  const lower = raw.toLowerCase();
  const prefix = scheme ?? webPrefixes.find(webPrefix => lower.startsWith(webPrefix.toLowerCase()));
  if (!prefix) return;
  const url = /^([^?#]+)(?:\?([^#]*))?(?:#.*)?$/.exec(raw.slice(prefix.length));
  if (!url?.[1]) return;
  const [route, value, code, extra] = url[1].split('/');
  if (route === 'daily-storm' && value === undefined && scheme) {
    const match = /^entryTicket=([^&]+)$/.exec(url[2] ?? '');
    if (match?.[1] && ticketPattern.test(match[1])) return { kind: 'ranked', entryTicket: match[1] };
  }
  if (!value || !codePattern.test(value) || extra !== undefined) return;
  if (route === 's' && code === undefined) return { kind: 'sos', token: value };
  if (route === 'r' && code === undefined) return { kind: 'replay', code: value };
  if (route === 'h' && code === undefined) return { kind: 'hold', code: value };
  if (route === 'invite' && code === undefined && publicInviter(value)) return { kind: 'invite', code: value };
  if (route === 'd' && code && codePattern.test(code) && /^[1-9][0-9]{0,9}$/.test(value)) {
    return { kind: 'daily', day: Number(value), code };
  }
}

export const validPublicCode = (value: unknown): value is string => typeof value === 'string' && codePattern.test(value);

export function publicInviter(ref: unknown): string | undefined {
  return typeof ref === 'string' && invitePattern.test(ref) ? ref.toLowerCase() : undefined;
}
