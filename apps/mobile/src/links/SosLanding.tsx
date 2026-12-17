import { RAID } from '@bloomshock/engine';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { api, useGarden } from '../game/native-store';
import { ApiProtocolError, record, type ApiPath } from '../net/api';
import { DefenderReplay } from '../raid/DefenderReplay';
import { decodeReplay } from '../raid/service';
import { Body, Button, Countdown, Label, Notice, Screen, Title } from '../ui';

const copy = {
  armed: ['Standing Guard', 'Guard your friend’s next raid. They’ll get extra time to defend.'],
  live: ['Raid inbound', 'Your friend is under attack. Give them more time to defend.'],
  saved: ['Vine saved!', 'Your friend’s conservatory is safe from this raid.'],
  raided: ['A raid got through', 'You can still send your friend a Revenge Assist.'],
  expired: ['Link expired', 'Try yesterday’s Daily Storm instead.'],
} as const;

type PageState = keyof typeof copy;
type SosPage = { state: PageState; expiresAtMs?: number; commitAtMs?: number; replay?: unknown; verified?: boolean; guard?: unknown };

function decodeSos(value: unknown): SosPage {
  const data = record(value);
  if (!data || typeof data.state !== 'string' || !Object.hasOwn(copy, data.state)) throw new ApiProtocolError('This SOS link doesn’t work.');
  return data as unknown as SosPage;
}

export default function SosLanding({ token }: { token: string }) {
  const router = useRouter();
  const account = useGarden(state => state.server?.accountId);
  const now = useGarden(state => state.nowMs);
  const [page, setPage] = useState<SosPage>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [verified, setVerified] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    let active = true;
    const load = () => {
      void api.request(('/v1/public/sos/' + token) as ApiPath, decodeSos, { signal: abort.signal })
        .then(result => { if (active) setPage(result); })
        .catch(error => { if (active) setMessage(error instanceof Error ? error.message : 'Couldn’t open this SOS link.'); });
    };
    load();
    const timer = setInterval(load, 3_000);
    return () => { active = false; abort.abort(); clearInterval(timer); };
  }, [token]);
  const state = page?.state;
  const replay = decodeReplay(page?.replay);
  const act = () => {
    if (!state || busy || verified) return;
    setBusy(true);
    setMessage('');
    void api.request(state === 'armed' ? '/v1/raid/standing-guard/arm' : '/v1/raid/sos/tap', decodeSos, {
      method: 'POST', body: { token, phase: 'app' },
    }).then(result => {
      setPage(result);
      setVerified(true);
      setMessage(state === 'armed' ? 'You’re standing guard!' : state === 'raided' ? 'Revenge Assist sent.' : 'Help sent! Your friend has more time.');
    }).catch(error => setMessage(error instanceof Error ? error.message : 'Couldn’t send help. Try again.')).finally(() => setBusy(false));
  };
  return <Screen>
    <Label>Help a friend</Label>
    <Title>{state ? copy[state][0] : 'SOS'}</Title>
    {state && <Body>{copy[state][1]}</Body>}
    {message && <Notice>{message}</Notice>}
    {typeof page?.commitAtMs === 'number' && state === 'live' &&
      <Countdown nowMs={now} endsAtMs={page.commitAtMs} label="Raid starts in" />}
    {(state === 'armed' || state === 'live' || state === 'raided') && <>
      {state !== 'raided' && <Body muted>Your help adds {RAID.sos.minutes} minutes.</Body>}
      <Button label={state === 'armed' ? 'Stand Guard' : state === 'live' ? 'Send help' : 'Send Revenge Assist'}
        disabled={busy || verified || !account} onPress={act} />
      {!account && <Body muted>Connect to help your friend.</Body>}
    </>}
    {replay && <DefenderReplay replay={replay} />}
    {state === 'expired' && <Button label="Open Daily Storm" onPress={() => router.replace('/(tabs)/daily-storm')} />}
    <Button label="Open conservatory" variant="quiet" onPress={() => router.replace('/')} />
  </Screen>;
}
