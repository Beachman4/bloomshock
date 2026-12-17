import { useRouter } from 'expo-router';
import { lazy, Suspense, useEffect, useState } from 'react';
import { Linking, useWindowDimensions } from 'react-native';
import { api } from '../game/native-store';
import { ApiProtocolError, record, type ApiPath } from '../net/api';
import { DefenderReplay } from '../raid/DefenderReplay';
import { decodeReplay } from '../raid/service';
import { SpecimenImage, speciesArtId } from '../renderer/SpecimenImage';
import { WEB_BASE_URL } from './web-url';
import { Body, Button, Currency, Label, Notice, Screen, Title } from '../ui';

const ReplayPlayer = lazy(() => import('../replay/ReplayPlayer').then(module => ({ default: module.ReplayPlayer })));

function decodePublicReplay(value: unknown) {
  const data = record(value);
  if (!data || typeof data.code !== 'string' || typeof data.outcome !== 'string') throw new ApiProtocolError('This replay link doesn’t work.');
  return data;
}

export default function ReplayLanding({ code }: { code: string }) {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const [data, setData] = useState<Record<string, unknown>>();
  const [error, setError] = useState('');
  useEffect(() => {
    const abort = new AbortController();
    void api.request(('/v1/public/replay/' + code) as ApiPath, decodePublicReplay, { signal: abort.signal })
      .then(result => { if (!abort.signal.aborted) setData(result); })
      .catch(failure => { if (!abort.signal.aborted) setError(failure instanceof Error ? failure.message : 'Couldn’t load this replay.'); });
    return () => abort.abort();
  }, [code]);
  const raid = decodeReplay(data?.replay);
  const media = typeof data?.videoUrl === 'string' && /^(https:\/\/|\/(?!\/))/.test(data.videoUrl)
    ? data.videoUrl.startsWith('/') ? WEB_BASE_URL + data.videoUrl : data.videoUrl : undefined;
  const daily = data?.outcome === 'daily_storm';
  return <Screen>
    <Label>Shared replay</Label>
    <Title>{typeof data?.speciesName === 'string' ? data.speciesName : daily ? 'Daily Storm' : 'Conservatory replay'}</Title>
    {typeof data?.ownerName === 'string' && <Body muted>Shared by {data.ownerName}</Body>}
    {error ? <Notice tone="danger">{error}</Notice> : !data ? <Notice>Opening replay…</Notice> : null}
    {typeof data?.encoded === 'string' ? <Suspense fallback={<Notice>Loading replay…</Notice>}>
      <ReplayPlayer encoded={data.encoded} shareUrl={`${WEB_BASE_URL}/r/${encodeURIComponent(code)}`}
        width={Math.min(width - 32, 440)} height={300} reducedMotion={false} />
    </Suspense> : raid ? <DefenderReplay replay={raid} /> : typeof data?.speciesId === 'string' ? <>
      <SpecimenImage artId={speciesArtId(data.speciesId, 'mythic')} size={Math.min(260, width - 32)} />
      {Array.isArray(data.strikes) && <Body>{data.strikes.filter((strike): strike is string => typeof strike === 'string').join(' → ')}</Body>}
      {typeof data.appraisal === 'number' && <Currency kind="appraisal" amount={data.appraisal} />}
    </> : null}
    {media && <Button label="Play shared video" onPress={() => {
      void Linking.openURL(media).catch(() => setError('Couldn’t open the video.'));
    }} />}
    {daily && <Button label="Open Daily Storm" onPress={() => router.replace('/(tabs)/daily-storm')} />}
    <Button label="Open conservatory" variant="quiet" onPress={() => router.replace('/')} />
  </Screen>;
}
