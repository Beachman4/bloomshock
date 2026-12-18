import { BELL_JAR, bellJarPrice } from '@bloomshock/engine';
import { useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useScreenAudio } from '../audio/useAudio';
import { RewardedButton } from '../conservatory/Details';
import type { ShopEpoch, ShopSlot } from '../game/model';
import { gardenStore, useGarden } from '../game/native-store';
import { decodeSeeds } from '../game/server-sync';
import { slotKey } from '../game/shop';
import { selectBellJar, selectFtueComplete, selectSeeds, selectShop, selectSuncoins, serverPurchaseSeedId } from '../game/store';
import { ApiError, ApiProtocolError, ApiUnavailableError } from '../net/api';
import { definitiveStatus } from '../net/intents';
import { haptic } from '../platform/haptics';
import { storage } from '../platform/native-storage';
import { displayName, speciesAbility } from '../renderer/species';
import { SpecimenImage, speciesArtId } from '../renderer/SpecimenImage';
import { colors, space } from '../theme';
import { Badge, Body, Button, Countdown, CurrencyGlyph, formatCountdown, Icon, Label, Notice, Screen, SegmentedTabs, Surface, Title } from '../ui';
import { exchangeKey, exchangePhase, growthMinutes, matchesLiveQuote } from './exchange';
import { stackSeeds } from './stacks';
import { StoreFeaturedContent } from './StoreScreen';

type Offer = { epoch: number; slot: ShopSlot; reservationId?: string; voucher?: boolean };
type Retry = { offer: Offer; accountId: string; offline: boolean };
type SlotStatus = 'Owned' | 'Sold' | 'Expired';
type ShopPane = 'featured' | 'market' | 'jar';

const seedArt = (slot: ShopSlot) => speciesArtId(slot.kind === 'flora' ? slot.speciesId : slot.kind, slot.rarity);

export function SeedExchange() {
  const scope = useGarden(state => state.mode === 'demo' ? `demo:${state.demo.userId}` : `server:${state.server?.accountId}`);
  return <ScopedExchange key={scope} />;
}

function RestockChip({ stock, now }: { stock: ShopEpoch; now: number }) {
  const left = now < stock.expiresAtMs ? formatCountdown(stock.expiresAtMs, now) : undefined;
  return <View style={styles.restock} accessible accessibilityLabel={left ? 'Restocks in ' + left : 'Restocking'}>
    <Icon name="shop" size={14} />
    <Label style={styles.restockText}>{left ? 'Restocks ' + left : 'Restocking…'}</Label>
  </View>;
}

function slotSpecialTag(slot: ShopSlot): string | undefined {
  if (slot.kind === 'titan') return '2×2 Titan · 5× Value';
  if (slot.kind === 'copper_reed') return 'Redirects Lightning';
  if (slot.kind === 'mist_fern') return 'Wets Neighbors';
  if (slot.kind === 'canopy') return 'Shelters Downwind';
  return undefined;
}

