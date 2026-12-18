import { BELL_JAR, bellJarPrice } from '@bloomshock/engine';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { useScreenAudio } from '../audio/useAudio';
import { haptic } from '../platform/haptics';
import { RewardedButton } from '../conservatory/Details';
import { StyleSheet, View } from 'react-native';
import type { ShopEpoch, ShopSlot } from '../game/model';
import { gardenStore, useGarden } from '../game/native-store';
import { decodeSeeds } from '../game/server-sync';
import { slotKey } from '../game/shop';
import { selectBellJar, selectFtueComplete, selectShop, selectSuncoins, serverPurchaseSeedId } from '../game/store';
import { ApiError, ApiProtocolError, ApiUnavailableError } from '../net/api';
import { definitiveStatus } from '../net/intents';
import { storage } from '../platform/native-storage';
import { SpecimenImage, speciesArtId } from '../renderer/SpecimenImage';
import { displayName, speciesAbility } from '../renderer/species';
import { colors } from '../theme';
import { Badge, Body, Button, Countdown, CurrencyGlyph, formatCountdown, Icon, Label, Notice, Screen, Title } from '../ui';
import { stackSeeds } from './stacks';
import { exchangeKey, exchangePhase, growthMinutes, matchesLiveQuote } from './exchange';

type Offer = { epoch: number; slot: ShopSlot; reservationId?: string; voucher?: boolean };
type Retry = { offer: Offer; accountId: string; offline: boolean };
type SlotStatus = 'Owned' | 'Sold' | 'Expired';

const seedArt = (slot: ShopSlot) => speciesArtId(slot.kind === 'flora' ? slot.speciesId : slot.kind, slot.rarity);

export function SeedExchange() {
  const scope = useGarden(state => state.mode === 'demo' ? `demo:${state.demo.userId}` : `server:${state.server?.accountId}`);
  return <ScopedExchange key={scope} />;
}

/** Counts down to the real end of this stock. It never resets early or hints at scarcity. */
function RestockChip({ stock, now }: { stock: ShopEpoch; now: number }) {
  const left = now < stock.expiresAtMs ? formatCountdown(stock.expiresAtMs, now) : undefined;
  return <View style={styles.restock} accessible accessibilityLabel={left ? 'Restocks in ' + left : 'Restocking'}>
    <Icon name="shop" size={15} />
    <Label style={styles.restockText}>{left ? 'Restocks ' + left : 'Restocking…'}</Label>
  </View>;
}

