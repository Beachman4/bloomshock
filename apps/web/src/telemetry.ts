import { useEffect, useRef } from 'react';
import { validateAnonymousWebEvent, type AnonymousWebEvent } from '@bloomshock/telemetry';
import { apiUrl } from './api';

const cookie = 'anon_web_id';
export function anonymousId() {
  const read = () => document.cookie.match(/(?:^|;\s*)anon_web_id=([A-Za-z0-9_-]{1,64})(?=;|$)/)?.[1];
  try {
    const current = read();
    if (current) return current;
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
    document.cookie = cookie + '=' + id + '; Path=/; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : '');
    return read();
  } catch {
    // Embedded browsers can block cookie access. Dare votes also support server-side deduplication.
    return undefined;
  }
}

type EventDetail = AnonymousWebEvent extends infer Event
  ? Event extends AnonymousWebEvent ? Pick<Event, 'event' | 'properties'> : never : never;
type Artifact = 'sos' | 'replay' | 'daily_storm' | 'invite' | 'hold_dare';

export function emit(artifact: Artifact, code: string, detail: EventDetail) {
  const id = anonymousId();
  const result = validateAnonymousWebEvent({
    ...detail, anon_web_id: id, ts_ms: Date.now(), share_code: code, artifact_type: artifact, channel: 'web',
  });
  if (!result.ok) return;
  const url = apiUrl('/v1/telemetry/web');
  const body = JSON.stringify(result.value);
  try {
    if (navigator.sendBeacon?.(url, new Blob([body], { type: 'application/json' }))) return;
  } catch {
    // Some browsers restrict beacons. The keepalive request covers navigation.
  }
  void fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body, credentials: 'include', keepalive: true,
  }).catch(() => {});
}

export function useOpenEvent(artifact: 'sos' | 'replay', code: string) {
  const sent = useRef<string>(undefined);
  useEffect(() => {
    if (sent.current === code) return;
    sent.current = code;
    emit(artifact, code, { event: artifact === 'sos' ? 'sos_link_opened' : 'share_link_clicked' });
  }, [artifact, code]);
}
