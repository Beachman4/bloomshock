import { BELL_JAR, SKU_REGISTRY, type SkuId } from '@bloomshock/engine';
import { useQuery } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { Fragment, useEffect, useRef, useState } from 'react';
import { Linking, Platform, Pressable, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { useRewardedAd } from '../ads/useRewardedAd';
import { useScreenAudio } from '../audio/useAudio';
import { revenueCatBilling } from '../billing/revenuecat';
import { useMetaRewardActions, useMetaRewards } from '../game/meta-client';
import { api, gardenStore, posthog, serverClock, useGarden } from '../game/native-store';
import { WEB_BASE_URL as legalSite } from '../links/web-url';
import { ApiError, ApiProtocolError, ApiUnavailableError } from '../net/api';
import { integer, object } from '../net/decode-fields';
import { definitiveStatus, guildReservationKey } from '../net/intents';
import { track } from '../net/track';
import { haptic } from '../platform/haptics';
import { storage } from '../platform/native-storage';
import { displayName } from '../renderer/species';
import { SpecimenImage } from '../renderer/SpecimenImage';
import { colors } from '../theme';
import { Badge, Body, Button, CurrencyGlyph, CurrencyText, Footnote, Icon, Label, Notice, Screen, Sheet, Surface, Title, type IconName } from '../ui';
import { emitMilestone } from '../ui/MilestoneBanner';
import { emitRewardBurst } from '../ui/RewardBurst';
import {
  catalog, catalogName, hatcheryBundleId, isTotem, referencePrice, selectableProductIds, starterIds, storefront as soldHere,
  type CatalogEntry,
} from './catalog';
import { decodeCommerceProfile, decodeTotemActivation, decodeTotemReservation } from './commerce';
import { EpicSelector } from './EpicSelector';
import { bestValue, bundleBonus, dewdropPacks, featuredPackId, totemFootnote } from './merchandising';
import { StoreOfferVisit } from './offer-visit';
import { SeasonPassPanel } from './SeasonPassPanel';
import { starterOffer } from './starter-offer';
import { StoreArtwork, type StoreArtworkTier } from './StoreArtwork';

const starter = catalog.find(entry => entry.id === 'bs_starter_099')!;
const seasonEntry = catalog.find(entry => entry.id === 'bs_season_1499')!;
const greenhouseEntry = catalog.find(entry => entry.id === 'bs_gh_pass_999')!;
const productIds = soldHere.flatMap(entry => selectableProductIds(entry));
const isStarter = (id: string) => starterIds.some(starterId => starterId === id);
const oneTimeOffers = soldHere.filter(entry => entry.id === 'bs_starter_299' || entry.id === hatcheryBundleId);
const totemEntries = soldHere.filter(entry => isTotem(entry.id));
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
const renewalCopy = 'Auto-renews monthly at the price shown until you cancel. Manage or cancel anytime in your app store account. Unclaimed daily Dewdrops expire; shelved trophies return safely to your Vault if a pass ends.';
const greenhousePerks: readonly { icon: IconName; text: string }[] = [
  { icon: 'dome', text: `+${greenhouse.entitlements.exhibitionRows.count} exhibition trophy shelves in your Museum.` },
  { icon: 'jar', text: `Bell Jar holds ${BELL_JAR.pass.slots} missed rare seeds for ${BELL_JAR.pass.expiryHours} hours.` },
  { icon: 'dewdrop', text: `Claim ${greenhouse.entitlements.dewdrops.amountPerDay} bonus Dewdrops every ${greenhouse.entitlements.dewdrops.claimHours} hours.` },
  { icon: 'star', text: `Storm reveals play at ${greenhouse.entitlements.appraisalAnimationSpeed}× speed, plus conservatory filters.` },
];

function benefits({ id, sku }: CatalogEntry): string {
  if (id === 'bs_gh_pass_999') return greenhousePerks.map(perk => perk.text).join(' ');
  if (id === 'bs_season_1499') return 'Unlocks all 30 Premium Season Pass tiers (including retroactive earned tiers): Mythic & Epic Seeds, Hatch Tickets, Speed-Grow, and Dewdrops.';
  if (id === 'bs_starter_099') {
    const perks = SKU_REGISTRY.bs_starter_099.entitlements;
    return `One pick-your-Epic token, ${perks.dewdrops.amount} Dewdrops that never expire and ${perks.rareSeeds.count} Rare Seeds.`;
  }
  if (id === 'bs_starter_299') {
    const perks = SKU_REGISTRY.bs_starter_299.entitlements;
    return `One pick-your-Epic token, ${perks.dewdrops.amount} Dewdrops that never expire and ${perks.hatchTickets} Hatch Tickets.`;
  }
  if (id === hatcheryBundleId) {
    const perks = SKU_REGISTRY.bs_hatch_499.entitlements;
    return `${perks.hatchTickets.count} Hatch Tickets (never expire, count toward Mythic pity) + ${perks.dewdrops.amount} Dewdrops.`;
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
  return <AccountStore key={accountId ?? 'offline'} accountId={accountId} embedded={false} />;
}

export function StoreFeaturedContent() {
  const accountId = useGarden(state => state.server?.accountId);
  return <AccountStore key={accountId ?? 'offline'} accountId={accountId} embedded />;
}

function AccountStore({ accountId, embedded }: { accountId: string | undefined; embedded: boolean }) {
  const router = useRouter();
  const navigation = useNavigation();
  const [visit] = useState(() => new StoreOfferVisit(starter.id, (event, sku_id) => track(event, { sku_id })));
  const contractAd = useRewardedAd('contract_fragment');
  const params = useLocalSearchParams<{ offer?: string }>();
  const online = useGarden(state => state.mode === 'server' && state.connection === 'online');
  const firstHarvestAtMs = useGarden(state => state.server?.firstHarvestAtMs);
  const meta = useMetaRewards();
  const metaActions = useMetaRewardActions();
  const [selected, setSelected] = useState<CatalogEntry>();
  const [reservation, setReservation] = useState(() => recoveredReservation(accountId));
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [giftBusy, setGiftBusy] = useState(false);
  const [showPassTerms, setShowPassTerms] = useState(false);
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
  const refreshTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const onlineRef = useRef(online);
  onlineRef.current = online;

  function clearRefreshTimers() {
    for (const timer of refreshTimers.current) clearTimeout(timer);
    refreshTimers.current = [];
  }

  const profile = useQuery({ queryKey: ['store-profile', accountId], enabled: online && !!accountId,
    queryFn: ({ signal }) => api.request('/v1/me', decodeCommerceProfile, { signal }) });
  const billing = useQuery({ queryKey: ['billing', accountId, online], enabled: online && !!accountId, staleTime: Infinity,
    queryFn: async () => {
      const adapter = await revenueCatBilling(accountId);
      const products = await adapter.products(productIds);
      const owned = await adapter.owned().catch(() => undefined);
      return { adapter, owned, products: new Map(products.map(product => [product.id, product])) };
    } });
  const storefront = billing.data;
  const contextualStarter = online && accountId ? starterOffer(storage, accountId, firstHarvestAtMs, serverClock.now()) : undefined;
  const reason = !online ? 'You’re offline. Connect to buy.' : billing.isPending ? 'Opening the shop…'
    : billing.isError ? 'Can’t reach the app store. Try again later.' : storefront?.adapter.reason;
  const passActive = profile.data?.greenhousePassUntilMs != null && profile.data.greenhousePassUntilMs > serverClock.now();
  const activeReservation = reservation && reservation.guildId === profile.data?.guildId && reservation.expiresAtMs > serverClock.now() ? reservation : undefined;
  const openedStarter = useRef(false);

  useEffect(() => navigation.addListener('beforeRemove', () => visit.closeStore()), [navigation, visit]);
  useEffect(() => () => visit.closeStore(), [visit]);
  useEffect(() => () => clearRefreshTimers(), []);
  useEffect(() => { if (online) setReservation(recoveredReservation(accountId)); }, [accountId, online]);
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
    else router.replace('/(tabs)/shop');
  }

  async function claimFreeDailyGift() {
    if (!online || giftBusy || meta.data.dailyGift.claimed) return;
    setGiftBusy(true);
    setMessage('');
    try {
      const res = await metaActions.claimDailyGift();
      const serverReward = res.reward;
      const fallback = meta.data.dailyGift.reward;
      const label = typeof serverReward?.label === 'string' ? serverReward.label : fallback.label;
      const promoDewdrops = typeof serverReward?.promoDewdrops === 'number' ? serverReward.promoDewdrops : fallback.promoDewdrops;
      if (!res.alreadyClaimed) {
        if (promoDewdrops) emitRewardBurst({ kind: 'dewdrops', amount: promoDewdrops, label: 'Daily Free Gift' });
        else emitRewardBurst({ kind: 'suncoins', amount: 1, label });
        emitMilestone({ title: 'Daily Free Gift Claimed!', subtitle: label, icon: 'gift', sound: false });
      }
      setMessage(`Claimed today’s gift: ${label}.`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Couldn’t claim today’s gift.');
    } finally {
      setGiftBusy(false);
    }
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
      } else setMessage(error instanceof Error ? error.message : 'Something went wrong in the shop.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function refreshAccount() {
    await Promise.all([profile.refetch(), billing.refetch(), meta.refetch(), gardenStore.getState().sync()]);
  }
  const refreshAccountRef = useRef(refreshAccount);
  refreshAccountRef.current = refreshAccount;

  function schedulePostPurchaseRefresh() {
    clearRefreshTimers();
    for (const delayMs of [1_500, 3_500, 7_000]) {
      refreshTimers.current.push(setTimeout(() => {
        if (!onlineRef.current) return;
        void refreshAccountRef.current().catch(() => undefined);
      }, delayMs));
    }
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
      clearRefreshTimers();
      api.assertDurableActions();
      if (totem && (!activeReservation || activeReservation.expiresAtMs <= serverClock.now())) throw new Error('Your storm slot ran out. Reserve it again before you buy.');
      visit.startPayment(entry.id);
      const receipt = await storefront.adapter.purchase(productId).then(result => {
        visit.finishPayment(true);
        return result;
      }, error => {
        visit.finishPayment(false);
        if (error && typeof error === 'object' && 'userCancelled' in error && error.userCancelled === true) {
          posthog.capture('purchase_cancelled', { sku_id: entry.id });
        }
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
      schedulePostPurchaseRefresh();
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
    if (entry.id === 'bs_season_1499' && meta.data.seasonPass.hasPremium) return 'Season Pass active';
    if (isTotem(entry.id) && !profile.data?.guildId) return 'Join a guild to reserve a storm slot.';
    return undefined;
  }

  const ghProduct = storefront?.products.get(greenhouseEntry.id);
  const ghPrice = ghProduct?.localizedPrice ?? `${referencePrice(greenhouseEntry.sku.priceCents)} USD`;
  const ghRestriction = unavailable(greenhouseEntry);
  const spProduct = storefront?.products.get(seasonEntry.id);
  const spPrice = spProduct?.localizedPrice ?? `${referencePrice(seasonEntry.sku.priceCents)} USD`;

  const body = <>
    {reason && <Notice>{reason} USD prices are estimates — your store confirms local currency before purchase.</Notice>}
    {message && <Notice><CurrencyText>{message}</CurrencyText></Notice>}
    <EpicSelector />

    {/* 1. DAILY FREE GIFT (Item 32) */}
    <Surface tone="raised" style={[styles.hero, styles.giftHero]}>
      <View style={styles.giftRow}>
        <View style={styles.giftIcon}><Icon name="gift" size={24} color={colors.obsidian} /></View>
        <View style={styles.catalogCopy}>
          <View style={styles.heading}>
            <Label style={styles.gold}>Daily Free Gift</Label>
            <Badge label={meta.data.dailyGift.claimed ? 'Claimed' : 'Free · 1/Day'} tone={meta.data.dailyGift.claimed ? 'emerald' : 'gold'} />
          </View>
          <Body>{meta.data.dailyGift.reward.label}</Body>
        </View>
      </View>
      <Button icon="gift"
        label={meta.data.dailyGift.claimed ? 'Come Back Tomorrow' : !online ? 'Connect to claim' : giftBusy ? 'Claiming…' : `Claim ${meta.data.dailyGift.reward.label}`}
        disabled={!online || meta.data.dailyGift.claimed || giftBusy} onPress={() => void claimFreeDailyGift()} />
      {contractAd.available && !profile.data?.contractSetComplete && (
        <Button compact icon="gift" label="Watch Ad · Bonus Contract Fragment" variant="secondary"
          disabled={contractAd.status === 'showing' || contractAd.status === 'loading'}
          onPress={() => { void contractAd.show().catch(() => undefined); }} />
      )}
    </Surface>

    {/* 2. ILLUSTRATED STARTER CRATE & HATCHERY BUNDLE (Item 32) */}
    <Label style={styles.sectionHeading}>Featured Bundles</Label>
    {contextualStarter?.visible && !unavailable(starter) && <View onLayout={offerLayout(starter.id)}>
      <Surface tone="raised" style={[styles.hero, styles.featured]}>
        <View style={styles.bundleRow}>
          <SpecimenImage artId="stormvein_orchid" size={68} />
          <View style={styles.catalogCopy}>
            <Badge label="Welcome Offer" tone="gold" />
            <Title style={styles.heroTitle}>{catalogName(starter)}</Title>
            <Body style={styles.small}>{benefits(starter)}</Body>
          </View>
        </View>
        <Button label={`View Offer · ${storefront?.products.get(starter.id)?.localizedPrice ?? referencePrice(starter.sku.priceCents)}`}
          disabled={busy} onPress={() => showOffer(starter)} />
      </Surface>
    </View>}

    {oneTimeOffers.map(entry => {
      const product = storefront?.products.get(entry.id);
      const price = product?.localizedPrice ?? `${referencePrice(entry.sku.priceCents)} USD`;
      const restriction = unavailable(entry);
      const art = entry.id === hatcheryBundleId ? 'luna_moth' : 'starfruit_titan';
      return <View key={entry.id} onLayout={offerLayout(entry.id)}>
        <Surface tone="raised" style={styles.hero}>
          <View style={styles.bundleRow}>
            <SpecimenImage artId={art} size={68} />
            <View style={styles.catalogCopy}>
              <Title style={styles.merchandiseTitle}>{catalogName(entry)}</Title>
              <Body style={styles.small}>{benefits(entry)}</Body>
            </View>
          </View>
          {online && restriction && <Body muted style={styles.small}>{restriction}</Body>}
          <View style={styles.bundleActions}>
            <Button fill compact label={price} variant="primary" accessibilityLabel={`Buy ${catalogName(entry)} for ${price}`}
              disabled={!online || !!restriction || busy} onPress={() => showOffer(entry)} />
            <Button compact label="ⓘ Hatch odds" variant="quiet" onPress={() => router.navigate('/(tabs)/hatchery')} />
          </View>
        </Surface>
      </View>;
    })}

    {/* 3. GREENHOUSE PASS & 30-TIER SEASON PASS (Items 32 & 33) */}
    <Label style={styles.sectionHeading}>Passes</Label>
    {passActive && <Button label={<>Claim {greenhouse.entitlements.dewdrops.amountPerDay} daily bonus <CurrencyGlyph kind="dewdrops" /></>} variant="secondary"
      disabled={!online || busy} onPress={() => void run(async () => {
        const amount = await api.request('/v1/commerce/greenhouse-pass/claim', raw => integer(object(raw).promoDewdrops), { method: 'POST' });
        emitRewardBurst({ kind: 'dewdrops', amount, label: 'Greenhouse Pass' });
        setMessage(`${amount.toLocaleString()} bonus 💧 claimed.`);
        await refreshAccount();
      })} />}

    <View onLayout={offerLayout(greenhouseEntry.id)}>
      <Surface tone="raised" style={styles.hero}>
        <StoreArtwork tier="greenhouse" />
        <View style={styles.heading}>
          <Title style={styles.heroTitle}>{catalogName(greenhouseEntry)}</Title>
          <Badge label="VIP Perks" tone="gold" />
        </View>
        {greenhousePerks.map(perk => <View key={perk.icon} style={styles.perk}>
          <Icon name={perk.icon} size={18} color={colors.gold} /><Body style={styles.perkCopy}>{perk.text}</Body>
        </View>)}
        {online && ghRestriction && <Body muted>{ghRestriction}</Body>}
        <Button label={`Subscribe · ${ghPrice} / month`} disabled={!online || !!ghRestriction || busy}
          onPress={() => showOffer(greenhouseEntry)} />
        <Button compact variant="quiet" label={showPassTerms ? 'Hide renewal & vault details' : 'ⓘ Renewal & Vault details'}
          onPress={() => setShowPassTerms(v => !v)} />
        {showPassTerms && <Footnote>{renewalCopy}</Footnote>}
      </Surface>
    </View>

    <View onLayout={offerLayout(seasonEntry.id)}>
      <SeasonPassPanel priceLabel={spPrice}
        canPurchase={online && !unavailable(seasonEntry) && !busy}
        onPurchase={() => showOffer(seasonEntry)} />
    </View>

    {/* 4. GUILD STORM TOTEMS & PERMANENT MONUMENT (Item 32) */}
    <Label style={styles.sectionHeading}>Guild Storm Totems</Label>
    {awaitingTotem && <Button label="Check my storm" variant="secondary" disabled={!online || busy}
      onPress={() => void run(async () => { await checkTotem(awaitingTotem); await refreshAccount(); })} />}
    {totemEntries.map(entry => {
      const { id, sku } = entry;
      const product = storefront?.products.get(id);
      const price = product?.localizedPrice ?? `${referencePrice(sku.priceCents)} USD`;
      const restriction = unavailable(entry);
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
              <Body muted style={styles.small}>{benefits(entry)}</Body>
              {online && restriction && <Footnote>{restriction}</Footnote>}
            </View>
          </Pressable>
          {id === 'bs_totem_9999' && <Footnote style={styles.monumentCopy}>{monumentCopy}</Footnote>}
        </Surface>
      </View>;
    })}
    <Footnote>{totemFootnote}</Footnote>

    {/* 5. DEWDROP PACKS AT THE BOTTOM (Item 32) */}
    <Label style={styles.sectionHeading}>Dewdrop Packs</Label>
    <Body muted style={styles.small}>Purchased Dewdrops never expire. Bonus % compares against the smallest pack.</Body>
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
          <Footnote style={styles.bonus}>{bonus > 0 ? `+${bonus}% extra` : 'Standard pack'}</Footnote>
          <Button compact variant={badge ? 'primary' : 'secondary'} label={price}
            accessibilityLabel={`Buy ${catalogName(entry)} for ${price}`} disabled={!online || busy}
            onPress={() => showOffer(entry)} />
        </Surface>;
      })}
    </View>)}

    <Label style={styles.sectionHeading}>Purchase Help</Label>
    <View style={styles.links}>
      <Button fill compact label="Restore purchases" variant="secondary" disabled={!online || busy || storefront?.adapter.availability !== 'available'}
        onPress={() => void run(async () => {
          if (!storefront) return;
          posthog.capture('restore_purchases_tapped');
          clearRefreshTimers();
          await storefront.adapter.restore();
          await refreshAccount();
          schedulePostPurchaseRefresh();
          setMessage('Restore complete. Any past purchases will show up shortly.');
        })} />
      <Button fill compact label="Subscriptions" variant="quiet" onPress={() => open(Platform.OS === 'ios'
        ? 'https://apps.apple.com/account/subscriptions' : 'https://play.google.com/store/account/subscriptions')} />
    </View>
    <View style={styles.links}>
      <Button compact label="Terms" variant="quiet" onPress={() => open(`${legalSite}/terms`)} />
      <Button compact label="Privacy" variant="quiet" onPress={() => open(`${legalSite}/privacy`)} />
    </View>

    <Sheet visible={!!selected} title={selected ? catalogName(selected) : 'Shop'} onClose={closeOffer} onShow={() => visit.showSheet()}>
      {selected && <>
        <Body><CurrencyText>{benefits(selected)}</CurrencyText></Body>
        {selected.id === 'bs_gh_pass_999' && <>
          <Body muted>{renewalCopy}</Body>
          <View style={styles.links}>
            <Button compact label="Terms" variant="quiet" onPress={() => open(`${legalSite}/terms`)} />
            <Button compact label="Privacy" variant="quiet" onPress={() => open(`${legalSite}/privacy`)} />
          </View>
        </>}
        {isStarter(selected.id) && <Footnote>{starterRule}</Footnote>}
        {selected.id === starter.id && <Button label="No thanks" variant="quiet" onPress={() => { contextualStarter?.decline(); closeOffer(); }} />}
        {selected.id === 'bs_totem_9999' && <Body>{monumentCopy}</Body>}
        {isTotem(selected.id) && <Footnote>Every Totem gives the same limited cosmetic crafting reward. If your storm can’t be delivered after you pay, you’ll get exactly {SKU_REGISTRY[selected.id].fulfillmentFailure.dewdrops.amount.toLocaleString()} purchased Dewdrops.</Footnote>}
        {activeReservation?.sku === selected.id && <Notice>{activeReservation.sponsorshipOnly
          ? 'Your guild’s Monument is complete at Tier X. This purchase sponsors a Prismatic Storm and a dated Honor Roll engraving, with no further upgrade.'
          : 'Your storm slot is saved.'} Buy before {new Date(activeReservation.expiresAtMs).toLocaleTimeString()}.</Notice>}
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
  </>;

  if (embedded) return <Fragment>{body}</Fragment>;

  return <Screen compact gutter={16} scrollFade scrollProps={{
    onLayout: event => visit.viewport(event.nativeEvent.layout.height),
    onScroll: event => visit.viewport(event.nativeEvent.layoutMeasurement.height, event.nativeEvent.contentOffset.y),
  }} pinnedHeader={<View style={styles.heading}>
      <Title style={styles.name}>Shop</Title>
      <Pressable accessibilityRole="button" accessibilityLabel="Close shop"
        style={({ pressed }) => [styles.close, pressed && styles.pressed]} onPress={closeStore}>
        <Icon name="close" />
      </Pressable>
    </View>}>
    {profile.data && <Body>{profile.data.purchased.toLocaleString()} purchased <CurrencyGlyph kind="dewdrops" /> · {profile.data.promo.toLocaleString()} bonus <CurrencyGlyph kind="dewdrops" /></Body>}
    {body}
  </Screen>;
}