function ScopedExchange() {
  const sound = useScreenAudio();
  const params = useLocalSearchParams<{ expired?: string; dropExpired?: string; bellJar?: string }>();
  const router = useRouter();
  const expired = params.expired === '1' || params.expired === 'true' || params.dropExpired === '1';
  const state = useGarden(value => value);
  const offline = state.mode === 'demo';
  const profile = state.server?.profile;
  const accountId = offline ? state.demo.userId : profile?.id;
  const stock = selectShop(state);
  const reservations = selectBellJar(state);
  const balance = selectSuncoins(state);
  const ready = selectFtueComplete(state) && (offline || state.connection === 'online');
  const [pane, setPane] = useState<'stock' | 'jar' | null>(null);
  const [message, setMessage] = useState('');
  const [retry, setRetry] = useState<Retry>();
  const [claimed, setClaimed] = useState<Record<string, SlotStatus>>({});
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const previous = useRef<ShopEpoch | null>(null);
  const active = useRef<ShopEpoch | null>(null);
  const refreshAt = useRef(0);
  const section = pane ?? (params.bellJar === '1' ? 'jar' : 'stock');
  const now = state.nowMs;
  const canRetry = retry?.accountId === accountId && retry?.offline === offline;

  useEffect(() => {
    if (!stock) { active.current = null; previous.current = null; return; }
    if (active.current?.shopEpochId !== stock.shopEpochId) previous.current = active.current;
    active.current = stock;
  }, [stock]);
  useEffect(() => {
    if (offline || state.connection !== 'online' || !stock || now < stock.expiresAtMs || now < refreshAt.current) return;
    refreshAt.current = now + 2_000;
    void state.sync();
  }, [offline, now, stock, state.connection, state.sync]);

  const statusOf = (epoch: number, slot: number): SlotStatus | undefined => {
    if (!accountId) return;
    const key = exchangeKey(accountId, epoch, slot);
    if (offline && state.demo.purchasedSlots.includes(slotKey(epoch, slot))) return 'Owned';
    return claimed[key] ?? (storage.getString(key) === 'owned' ? 'Owned' : undefined);
  };

  async function purchase(offer: Offer) {
    if (!accountId || !ready || locked.current) return;
    const current = gardenStore.getState();
    if (current.mode !== state.mode || (offline ? current.demo.userId : current.server?.accountId) !== accountId) return;
    if (!offline) {
      const matches = offer.reservationId ? current.server?.bellJar?.some(item => item.reservationId === offer.reservationId &&
        item.shopEpochId === offer.epoch && item.slot === offer.slot.slot && item.price === offer.slot.price && item.expiresAtMs > current.nowMs)
        : [current.server?.shop ?? null, previous.current].some(quote => matchesLiveQuote(quote, offer.epoch, offer.slot, current.nowMs));
      if (!matches) { setMessage('This seed is no longer for sale.'); return; }
    }
    locked.current = true;
    setBusy(true);
    setMessage('');
    const key = exchangeKey(accountId, offer.epoch, offer.slot.slot);
    const alreadyOwned = !offline && storage.getString(key) === 'owned';
    try {
      const receipt = await current.dispatch(offer.reservationId
        ? { type: 'buyBellJar', reservationId: offer.reservationId, useVoucher: offer.voucher === true }
        : { type: 'buySeed', epochId: offer.epoch, slot: offer.slot.slot }, key);
      if (!offline) {
        const id = serverPurchaseSeedId(receipt);
        if (!id) throw new ApiProtocolError('We couldn’t confirm that seed. Try again.');
        storage.set(key, 'owned');
        // Garden sync can already be on the new epoch when a previous slot finishes in grace.
        const inventoryKey = `inventory.receipts.v1:${accountId}`;
        let seeds: ReturnType<typeof decodeSeeds> = [];
        try { seeds = decodeSeeds(JSON.parse(storage.getString(inventoryKey) ?? '[]')); }
        catch { /* The verified receipt can recover a corrupt device cache. */ }
        if (!seeds.some(seed => seed.id === id)) {
          const { speciesId, rarity, kind } = offer.slot;
          storage.set(inventoryKey, JSON.stringify([...seeds, { id, speciesId, rarity, kind }]));
          void gardenStore.getState().sync();
        }
      }
      if (!alreadyOwned) {
        sound(['shop_buy']);
        haptic('success');
      }
      setClaimed(items => ({ ...items, [key]: 'Owned' }));
      setRetry(previous => previous?.accountId === accountId && previous.offline === offline ? undefined : previous);
      setMessage(`${displayName(seedArt(offer.slot))} added to ${offline ? 'your offline' : 'your'} seeds.`);
    } catch (error) {
      const uncertain = error instanceof ApiUnavailableError || error instanceof ApiProtocolError ||
        (error instanceof ApiError && !definitiveStatus(error.status));
      setRetry(previous => uncertain ? { offer, accountId, offline }
        : previous?.accountId === accountId && previous.offline === offline ? undefined : previous);
      if (error instanceof ApiError) {
        if (['ALREADY_SOLD', 'SOLD_OUT'].includes(error.code)) setClaimed(items => ({ ...items, [key]: 'Sold' }));
        if (['OFFER_EXPIRED', 'RESERVATION_EXPIRED'].includes(error.code)) setClaimed(items => ({ ...items, [key]: 'Expired' }));
        if (error.code === 'INSUFFICIENT_SUNCOINS' || error.code === 'OFFER_EXPIRED' || error.code === 'RESERVATION_EXPIRED') {
          void gardenStore.getState().sync();
        }
      }
      setMessage(uncertain ? 'Connection dropped. Retry this seed when you’re back. You won’t be charged twice.'
        : error instanceof Error ? error.message : 'Couldn’t buy that seed.');
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  function offerRow(offer: Offer, expiredOffer: boolean, lockedPrice?: number, count?: number, rowKey?: string) {
    const { slot, epoch } = offer;
    const growth = growthMinutes(slot);
    const status = statusOf(epoch, slot.slot) ?? (expiredOffer ? 'Expired' : undefined);
    const unaffordable = slot.price > balance;
    const art = seedArt(slot);
    const ability = speciesAbility(art);
    const accent = colors.rarity[slot.rarity];
    return <View style={[styles.row, { borderLeftColor: accent }]} key={rowKey ? `${epoch}:${rowKey}` : `${epoch}:${slot.slot}`}>
      <View style={styles.seed}>
        <View style={[styles.glow, { backgroundColor: accent + '18' }]}><SpecimenImage artId={art} size={58} /></View>
        <View style={styles.info}>
          <Body>{displayName(art)}</Body>
          {ability && <Body>{ability}</Body>}
          <Body muted>{displayName(slot.rarity)} · {growth ? `Grows in ${growth} min` : 'Grows instantly'}</Body>
          {!!count && <Badge label={`${count} per gardener`} tone={slot.rarity} />}
        </View>
        <Button label={status ?? <>Buy · <CurrencyGlyph kind="suncoins" /> {slot.price.toLocaleString()}</>} variant="secondary" compact
          accessibilityLabel={status ?? `Buy ${displayName(art)} for ${slot.price.toLocaleString()} Suncoins`}
          {...(unaffordable ? { accessibilityHint: 'Not enough Suncoins' } : {})}
          cue={false} disabled={!!status || unaffordable || !ready || busy || state.pending || canRetry} onPress={() => void purchase(offer)} />
      </View>
      {lockedPrice !== undefined && !offline && !status &&
        <Button label={<>Use Guild Voucher · <CurrencyGlyph kind="suncoins" /> {bellJarPrice(lockedPrice, true).toLocaleString()}</>} variant="quiet"
          disabled={bellJarPrice(lockedPrice, true) > balance || !ready || busy || state.pending || canRetry}
          cue={false} onPress={() => void purchase({ ...offer, voucher: true })} />}
    </View>;
  }

  function stockRows(quote: ShopEpoch, expiredOffer: boolean) {
    const stacks = stackSeeds(quote.slots, slot => !!statusOf(quote.shopEpochId, slot.slot));
    return stacks.length ? stacks.map(({ key, slot, count }) =>
      offerRow({ epoch: quote.shopEpochId, slot }, expiredOffer, undefined, count, key))
      : <Body muted>{expiredOffer ? 'These seeds are gone.' : 'Sold out.'}</Body>;
  }

  const peek = !offline && state.server?.restockPeek && state.server.restockPeek.startsAtMs > now ? state.server.restockPeek : undefined;
  const oldStock = previous.current?.shopEpochId !== stock?.shopEpochId && previous.current && exchangePhase(previous.current, now) === 'grace'
    ? previous.current : null;
  return <Screen compact gutter={16}>
    <Title>Seed Exchange</Title>
    <Body><CurrencyGlyph kind="suncoins" /> {balance.toLocaleString()} Suncoins</Body>
    <View style={styles.nav}>
      <Button label="Seeds" variant={section === 'stock' ? 'secondary' : 'quiet'} onPress={() => setPane('stock')} />
      <Button label="Bell Jar" variant={section === 'jar' ? 'secondary' : 'quiet'} onPress={() => setPane('jar')} />
      <Button label="Store" variant="quiet" onPress={() => router.push('/store')} />
    </View>
    {expired && section !== 'jar' && <><Notice>That drop has ended.</Notice>
      <Button label="Open Bell Jar" variant="secondary" onPress={() => setPane('jar')} />
    </>}
    {message ? <Notice>{message}</Notice> : null}
    {retry && <Button label={canRetry ? 'Retry purchase' : 'Reconnect to retry'}
      disabled={!canRetry || !ready || busy || state.pending} onPress={() => { if (canRetry) void purchase(retry.offer); }} />}
    {section === 'stock' ? <>
      <View style={styles.heading}><Label>In stock now</Label>
        {stock && <RestockChip stock={stock} now={now} />}
      </View>
      {!stock && <Body muted>Loading seeds…</Body>}
      {stock && exchangePhase(stock, now) === 'grace' && <Body muted>New seeds are on the way. Last chance to grab these.</Body>}
      {stock && stockRows(stock, !['current', 'grace'].includes(exchangePhase(stock, now)))}
      {peek ? <>
        <View style={styles.heading}><Label>Next restock</Label><RestockChip stock={{ ...peek, expiresAtMs: peek.startsAtMs }} now={now} /></View>
        {peek.slots.map(slot => <View key={slot.slot} style={[styles.row, { borderLeftColor: colors.rarity[slot.rarity] }]}>
          <View style={styles.seed}>
            <SpecimenImage artId={seedArt(slot)} size={42} />
            <View style={styles.info}><Body>{displayName(seedArt(slot))}</Body><Body muted>{displayName(slot.rarity)}</Body></View>
            <Body><CurrencyGlyph kind="suncoins" /> {slot.price.toLocaleString()}</Body>
          </View>
        </View>)}
      </> : stock && <RewardedButton placement="restock_peek" />}
      {oldStock && <><Label>Last chance</Label>
        <Countdown endsAtMs={oldStock.expiresAtMs + BELL_JAR.graceSeconds * 1_000} nowMs={now} />
        {stockRows(oldStock, false)}</>}
    </> : <>
      <Label>Saved for you</Label>
      <Body muted>Free: {BELL_JAR.free.slots} seed for {BELL_JAR.free.expiryHours} hours. Greenhouse Pass: {BELL_JAR.pass.slots} seeds for {BELL_JAR.pass.expiryHours} hours.</Body>
      <Body muted>Missed a Mythic or Prismatic seed? Find it here at {BELL_JAR.pricePercent / 100}× its original price, or {(BELL_JAR.voucherPricePercent / 100).toFixed(1)}× with a Guild Voucher.</Body>
      {!reservations?.length && <Body>{reservations === null ? 'Checking your jar…' : 'Your Bell Jar is empty.'}</Body>}
      {reservations?.map(slot => <View key={slot.reservationId}>
        <Countdown endsAtMs={slot.expiresAtMs} nowMs={now} label="Seed saved for" />
        {offerRow({ epoch: slot.shopEpochId, slot, reservationId: slot.reservationId }, slot.expiresAtMs <= now, slot.lockedBasePrice)}
      </View>)}
    </>}
    {offline && <Body muted>You’re spending offline Suncoins. Connect to make real-money purchases.</Body>}
  </Screen>;
}

const styles = StyleSheet.create({
  nav: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  heading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  restock: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 30, paddingHorizontal: 10, borderRadius: 15,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.brass, backgroundColor: colors.deep },
  restockText: { color: colors.gold, letterSpacing: 0.4, textTransform: 'none' },
  row: { backgroundColor: colors.panel, borderColor: colors.trace, borderWidth: StyleSheet.hairlineWidth, borderLeftWidth: 3, borderRadius: 8, padding: 8, gap: 6 },
  seed: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  info: { flex: 1, minWidth: 0, alignItems: 'flex-start', gap: 3 },
  glow: { borderRadius: 29 },
});
