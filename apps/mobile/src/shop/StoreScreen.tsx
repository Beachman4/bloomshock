import { BELL_JAR, SKU_REGISTRY, type SkuId } from '@bloomshock/engine';
import { useQuery } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { Fragment, useEffect, useRef, useState } from 'react';
import { Linking, Platform, Pressable, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { revenueCatBilling } from '../billing/revenuecat';
import { api, gardenStore, serverClock, useGarden } from '../game/native-store';
import { WEB_BASE_URL as legalSite } from '../links/web-url';
import { ApiError, ApiProtocolError, ApiUnavailableError } from '../net/api';
import { definitiveStatus, guildReservationKey } from '../net/intents';
import { integer, object } from '../net/decode-fields';
import { track } from '../net/track';
import { haptic } from '../platform/haptics';
import { displayName } from '../renderer/species';
import { colors } from '../theme';
import { Badge, Body, Button, CurrencyGlyph, CurrencyText, Footnote, Label, Notice, Icon, Screen, Sheet, Surface, Title, type IconName } from '../ui';
import { catalog, catalogGroups, catalogName, hatcheryBundleId, isTotem, referencePrice, selectableProductIds, starterIds, storefront as soldHere,
  type CatalogEntry } from './catalog';
import { decodeCommerceProfile, decodeTotemActivation, decodeTotemReservation } from './commerce';
import { EpicSelector } from './EpicSelector';
import { starterOffer } from './starter-offer';
import { storage } from '../platform/native-storage';

import { useScreenAudio } from '../audio/useAudio';
import { useRewardedAd } from '../ads/useRewardedAd';
import { bestValue, bundleBonus, dewdropPacks, featuredPackId, totemFootnote } from './merchandising';
import { StoreArtwork, type StoreArtworkTier } from './StoreArtwork';
import { StoreOfferVisit } from './offer-visit';

const starter = catalog.find(entry => entry.id === 'bs_starter_099')!;
const productIds = soldHere.flatMap(entry => selectableProductIds(entry));
const isStarter = (id: string) => starterIds.some(starterId => starterId === id);
const oneTimeOffers = soldHere.filter(entry => entry.id === 'bs_starter_299' || entry.id === hatcheryBundleId);
const storeGroups = catalogGroups.filter(group => group !== 'Contextual offers' && group !== 'Dewdrops' &&
  soldHere.some(entry => entry.group === group));
const greenhouse = SKU_REGISTRY.bs_gh_pass_999;
const monumentCopy = 'Each purchase raises your guild’s permanent Monument one tier, up to Tier X, and engraves your name on it. At Tier X the Monument is complete. Later purchases are sponsorship only: a Prismatic Storm and a dated Honor Roll engraving, with no further upgrade.';
const packRows = Array.from({ length: Math.ceil(dewdropPacks.length / 2) }, (_, index) =>
  dewdropPacks.slice(index * 2, index * 2 + 2));
type Reservation = ReturnType<typeof decodeTotemReservation>;

function recoveredReservation(accountId: string | undefined) {
  if (!accountId) return;
  try { return decodeTotemReservation(JSON.parse(storage.getString(guildReservationKey(accountId)) ?? 'null')); }
  catch { return; }
}

const starterRule = 'One starter offer per account. Buying the Welcome Crate or the Starter Collection closes the other.';
const renewalCopy = 'Auto-renews monthly at the price shown until you cancel. Manage or cancel anytime in your app store account.';
const greenhousePerks: readonly { icon: IconName; text: string }[] = [
  { icon: 'dome', text: `${greenhouse.entitlements.exhibitionRows.count} extra shelves for your trophies. No extra growing beds. If your pass ends, shelved trophies go back to your Vault.` },
  { icon: 'jar', text: `Your Bell Jar holds ${BELL_JAR.pass.slots} missed seeds for ${BELL_JAR.pass.expiryHours} hours each.` },
  { icon: 'dewdrop', text: `Claim ${greenhouse.entitlements.dewdrops.amountPerDay} bonus Dewdrops every ${greenhouse.entitlements.dewdrops.claimHours} hours. Unclaimed Dewdrops expire.` },
  { icon: 'star', text: `Storm reveals play at ${greenhouse.entitlements.appraisalAnimationSpeed}× speed, plus cosmetic filters.` },
];

function benefits({ id, sku }: CatalogEntry): string {
  if (id === 'bs_gh_pass_999') return greenhousePerks.map(perk => perk.text).join(' ');
  if (id === 'bs_starter_099') {
    const perks = SKU_REGISTRY.bs_starter_099.entitlements;
    return `One pick-your-Epic token, ${perks.dewdrops.amount} Dewdrops that never expire and ${perks.rareSeeds.count} Rare Seeds.`;
  }
  if (id === 'bs_starter_299') {
    const perks = SKU_REGISTRY.bs_starter_299.entitlements;
    return `One pick-your-Epic token, ${perks.dewdrops.amount} Dewdrops that never expire and ${perks.hatchTickets} hatch tickets.`;
  }
  if (id === hatcheryBundleId) {
    const perks = SKU_REGISTRY.bs_hatch_499.entitlements;
    return `${perks.hatchTickets.count} hatch tickets that never expire and count toward your Mythic guarantee, plus ${perks.dewdrops.amount} Dewdrops.`;
  }
  if (isTotem(id)) {
    const item = SKU_REGISTRY[id];
    return `${item.entitlements.durationMinutes} min ${displayName(item.entitlements.weather)} · ${displayName(item.entitlements.cosmetic)}`;
  }
  if (sku.cap === 'once_per_item') return `${sku.entitlements.itemCount} designs, sold separately`;
  return 'Purchased Dewdrops never expire.';
}

export function StoreScreen() {
  const accountId = useGarden(state => state.server?.accountId);
  return <AccountStore key={accountId ?? 'offline'} accountId={accountId} />;
}

function AccountStore({ accountId }: { accountId: string | undefined }) {
  const router = useRouter();
  const navigation = useNavigation();
  const [visit] = useState(() => new StoreOfferVisit(starter.id, (event, sku_id) => track(event, { sku_id })));
  const contractAd = useRewardedAd('contract_fragment');
  const params = useLocalSearchParams<{ offer?: string }>();
  const online = useGarden(state => state.mode === 'server' && state.connection === 'online');
  const firstHarvestAtMs = useGarden(state => state.server?.firstHarvestAtMs);
  const [selected, setSelected] = useState<CatalogEntry>();
  const [reservation, setReservation] = useState(() => recoveredReservation(accountId));
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState<Record<string, boolean>>({});
  const [awaitingTotem, setAwaitingTotem] = useState<{ reservation: Reservation; transactionId: string }>();
  const inFlight = useRef(false);
  const sound = useScreenAudio();
  const sounded = useRef(new Set<string>());
  const confirmPurchase = (id: string) => {
    if (sounded.current.has(id)) return;
    sounded.current.add(id);
    sound(['shop_buy']);
    haptic('success');
  };
  const reserveKeys = useRef(new Map<SkuId, string>());
  const profile = useQuery({ queryKey: ['store-profile', accountId], enabled: online && !!accountId,
    queryFn: ({ signal }) => api.request('/v1/me', decodeCommerceProfile, { signal }) });
  const billing = useQuery({ queryKey: ['billing', accountId, online], enabled: online && !!accountId, staleTime: Infinity,
    queryFn: async () => {
      const adapter = await revenueCatBilling(accountId);
      const products = await adapter.products(productIds);
      // Once-per-account offers charge again if we show them twice. Without an answer, don't sell them.
      const owned = await adapter.owned().catch(() => undefined);
      return { adapter, owned, products: new Map(products.map(product => [product.id, product])) };
    } });
  const storefront = billing.data;
  const contextualStarter = online && accountId ? starterOffer(storage, accountId, firstHarvestAtMs, serverClock.now()) : undefined;
  const reason = !online ? 'You’re offline. Connect to buy.' : billing.isPending ? 'Opening the store…'
    : billing.isError ? 'Can’t reach the app store. Try again later.' : storefront?.adapter.reason;
  const passActive = profile.data?.greenhousePassUntilMs != null && profile.data.greenhousePassUntilMs > serverClock.now();
  const activeReservation = reservation && reservation.guildId === profile.data?.guildId && reservation.expiresAtMs > serverClock.now() ? reservation : undefined;
  const openedStarter = useRef(false);
  useEffect(() => navigation.addListener('beforeRemove', () => visit.closeStore()), [navigation, visit]);
  useEffect(() => () => visit.closeStore(), [visit]);
  useEffect(() => {
    if (online) setReservation(recoveredReservation(accountId));
  }, [accountId, online]);
  useEffect(() => {
    if (params.offer !== 'starter' || !contextualStarter?.visible || openedStarter.current) return;
    openedStarter.current = true;
    visit.openSheet(starter.id);
    setSelected(starter);
  }, [params.offer, contextualStarter?.visible, visit]);

  function offerLayout(...ids: SkuId[]) {
    return ({ nativeEvent: { layout } }: LayoutChangeEvent) => visit.card(ids, layout);
  }

  function showOffer(entry: CatalogEntry) {
    visit.openSheet(entry.id);
    setSelected(entry);
    setMessage('');
  }

  function closeOffer() {
    visit.closeSheet();
    setSelected(undefined);
  }

  function closeStore() {
    visit.closeStore();
    if (router.canGoBack()) router.back();
    else router.replace('/shop');
  }

  async function run(work: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage('');
    try { await work(); }
    catch (error) {
      if (error && typeof error === 'object' && 'userCancelled' in error && error.userCancelled === true) {
        setMessage('Purchase cancelled.');
      } else setMessage(error instanceof Error ? error.message : 'Something went wrong in the store.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function refreshAccount() {
    await Promise.all([profile.refetch(), billing.refetch(), gardenStore.getState().sync()]);
  }

  function reserve(id: Reservation['sku']) {
    if (!online || !storefront?.products.has(id) || !profile.data?.guildId) return;
    void run(async () => {
      const key = reserveKeys.current.get(id) ?? randomUUID();
      reserveKeys.current.set(id, key);
      try {
        const result = await api.request('/v1/guild/storm/reserve', decodeTotemReservation,
          { method: 'POST', body: { sku: id }, idempotencyKey: key });
        if (result.sku !== id || result.guildId !== profile.data?.guildId || result.status !== 'reserved' ||
            result.expiresAtMs <= serverClock.now()) throw new ApiProtocolError('Your storm slot ran out. Reserve it again.');
        reserveKeys.current.delete(id);
        setReservation(result);
      } catch (error) {
        if (error instanceof ApiError && definitiveStatus(error.status)) reserveKeys.current.delete(id);
        throw error;
      }
    });
  }

  async function checkTotem(payment: { reservation: Reservation; transactionId: string }) {
    try {
      const result = await api.request('/v1/guild/storm/activate', decodeTotemActivation, {
        method: 'POST', body: { sku: payment.reservation.sku, reservationId: payment.reservation.reservationId, transactionId: payment.transactionId },
      });
      confirmPurchase(payment.transactionId);
      setAwaitingTotem(undefined);
      setReservation(undefined);
      closeOffer();
      setMessage(result.status === 'fallback' ? `The storm couldn’t start, so you got ${result.purchased.toLocaleString()} purchased 💧 instead.` : 'Your guild storm is live!');
    } catch (error) {
      if (!(error instanceof ApiUnavailableError) && !(error instanceof ApiError && [404, 409].includes(error.status))) throw error;
      setMessage('Purchase complete. Your guild storm is still on its way.');
    }
  }

  function purchase(entry: CatalogEntry, productId: string) {
    if (!online || !storefront?.products.has(productId)) return;
    const totem = isTotem(entry.id);
    if (totem && (awaitingTotem || activeReservation?.sku !== entry.id)) return;
    if (unavailable(entry)) return;
    void run(async () => {
      api.assertDurableActions();
      if (totem && (!activeReservation || activeReservation.expiresAtMs <= serverClock.now())) throw new Error('Your storm slot ran out. Reserve it again before you buy.');
      visit.startPayment(entry.id);
      const receipt = await storefront.adapter.purchase(productId).then(result => {
        visit.finishPayment(true);
        return result;
      }, error => {
        visit.finishPayment(false);
        throw error;
      });
      if (totem && activeReservation) {
        const payment = { reservation: activeReservation, transactionId: receipt.transactionId };
        setAwaitingTotem(payment);
        await checkTotem(payment);
      } else {
        confirmPurchase(receipt.transactionId);
        if (isStarter(entry.id)) contextualStarter?.purchase();
        if (entry.sku.cap !== 'repeatable') setSubmitted(value => ({ ...value, [productId]: true }));
        closeOffer();
        setMessage('Purchase complete. Your items will arrive shortly.');
      }
      await refreshAccount();
    });
  }

  function open(url: string) {
    void Linking.openURL(url).catch(() => setMessage('Couldn’t open that link.'));
  }

  function unavailable(entry: CatalogEntry) {
    if (entry.group === 'Contextual offers') {
      if (storefront && !storefront.owned) return 'Can’t check your past purchases right now. Try again later.';
      if (isStarter(entry.id) && (contextualStarter?.purchased || starterIds.some(id => storefront?.owned?.has(id)))) return 'You already have your one starter offer.';
      if (entry.id === starter.id && !contextualStarter?.visible) return 'This offer isn’t available.';
      if (storefront?.owned?.has(entry.id)) return 'You already own this.';
    }
    if (entry.id === 'bs_gh_pass_999' && passActive) return 'Greenhouse Pass active';
    if (entry.id === 'bs_gh_pass_999' && !profile.data?.contractComplete) return 'Finish 1 daily contract to unlock.';
    if (isTotem(entry.id) && !profile.data?.guildId) return 'Join a guild to reserve a storm slot.';
    return undefined;
  }

  return <Screen compact gutter={16} scrollFade scrollProps={{
    onLayout: event => visit.viewport(event.nativeEvent.layout.height),
    onScroll: event => visit.viewport(event.nativeEvent.layoutMeasurement.height, event.nativeEvent.contentOffset.y),
  }} pinnedHeader={<View style={styles.heading}>
      <Title style={styles.name}>Store</Title>
      <Pressable accessibilityRole="button" accessibilityLabel="Close store"
        style={({ pressed }) => [styles.close, pressed && styles.pressed]} onPress={closeStore}>
        <Icon name="close" />
      </Pressable>
    </View>}>
    {profile.data && <Body>{profile.data.purchased.toLocaleString()} purchased <CurrencyGlyph kind="dewdrops" /> · {profile.data.promo.toLocaleString()} bonus <CurrencyGlyph kind="dewdrops" /></Body>}
    {reason && <Notice>{reason} USD prices are estimates. You’ll see your local price before you pay.</Notice>}
    {message && <Notice><CurrencyText>{message}</CurrencyText></Notice>}
    <EpicSelector />
    {contextualStarter?.visible && !unavailable(starter) && <View onLayout={offerLayout(starter.id)}>
      <Surface tone="raised" style={styles.hero}>
        <Label>{catalogName(starter)}</Label>
        <Body>{benefits(starter)}</Body>
        <Button label="See offer" variant="secondary" disabled={busy} onPress={() => showOffer(starter)} />
      </Surface>
    </View>}
    {passActive && <Button label={<>Claim {greenhouse.entitlements.dewdrops.amountPerDay} bonus <CurrencyGlyph kind="dewdrops" /></>} variant="secondary"
      disabled={!online || busy} onPress={() => void run(async () => {
        const amount = await api.request('/v1/commerce/greenhouse-pass/claim', raw => integer(object(raw).promoDewdrops), { method: 'POST' });
        setMessage(`${amount.toLocaleString()} bonus 💧 claimed.`);
        await refreshAccount();
      })} />}
    {awaitingTotem && <Button label="Check my storm" variant="secondary" disabled={!online || busy}
      onPress={() => void run(async () => { await checkTotem(awaitingTotem); await refreshAccount(); })} />}
    <Label>Dewdrops</Label>
    <Body muted>Purchased Dewdrops never expire. Bonuses compare US prices with the smallest pack.</Body>
    {packRows.map((row, index) => <View key={row[0]!.entry.id} style={styles.grid}
      onLayout={offerLayout(...row.map(pack => pack.entry.id))}>
      {row.map((pack, column) => {
        const { entry } = pack;
        const product = storefront?.products.get(entry.id);
        const price = product?.localizedPrice ?? `${referencePrice(pack.priceCents)} USD`;
        const fullWidth = pack === dewdropPacks.at(-1);
        const badge = pack === bestValue ? 'Best Value' : entry.id === featuredPackId ? 'Featured' : undefined;
        const bonus = bundleBonus(pack);
        return <Surface key={entry.id} tone={badge ? 'raised' : 'panel'} style={[styles.pack, fullWidth && styles.fullPack, badge && styles.featured]}>
          {row.some(item => item === bestValue || item.entry.id === featuredPackId) &&
            <View style={styles.badge}>{badge && <Badge label={badge} />}</View>}
          <StoreArtwork tier={index * 2 + column} large={fullWidth} />
          <Body style={styles.packName}>{catalogName(entry)}</Body>
          <Footnote style={styles.bonus}>{bonus > 0 ? `+${bonus}% extra` : 'Basic pack'}</Footnote>
          <Button compact variant={badge ? 'primary' : 'secondary'} label={price}
            accessibilityLabel={`Buy ${catalogName(entry)} for ${price}`} disabled={!online || !product || busy}
            onPress={() => showOffer(entry)} />
        </Surface>;
      })}
    </View>)}
    <Label style={styles.sectionHeading}>One-time offers</Label>
    {oneTimeOffers.map(entry => {
      const product = storefront?.products.get(entry.id);
      const price = product?.localizedPrice ?? `${referencePrice(entry.sku.priceCents)} USD`;
      const restriction = unavailable(entry);
      return <View key={entry.id} onLayout={offerLayout(entry.id)}><Surface style={styles.hero}>
        <Title style={styles.heroTitle}>{catalogName(entry)}</Title>
        <Body>{benefits(entry)}</Body>
        {isStarter(entry.id) && !restriction && <Footnote>{starterRule}</Footnote>}
        <Button label="See hatch odds" variant="quiet" onPress={() => router.navigate('/hatchery')} />
        {online && restriction && <Body muted>{restriction}</Body>}
        <Button label={price} variant="secondary" accessibilityLabel={`Buy ${catalogName(entry)} for ${price}`}
          disabled={!online || !product || !!restriction || busy} onPress={() => showOffer(entry)} />
      </Surface></View>;
    })}
    {storeGroups.map(group => <Fragment key={group}>
      <Label style={styles.sectionHeading}>{group}</Label>
      {soldHere.filter(entry => entry.group === group).map(entry => {
        const { id, sku } = entry;
        const product = storefront?.products.get(id);
        const price = product?.localizedPrice ?? `${referencePrice(sku.priceCents)} USD`;
        const restriction = unavailable(entry);
        if (id === 'bs_gh_pass_999') return <View key={id} onLayout={offerLayout(id)}><Surface tone="raised" style={styles.hero}>
          <StoreArtwork tier="greenhouse" />
          <Title style={styles.heroTitle}>{catalogName(entry)}</Title>
          {greenhousePerks.map(perk => <View key={perk.icon} style={styles.perk}>
            <Icon name={perk.icon} size={20} /><Body style={styles.perkCopy}>{perk.text}</Body>
          </View>)}
          {online && restriction && <Body muted>{restriction}</Body>}
          <Button label={`Subscribe · ${price} / month`} disabled={!online || !product || !!restriction || busy}
            onPress={() => showOffer(entry)} />
          {contractAd.available && !profile.data?.contractSetComplete && <Button label="Watch ad for a contract fragment"
            variant="secondary" disabled={contractAd.status === 'showing' || contractAd.status === 'loading'}
            onPress={() => { void contractAd.show().catch(() => undefined); }} />}
          {contractAd.error && <Notice>{contractAd.error}</Notice>}
          <Footnote>{renewalCopy}</Footnote>
        </Surface></View>;
        return <View key={id} onLayout={offerLayout(id)}>
          <Surface style={styles.catalogCard}>
            <Pressable style={({ pressed }) => [styles.catalogRow, pressed && styles.pressed]}
              disabled={!online || busy} accessibilityState={{ disabled: !online || busy }}
              accessibilityRole="button" accessibilityHint="Opens purchase details"
              onPress={() => showOffer(entry)}>
              <StoreArtwork tier={id as StoreArtworkTier} />
              <View style={styles.catalogCopy}>
                <Title style={styles.merchandiseTitle}>{catalogName(entry)}</Title>
                <Body style={styles.price}>{price}</Body>
                <Body muted>{benefits(entry)}</Body>
                {online && restriction && <Footnote>{restriction}</Footnote>}
              </View>
            </Pressable>
            {id === 'bs_totem_9999' && <Footnote style={styles.monumentCopy}>{monumentCopy}</Footnote>}
          </Surface>
        </View>;
      })}
      {group === 'Guild Storm Totems' && <Footnote>{totemFootnote}</Footnote>}
    </Fragment>)}
    <Label>Purchase help</Label>
    <Button label="Restore purchases" variant="secondary" disabled={!online || busy || storefront?.adapter.availability !== 'available'}
      onPress={() => void run(async () => {
        if (!storefront) return;
        await storefront.adapter.restore();
        await refreshAccount();
        setMessage('Restore complete. Any past purchases will show up shortly.');
      })} />
    <Button label="Manage subscription" variant="quiet" onPress={() => open(Platform.OS === 'ios'
      ? 'https://apps.apple.com/account/subscriptions' : 'https://play.google.com/store/account/subscriptions')} />
    <View style={styles.links}>
      <Button label="Terms" variant="quiet" onPress={() => open(`${legalSite}/terms`)} />
      <Button label="Privacy" variant="quiet" onPress={() => open(`${legalSite}/privacy`)} />
    </View>
    <Sheet visible={!!selected} title={selected ? catalogName(selected) : 'Store'} onClose={closeOffer} onShow={() => visit.showSheet()}>
      {selected && <>
        <Body><CurrencyText>{benefits(selected)}</CurrencyText></Body>
        {selected.id === 'bs_gh_pass_999' && <>
          <Body muted>{renewalCopy}</Body>
          <View style={styles.links}>
            <Button label="Terms" variant="quiet" onPress={() => open(`${legalSite}/terms`)} />
            <Button label="Privacy" variant="quiet" onPress={() => open(`${legalSite}/privacy`)} />
          </View>
        </>}
        {isStarter(selected.id) && <Footnote>{starterRule}</Footnote>}
        {selected.id === starter.id && <Button label="No thanks" variant="quiet" onPress={() => { contextualStarter?.decline(); closeOffer(); }} />}
        {selected.id === 'bs_totem_9999' && <Body>{monumentCopy}</Body>}
        {isTotem(selected.id) && <Footnote>Every Totem gives the same limited cosmetic crafting reward. If your storm can’t be delivered after you pay, you’ll get exactly {SKU_REGISTRY[selected.id].fulfillmentFailure.dewdrops.amount.toLocaleString()} purchased Dewdrops.</Footnote>}
        {reservation?.sku === selected.id && <Notice>{reservation.sponsorshipOnly
          ? 'Your guild’s Monument is complete at Tier X. This purchase sponsors a Prismatic Storm and a dated Honor Roll engraving, with no further upgrade.'
          : 'Your storm slot is saved.'} Buy before {new Date(reservation.expiresAtMs).toLocaleTimeString()}.</Notice>}
        {message && <Notice><CurrencyText>{message}</CurrencyText></Notice>}
        {(reason || unavailable(selected)) && <Body muted>{unavailable(selected) ?? reason}</Body>}
        {selectableProductIds(selected).map((productId, index) => {
          const product = storefront?.products.get(productId);
          const price = product?.localizedPrice ?? `${referencePrice(selected.sku.priceCents)} USD`;
          const requiresReservation = isTotem(selected.id) && activeReservation?.sku !== selected.id;
          const disableReason = unavailable(selected) || !online || !product || !!submitted[productId] || isTotem(selected.id) && !!awaitingTotem;
          const purchaseLabel = selected.id === 'bs_gh_pass_999' ? `Subscribe · ${price} / month` : `Buy · ${price}`;
          return <View key={productId} style={styles.row}>
            {selected.sku.cap === 'once_per_item' && <Body>{product?.title ?? `${catalogName(selected)} · ${String(index + 1).padStart(2, '0')}`}</Body>}
            {!product && online && !reason && <Body muted>Not available in your app store.</Body>}
            <Button label={submitted[productId] ? 'Processing…' : requiresReservation ? `Reserve slot · ${price}` : purchaseLabel}
              cue={false} disabled={busy || !!disableReason} onPress={() => {
                if (requiresReservation && isTotem(selected.id)) reserve(selected.id);
                else purchase(selected, productId);
              }} />
          </View>;
        })}
      </>}
    </Sheet>
  </Screen>;
}

const styles = StyleSheet.create({
  sectionHeading: { marginTop: 14, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.trace },
  row: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.trace, gap: 6, paddingBottom: 10 },
  catalogCard: { borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace },
  catalogRow: { flexDirection: 'row', alignItems: 'center', minHeight: 96, gap: 10, padding: 12 },
  catalogCopy: { flex: 1, minWidth: 0, gap: 4 },
  merchandiseTitle: { fontSize: 22 },
  monumentCopy: { marginHorizontal: 12, marginBottom: 12, paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.trace },
  pressed: { opacity: 0.75 },
  grid: { flexDirection: 'row', gap: 8 },
  pack: { flex: 1, minWidth: 0, padding: 8, gap: 5 },
  fullPack: { padding: 12 },
  badge: { minHeight: 30, justifyContent: 'center', alignSelf: 'flex-start' },
  bonus: { flex: 1, textAlign: 'center' },
  heading: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderWidth: 1,
    borderRadius: 6, borderColor: colors.trace, backgroundColor: colors.deep },
  featured: { borderColor: colors.brass, borderWidth: StyleSheet.hairlineWidth },
  packName: { fontSize: 19, textAlign: 'center' },
  hero: { gap: 10, padding: 14 },
  heroTitle: { fontSize: 27 },
  perk: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  perkCopy: { flex: 1 },
  name: { flex: 1 },
  price: { color: colors.gold },
  links: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