function ScopedExchange() {
  const sound = useScreenAudio();
  const params = useLocalSearchParams<{ expired?: string; dropExpired?: string; bellJar?: string; tab?: string }>();
  const expired = params.expired === '1' || params.expired === 'true' || params.dropExpired === '1';
  const state = useGarden(value => value);
  const offline = state.mode === 'demo';
  const profile = state.server?.profile;
  const accountId = offline ? state.demo.userId : profile?.id;
  const stock = selectShop(state);
  const reservations = selectBellJar(state);
  const bagSeeds = selectSeeds(state) ?? [];
  const balance = selectSuncoins(state);
  const ready = selectFtueComplete(state) && (offline || state.connection === 'online');
  const [pane, setPane] = useState<ShopPane | null>(null);
  const [message, setMessage] = useState('');
  const [retry, setRetry] = useState<Retry>();
  const [claimed, setClaimed] = useState<Record<string, SlotStatus>>({});
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const previous = useRef<ShopEpoch | null>(null);
  const active = useRef<ShopEpoch | null>(null);
  const refreshAt = useRef(0);
  const section: ShopPane = pane ?? (params.bellJar === '1' ? 'jar' : params.tab === 'market' ? 'market' : 'featured');
  const now = state.nowMs;
  const canRetry = retry?.accountId === accountId && retry?.offline === offline;

  const bagCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const seed of bagSeeds) {
      const k = `${seed.speciesId}:${seed.kind}:${seed.rarity}`;
      map.set(k, (map.get(k) ?? 0) + 1);
    }
    return map;
  }, [bagSeeds]);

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
        const inventoryKey = `inventory.receipts.v1:${accountId}`;
        let seeds: ReturnType<typeof decodeSeeds> = [];
        try { seeds = decodeSeeds(JSON.parse(storage.getString(inventoryKey) ?? '[]')); }
        catch { /* recover corrupt local cache */ }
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
      setMessage(`${displayName(seedArt(offer.slot))} added to your Seed Tray.`);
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
      setMessage(uncertain ? 'Connection dropped. Retry when back online — you won’t be charged twice.'
        : error instanceof Error ? error.message : 'Couldn’t buy that seed.');
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  function seedCard(offer: Offer, expiredOffer: boolean, count?: number, rowKey?: string) {
    const { slot, epoch } = offer;
    const growth = growthMinutes(slot);
    const status = statusOf(epoch, slot.slot) ?? (expiredOffer ? 'Expired' : undefined);
    const unaffordable = slot.price > balance;
    const art = seedArt(slot);
    const ability = slotSpecialTag(slot) ?? speciesAbility(art);
    const accent = colors.rarity[slot.rarity];
    const ownedInBag = bagCounts.get(`${slot.speciesId}:${slot.kind}:${slot.rarity}`) ?? 0;

    return <Surface key={rowKey ? `${epoch}:${rowKey}` : `${epoch}:${slot.slot}`}
      tone="raised" style={[styles.marketCard, { borderTopColor: accent }]}>
      <View style={styles.cardTop}>
        <Badge label={displayName(slot.rarity)} tone={slot.rarity} />
        <Body muted style={styles.bagCount}>Bag: {ownedInBag}</Body>
      </View>
      <View style={[styles.glow, { backgroundColor: accent + '1C' }]}>
        <SpecimenImage artId={art} size={64} />
      </View>
      <Body numberOfLines={1} style={styles.cardTitle}>{displayName(art)}</Body>
      {ability ? <Label numberOfLines={3} style={styles.abilityTag}>{ability}</Label>
        : <Body muted style={styles.growthCopy}>{growth ? `${growth} min growth` : 'Instant placement'}</Body>}
      {count && count > 1 ? <Body muted style={styles.stockLine}>Stock: {count}</Body> : null}
      <Button compact variant={status ? 'quiet' : 'secondary'}
        label={status ?? <><CurrencyGlyph kind="suncoins" /> {slot.price.toLocaleString()}</>}
        accessibilityLabel={status ?? `Buy ${displayName(art)} for ${slot.price.toLocaleString()} Suncoins`}
        cue={false} disabled={!!status || unaffordable || !ready || busy || state.pending || canRetry}
        onPress={() => void purchase(offer)} />
    </Surface>;
  }

  function bellJarRow(offer: Offer, expiredOffer: boolean, lockedPrice: number) {
    const { slot, epoch } = offer;
    const status = statusOf(epoch, slot.slot) ?? (expiredOffer ? 'Expired' : undefined);
    const unaffordable = slot.price > balance;
    const art = seedArt(slot);
    const accent = colors.rarity[slot.rarity];
    return <Surface style={[styles.jarRow, { borderLeftColor: accent }]} key={offer.reservationId}>
      <View style={styles.seed}>
        <SpecimenImage artId={art} size={54} />
        <View style={styles.info}>
          <Body>{displayName(art)}</Body>
          <Body muted style={styles.growthCopy}>{displayName(slot.rarity)} · Bell Jar reserve</Body>
        </View>
        <Button compact variant="secondary" cue={false}
          label={status ?? <><CurrencyGlyph kind="suncoins" /> {slot.price.toLocaleString()}</>}
          disabled={!!status || unaffordable || !ready || busy || state.pending || canRetry}
          onPress={() => void purchase(offer)} />
      </View>
      {!offline && !status && (
        <Button compact variant="quiet" cue={false}
          label={<>Use Guild Voucher · <CurrencyGlyph kind="suncoins" /> {bellJarPrice(lockedPrice, true).toLocaleString()}</>}
          disabled={bellJarPrice(lockedPrice, true) > balance || !ready || busy || state.pending || canRetry}
          onPress={() => void purchase({ ...offer, voucher: true })} />
      )}
    </Surface>;
  }

  function stockGrid(quote: ShopEpoch, expiredOffer: boolean) {
    const rawStacks = stackSeeds(quote.slots, slot => !!statusOf(quote.shopEpochId, slot.slot));
    const byArt = new Map<string, { key: string; slot: ShopSlot; count: number }>();
    for (const item of rawStacks) {
      const artKey = JSON.stringify([seedArt(item.slot), item.slot.kind, item.slot.rarity, item.slot.price]);
      const existing = byArt.get(artKey);
      if (existing) existing.count += item.count;
      else byArt.set(artKey, { key: artKey, slot: item.slot, count: item.count });
    }
    const stacks = [...byArt.values()];
    return stacks.length ? <View style={styles.marketGrid}>
      {stacks.map(({ key, slot, count }) => seedCard({ epoch: quote.shopEpochId, slot }, expiredOffer, count, key))}
    </View> : <Body muted>{expiredOffer ? 'These seeds are gone.' : 'Sold out until next restock.'}</Body>;
  }

  const jarCount = reservations?.filter(r => r.expiresAtMs > now).length ?? 0;
  const shopTabs = [
    { key: 'featured' as const, label: 'Featured', icon: 'gift' as const },
    { key: 'market' as const, label: 'Seed Market', icon: 'shop' as const },
    { key: 'jar' as const, label: jarCount > 0 ? `Bell Jar (${jarCount})` : 'Bell Jar', icon: 'jar' as const },
  ];

  const peek = !offline && state.server?.restockPeek && state.server.restockPeek.startsAtMs > now ? state.server.restockPeek : undefined;
  const oldStock = previous.current?.shopEpochId !== stock?.shopEpochId && previous.current && exchangePhase(previous.current, now) === 'grace'
    ? previous.current : null;

  return <Screen compact gutter={14} scrollFade>
    <View style={styles.heading}>
      <Title style={styles.title}>Shop</Title>
      {section === 'market' && stock && <RestockChip stock={stock} now={now} />}
    </View>
    <SegmentedTabs items={shopTabs} value={section} onChange={setPane} />

    {expired && section !== 'jar' && <>
      <Notice>That drop has ended — check your Bell Jar.</Notice>
      <Button compact label="Open Bell Jar" variant="secondary" onPress={() => setPane('jar')} />
    </>}
    {message ? <Notice>{message}</Notice> : null}
    {retry && <Button label={canRetry ? 'Retry purchase' : 'Reconnect to retry'}
      disabled={!canRetry || !ready || busy || state.pending} onPress={() => { if (canRetry) void purchase(retry.offer); }} />}

    {section === 'featured' && <StoreFeaturedContent />}

    {section === 'market' && <>
      {!stock && <Body muted>Loading Seed Market…</Body>}
      {stock && exchangePhase(stock, now) === 'grace' && <Body muted>New seeds arriving shortly — last chance for this batch.</Body>}
      {stock && stockGrid(stock, !['current', 'grace'].includes(exchangePhase(stock, now)))}
      {peek ? <>
        <View style={styles.heading}><Label>Next Restock Preview</Label><RestockChip stock={{ ...peek, expiresAtMs: peek.startsAtMs }} now={now} /></View>
        <View style={styles.marketGrid}>
          {peek.slots.map(slot => <Surface key={slot.slot} style={[styles.marketCard, { borderTopColor: colors.rarity[slot.rarity] }]}>
            <SpecimenImage artId={seedArt(slot)} size={46} />
            <Body numberOfLines={1} style={styles.cardTitle}>{displayName(seedArt(slot))}</Body>
            <Body muted style={styles.growthCopy}><CurrencyGlyph kind="suncoins" /> {slot.price.toLocaleString()}</Body>
          </Surface>)}
        </View>
      </> : stock && <RewardedButton placement="restock_peek" />}
      {oldStock && <><Label>Last Chance</Label>
        <Countdown endsAtMs={oldStock.expiresAtMs + BELL_JAR.graceSeconds * 1_000} nowMs={now} />
        {stockGrid(oldStock, false)}</>}
      {offline && <Body muted style={styles.growthCopy}>Spending offline Suncoins. Connect for live stock.</Body>}
    </>}

    {section === 'jar' && <>
      <Label>Bell Jar Catch-Up</Label>
      <Body muted style={styles.growthCopy}>
        Missed a Mythic or Prismatic seed? Free holds {BELL_JAR.free.slots} seed for {BELL_JAR.free.expiryHours}h; Greenhouse Pass holds {BELL_JAR.pass.slots} for {BELL_JAR.pass.expiryHours}h ({BELL_JAR.pricePercent / 100}× price, or {(BELL_JAR.voucherPricePercent / 100).toFixed(1)}× with a Guild Voucher).
      </Body>
      {!reservations?.length && <Notice>{reservations === null ? 'Checking your Bell Jar…' : 'Your Bell Jar is empty. Rare missed drops will appear here automatically.'}</Notice>}
      {reservations?.map(slot => <View key={slot.reservationId} style={styles.jarWrap}>
        <Countdown endsAtMs={slot.expiresAtMs} nowMs={now} label="Seed saved for" />
        {bellJarRow({ epoch: slot.shopEpochId, slot, reservationId: slot.reservationId }, slot.expiresAtMs <= now, slot.lockedBasePrice)}
      </View>)}
    </>}
  </Screen>;
}

