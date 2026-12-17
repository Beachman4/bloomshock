import { useQuery } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { api } from '../game/native-store';
import { ApiError, type ApiPath } from '../net/api';
import { integer, member, object, text } from '../net/decode-fields';
import { storage } from '../platform/native-storage';
import { SpecimenImage } from '../renderer/SpecimenImage';
import { displayName } from '../renderer/species';
import { Body, Button, Currency, Notice, Screen, Title } from '../ui';

type Choice = 'harvest' | 'hold';
const anonymousKey = 'dare.anonymous-id.v1';

function decodePreview(value: unknown) {
  const data = object(value);
  return { plantName: text(data.plantName), artId: text(data.artId), weather: text(data.weather),
    bankSuncoins: integer(data.bankSuncoins), shatterPercent: integer(data.shatterPercent, 0, 100) };
}

function decodeOutcome(value: unknown) {
  const data = object(value);
  return { outcome: member(data.outcome, ['accepted', 'intercepted', 'shattered'] as const),
    choiceSuncoins: integer(data.choiceSuncoins) };
}

export default function HoldDare({ code }: { readonly code: string }) {
  const router = useRouter();
  const path: ApiPath = `/v1/public/dare/${code}`;
  const preview = useQuery({ queryKey: ['hold-dare', code, api.authenticatedAccountId],
    queryFn: ({ signal }) => api.request(path, decodePreview, { signal }) });
  const [choice, setChoice] = useState<Choice>();
  const [result, setResult] = useState<ReturnType<typeof decodeOutcome>>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const replying = useRef(false);
  async function choose(pick: Choice) {
    if (replying.current) return;
    replying.current = true;
    setChoice(pick);
    setBusy(true);
    setError('');
    try {
      const anonWebId = storage.getString(anonymousKey) ?? randomUUID();
      storage.set(anonymousKey, anonWebId);
      setResult(await api.request(path, decodeOutcome, { method: 'POST', body: { choice: pick, anonWebId } }));
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Couldn’t reveal the strike.');
      if (error instanceof ApiError && ['OWN_DARE', 'DARE_ALREADY_PLAYED', 'DARE_NOT_FOUND'].includes(error.code)) setChoice(undefined);
    } finally {
      replying.current = false;
      setBusy(false);
    }
  }
  const plant = preview.data;
  return <Screen onBack={() => router.canGoBack() ? router.back() : router.replace('/')}>
    <Title>Hold or cash out?</Title>
    {preview.isError ? <Notice>{preview.error.message}</Notice> : !plant ? <Notice>Opening the dare…</Notice> : <>
      <SpecimenImage artId={plant.artId} size={200} />
      <Body>{plant.plantName} · {displayName(plant.weather)}</Body>
      <Body>{plant.shatterPercent}% chance to shatter</Body>
      {result ? <>
        <Title>{result.outcome === 'shattered' ? 'It shattered!' : 'It survived!'}</Title>
        <Body>{choice === 'hold' ? 'You held.' : 'You cashed out.'}</Body>
        <Currency kind="suncoins" amount={result.choiceSuncoins} />
      </> : error ? <>
        <Notice>{error}</Notice>
        {choice && <Button label="Retry your choice" variant="secondary" onPress={() => { void choose(choice); }} />}
      </> : busy ? <Body muted>Waiting for the strike…</Body> : <>
        <Button label={`Cash out for ${plant.bankSuncoins.toLocaleString()} Suncoins`} onPress={() => { void choose('harvest'); }} />
        <Button label="Hold" variant="secondary" onPress={() => { void choose('hold'); }} />
      </>}
    </>}
    <Button label="Open conservatory" variant="quiet" onPress={() => router.replace('/')} />
  </Screen>;
}
