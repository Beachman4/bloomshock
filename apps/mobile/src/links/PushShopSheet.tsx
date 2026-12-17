import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { useGarden } from '../game/native-store';
import { selectSuncoins } from '../game/store';
import { Body, Button, Countdown, Currency, Notice, Screen, Sheet } from '../ui';
import { forgetPushShop, pushShopQuote, verifiedPushShop } from './push-destinations';

export default function PushShopSheet() {
  const router = useRouter();
  const { token } = useLocalSearchParams<{ token?: string }>();
  const state = useGarden(value => value);
  const [error, setError] = useState('');
  const destination = verifiedPushShop(token);
  const quote = destination && state.mode === 'server' && state.connection === 'online' && state.server
    ? pushShopQuote(destination, state.server.shop, state.server.bellJar, state.nowMs) : undefined;
  const ended = destination?.kind === 'bell_jar' || quote?.kind === 'reservation';
  useEffect(() => {
    if (!destination) { router.replace('/'); return; }
    void state.sync();
    return () => { if (typeof token === 'string') forgetPushShop(token); };
  }, [token, destination, router, state.sync]);
  if (!destination) return null;
  const slot = quote?.kind === 'reservation' ? quote.reservation : quote?.slot;
  return <Screen scroll={false}>
    <Sheet visible title={ended ? 'Bell Jar reservation' : 'Seed drop'} onClose={() => router.replace('/')}>
      {error && <Notice tone="danger">{error}</Notice>}
      {!quote && <Notice>{state.connection === 'online' ? 'This offer is no longer available.' : 'Connect to check this offer.'}</Notice>}
      {quote && slot && <>
        <Body>{slot.rarity} seed</Body>
        <Currency kind="suncoins" amount={slot.price} />
        <Countdown nowMs={state.nowMs} endsAtMs={quote.kind === 'reservation' ? quote.reservation.expiresAtMs : quote.stock.expiresAtMs} />
        <Button label={quote.kind === 'reservation' ? 'Buy reserved seed' : 'Buy seed'}
          disabled={state.pending || slot.price > selectSuncoins(state)} onPress={() => {
          void state.dispatch(quote.kind === 'reservation' ? { type: 'buyBellJar', reservationId: quote.reservation.reservationId }
            : { type: 'buySeed', epochId: quote.stock.shopEpochId, slot: slot.slot }).then(() => {
            router.replace('/(tabs)/shop');
          }).catch(failure => setError(failure instanceof Error ? failure.message : 'Seed unavailable.'));
        }} />
      </>}
      <Button label={ended ? 'Open Bell Jar' : 'Open Seed Exchange'} onPress={() => router.replace({
        pathname: '/(tabs)/shop', params: ended ? { bellJar: '1' } : {},
      })} />
    </Sheet>
  </Screen>;
}