const styles = StyleSheet.create({
  heading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.xs },
  title: { fontSize: 32 },
  restock: {
    flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 28, paddingHorizontal: 10, borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.brass, backgroundColor: colors.deep,
  },
  restockText: { color: colors.gold, letterSpacing: 0.4, textTransform: 'none', fontSize: 12 },
  marketGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  marketCard: {
    width: '48.5%', padding: 10, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, borderTopWidth: 2.5,
    borderColor: colors.trace, alignItems: 'center', gap: 5,
  },
  cardTop: { width: '100%', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  bagCount: { fontSize: 12 },
  glow: { width: 72, height: 72, borderRadius: 36, alignItems: 'center', justifyContent: 'center' },
  cardTitle: { fontSize: 15, textAlign: 'center' },
  abilityTag: { fontSize: 10.5, lineHeight: 13.5, color: colors.gold, textAlign: 'center', letterSpacing: 0.3, minHeight: 28 },
  growthCopy: { fontSize: 13, lineHeight: 18 },
  stockLine: { fontSize: 11 },
  jarWrap: { gap: 4 },
  jarRow: { borderWidth: StyleSheet.hairlineWidth, borderLeftWidth: 3, borderColor: colors.trace, borderRadius: 8, padding: 10, gap: 6 },
  seed: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  info: { flex: 1, minWidth: 0, gap: 2 },
});