const styles = StyleSheet.create({
  sectionHeading: { marginTop: 12, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.trace },
  row: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.trace, gap: 6, paddingBottom: 10 },
  giftHero: { borderColor: colors.gold, borderWidth: 1.5 },
  giftRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  giftIcon: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.gold, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  bundleRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  bundleActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  catalogCard: { borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace, borderRadius: 8 },
  catalogRow: { flexDirection: 'row', alignItems: 'center', minHeight: 92, gap: 10, padding: 12 },
  catalogCopy: { flex: 1, minWidth: 0, gap: 3 },
  merchandiseTitle: { fontSize: 21 },
  monumentCopy: { marginHorizontal: 12, marginBottom: 12, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.trace },
  pressed: { opacity: 0.75 },
  grid: { flexDirection: 'row', gap: 8 },
  pack: { flex: 1, minWidth: 0, padding: 8, gap: 5, borderRadius: 8 },
  fullPack: { padding: 12 },
  badge: { minHeight: 28, justifyContent: 'center', alignSelf: 'flex-start' },
  bonus: { flex: 1, textAlign: 'center' },
  heading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 6, borderColor: colors.trace, backgroundColor: colors.deep },
  featured: { borderColor: colors.brass, borderWidth: 1 },
  packName: { fontSize: 18, textAlign: 'center' },
  hero: { gap: 8, padding: 12, borderRadius: 10 },
  heroTitle: { fontSize: 25 },
  gold: { color: colors.gold },
  small: { fontSize: 14, lineHeight: 19 },
  perk: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  perkCopy: { flex: 1, fontSize: 14, lineHeight: 19 },
  name: { flex: 1 },
  price: { color: colors.gold },
  links: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
