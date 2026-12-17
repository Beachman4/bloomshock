import { BELL_JAR, SKU_REGISTRY, type SkuId } from '@bloomshock/engine';
import { useQuery } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Linking, Platform, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { revenueCatBilling } from '../billing/revenuecat';
import { api, gardenStore, serverClock, useGarden } from '../game/native-store';
import { ApiError, ApiProtocolError, ApiUnavailableError } from '../net/api';
import { definitiveStatus, guildReservationKey } from '../net/intents';
import { integer, object } from '../net/decode-fields';
import { displayName } from '../renderer/species';
import { colors } from '../theme';
import { Badge, Body, Button, CurrencyGlyph, CurrencyText, Label, Notice, Countdown, Icon, Screen, Sheet, Surface, Title, type IconName } from '../ui';
import { catalog, catalogGroups, catalogName, isTotem, referencePrice, selectableProductIds, type CatalogEntry } from './catalog';
import { decodeCommerceProfile, decodeTotemActivation, decodeTotemReservation, seasonPassOfferEligible } from './commerce';
import { starterOffer } from './starter-offer';
import { storage } from '../platform/native-storage';

import { useRewardedAd } from '../ads/useRewardedAd';
import { bestValue, bundleBonus, dewdropPacks, mostPopularPackId } from './merchandising';
import { StoreArtwork } from './StoreArtwork';

const legalSite = 'https://bloomshock.the9grounds.com';
const starter = catalog.find(entry => entry.id === 'bs_starter_099')!;
const productIds = catalog.filter(entry => entry.group !== 'Contextual offers' || entry.id === starter.id)
  .flatMap(entry => selectableProductIds(entry));
const greenhouse = SKU_REGISTRY.bs_gh_pass_999;
const season = SKU_REGISTRY.bs_season_1499;
const monument = SKU_REGISTRY.bs_totem_9999.monument;
type Reservation = ReturnType<typeof decodeTotemReservation>;

function recoveredReservation(accountId: string | undefined) {
  if (!accountId) return;
  try { return decodeTotemReservation(JSON.parse(storage.getString(guildReservationKey(accountId)) ?? 'null')); }
  catch { return; }
}

const renewalCopy = `Auto-renews every ${greenhouse.renewalDays} days at the displayed subscription price until cancelled. Manage renewal or cancel through your app store.`;
const greenhousePerks: readonly { icon: IconName; text: string }[] = [
  { icon: 'dome', text: `${greenhouse.entitlements.exhibitionRows.count} display-only Exhibition Rows. No extra growing beds. Shelved trophies return to the Vault if the pass lapses.` },
  { icon: 'jar', text: `${BELL_JAR.pass.slots} Bell Jar slots for ${BELL_JAR.pass.expiryHours} hours each.` },
  { icon: 'dewdrop', text: `Claim ${greenhouse.entitlements.dewdrops.amountPerDay} promo Dewdrops every ${greenhouse.entitlements.dewdrops.claimHours} hours. Unclaimed amounts expire.` },
  { icon: 'star', text: `${greenhouse.entitlements.appraisalAnimationSpeed}x appraisal animation and cosmetic filters.` },
];

function benefits({ id, sku }: CatalogEntry): string {
  if (id === 'bs_gh_pass_999') return greenhousePerks.map(perk => perk.text).join(' ');
  if (id === 'bs_season_1499') {
    const perks = season.entitlements;
    return `${perks.trackTiers}-tier premium track · ${perks.dewdrops.amount} promo 💧 · ${perks.hatchTickets} hatch tickets · exclusive architecture and seasonal skins. Earned unclaimed rewards arrive in your mailbox at reset for ${season.rollover.mailboxDays} days.`;
  }
  if (id === 'bs_starter_099') {
    const perks = SKU_REGISTRY.bs_starter_099.entitlements;
    return `One Epic Selector Token, ${perks.dewdrops.amount} Purchased Dewdrops and ${perks.rareSeeds.count} Rare Seeds.`;
  }
  if (isTotem(id)) {
    const item = SKU_REGISTRY[id];
    return `${item.entitlements.durationMinutes} min ${displayName(item.entitlements.weather)} · ${displayName(item.entitlements.cosmetic)} · same bounded cosmetic crafting reward as other Totems. If fulfillment fails after payment, you receive exactly ${item.fulfillmentFailure.dewdrops.amount.toLocaleString()} purchased 💧.`;
  }
  if (sku.cap === 'once_per_item') return `${sku.entitlements.itemCount} permanent designs · one purchase per item · restorable`;
  return 'Purchased Dewdrops never expire.';
}

export function StoreScreen() {
  const accountId = useGarden(state => state.server?.accountId);
  return <AccountStore key={accountId ?? 'offline'} accountId={accountId} />;
}

function AccountStore({ accountId }: { accountId: string | undefined }) {
  const { fontScale } = useWindowDimensions();
  const router = useRouter();
  const contractAd = useRewardedAd('contract_fragment');
  const now = useGarden(state => state.nowMs);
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
  const reserveKeys = useRef(new Map<SkuId, string>());
  const profile = useQuery({ queryKey: ['store-profile', accountId], enabled: online && !!accountId,
    queryFn: ({ signal }) => api.request('/v1/me', decodeCommerceProfile, { signal }) });
  const billing = useQuery({ queryKey: ['billing', accountId, online], enabled: online && !!accountId, staleTime: Infinity,
    queryFn: async () => {
      const adapter = await revenueCatBilling(accountId);
      const products = await adapter.products(productIds);
      return { adapter, products: new Map(products.map(product => [product.id, product])) };
    } });
  const storefront = billing.data;
  const contextualStarter = online && accountId ? starterOffer(storage, accountId, firstHarvestAtMs, serverClock.now()) : undefined;
  const reason = !online ? 'Store purchases require a server connection.' : billing.isPending ? 'Checking store availability…'
    : billing.isError ? 'The app store could not be reached.' : storefront?.adapter.reason;
  const passActive = profile.data?.greenhousePassUntilMs != null && profile.data.greenhousePassUntilMs > serverClock.now();
  const activeReservation = reservation && reservation.guildId === profile.data?.guildId && reservation.expiresAtMs > serverClock.now() ? reservation : undefined;
  const openedStarter = useRef(false);
  useEffect(() => {
    if (online) setReservation(recoveredReservation(accountId));
  }, [accountId, online]);
  useEffect(() => {
    if (params.offer !== 'starter' || !contextualStarter?.visible || openedStarter.current) return;
    openedStarter.current = true;
    setSelected(starter);
  }, [params.offer, contextualStarter?.visible]);

  async function run(work: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage('');
    try { await work(); }
    catch (error) {
      if (error && typeof error === 'object' && 'userCancelled' in error && error.userCancelled === true) {
        setMessage('Purchase cancelled.');
      } else setMessage(error instanceof Error ? error.message : 'The store could not complete that request.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function refreshAccount() {
    await Promise.all([profile.refetch(), gardenStore.getState().sync()]);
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
            result.expiresAtMs <= serverClock.now()) throw new ApiProtocolError('The guild storm reservation is no longer active.');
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
      setAwaitingTotem(undefined);
      setReservation(undefined);
      setSelected(undefined);
      setMessage(result.status === 'fallback' ? `Bloomshock confirmed ${result.purchased.toLocaleString()} purchased 💧.` : 'Bloomshock confirmed the guild storm.');
    } catch (error) {
      if (!(error instanceof ApiUnavailableError) && !(error instanceof ApiError && [404, 409].includes(error.status))) throw error;
      setMessage('The app store returned a transaction. Bloomshock is still checking guild storm fulfillment.');
    }
  }

  function purchase(entry: CatalogEntry, productId: string) {
    if (!online || !storefront?.products.has(productId)) return;
    const totem = isTotem(entry.id);
    if (totem && (awaitingTotem || activeReservation?.sku !== entry.id)) return;
    if (unavailable(entry)) return;
    void run(async () => {
      api.assertDurableActions();
      if (totem && (!activeReservation || activeReservation.expiresAtMs <= serverClock.now())) throw new Error('Reserve the guild storm slot again before paying.');
      const receipt = await storefront.adapter.purchase(productId);
      if (totem && activeReservation) {
        const payment = { reservation: activeReservation, transactionId: receipt.transactionId };
        setAwaitingTotem(payment);
        await checkTotem(payment);
      } else {
        if (entry.id === starter.id) contextualStarter?.purchase();
        if (entry.sku.cap !== 'repeatable') setSubmitted(value => ({ ...value, [productId]: true }));
        setSelected(undefined);
        setMessage('The app store returned a transaction. Bloomshock will apply purchases after server confirmation.');
      }
      await refreshAccount();
    });
  }

  function open(url: string) {
    void Linking.openURL(url).catch(() => setMessage('Could not open the link.'));
  }

  function unavailable(entry: CatalogEntry) {
    if (entry.id === 'bs_season_1499') {
      if (profile.data?.seasonPassId) return 'Season Pass active';
      if (!seasonPassOfferEligible(profile.data, now)) return 'This Season Pass is unavailable.';
    }
    if (entry.group === 'Contextual offers' && (entry.id !== starter.id || !contextualStarter?.visible)) return 'This offer is unavailable.';
    if (entry.id === 'bs_gh_pass_999' && passActive) return 'Greenhouse Pass active';
    if (entry.id === 'bs_gh_pass_999' && !profile.data?.contractSetComplete) return 'Complete a daily contract set to unlock.';
    if (isTotem(entry.id) && !profile.data?.guildId) return 'Join a guild to reserve a storm slot.';
    return undefined;
  }

  return <Screen compact gutter={16}>
    <View style={styles.heading}>
      <Title style={styles.name}>Store</Title>
      <Pressable accessibilityRole="button" accessibilityLabel="Close" style={styles.close}
        onPress={() => router.canGoBack() ? router.back() : router.replace('/shop')}>
        <Icon name="close" />
      </Pressable>
    </View>
    {profile.data && <Body>{profile.data.purchased.toLocaleString()} purchased <CurrencyGlyph kind="dewdrops" /> · {profile.data.promo.toLocaleString()} promo <CurrencyGlyph kind="dewdrops" /></Body>}
    {reason && <Notice>{reason} Prices marked USD are reference prices.</Notice>}
    {message && <Notice><CurrencyText>{message}</CurrencyText></Notice>}
    {contextualStarter?.visible && <View style={styles.section}>
      <Label>{catalogName(starter)}</Label>
      <Body>{benefits(starter)}</Body>
      <Button label="View Starter offer" variant="secondary" disabled={busy} onPress={() => setSelected(starter)} />
    </View>}
    {passActive && <Button label={<>Claim {greenhouse.entitlements.dewdrops.amountPerDay} promo <CurrencyGlyph kind="dewdrops" /></>} variant="secondary"
      disabled={!online || busy} onPress={() => void run(async () => {
        const amount = await api.request('/v1/commerce/greenhouse-pass/claim', raw => integer(object(raw).promoDewdrops), { method: 'POST' });
        setMessage(`Bloomshock confirmed ${amount.toLocaleString()} promo 💧.`);
        await refreshAccount();
      })} />}
    {awaitingTotem && <Button label="Check guild storm fulfillment" variant="secondary" disabled={!online || busy}
      onPress={() => void run(async () => { await checkTotem(awaitingTotem); await refreshAccount(); })} />}
    <Label>Dewdrops</Label>
    <Body muted>Purchased Dewdrops never expire. Bundle value uses USD reference prices.</Body>
    <View style={styles.grid}>
      {dewdropPacks.map((pack, tier) => {
        const { entry } = pack;
        const product = storefront?.products.get(entry.id);
        const price = product?.localizedPrice ?? `${referencePrice(pack.priceCents)} USD`;
        const fullWidth = pack === dewdropPacks.at(-1);
        const badge = pack === bestValue ? 'Best Value' : entry.id === mostPopularPackId ? 'Most Popular' : undefined;
        const bonus = bundleBonus(pack);
        return <Surface key={entry.id} tone={badge ? 'raised' : 'panel'} style={[styles.pack, fullWidth && styles.fullPack, badge && styles.featured]}>
          <View style={styles.badge}>{badge && <Badge label={badge} />}</View>
          <StoreArtwork tier={tier} large={fullWidth} />
          <View style={[styles.packTitleSlot, { minHeight: (fullWidth ? 24 : 46) * fontScale }]}>
            <Body style={styles.packName}>{catalogName(entry)}</Body>
          </View>
          <Body muted style={styles.bonus}>{bonus > 0 ? `+${bonus}% per dollar` : 'Base pack'}</Body>
          <Button compact variant={badge ? 'primary' : 'secondary'} label={price}
            accessibilityLabel={`Buy ${catalogName(entry)} for ${price}`} disabled={!online || !product || busy}
            onPress={() => { setSelected(entry); setMessage(''); }} />
        </Surface>;
      })}
    </View>
    {catalogGroups.filter(group => group !== 'Contextual offers' && group !== 'Dewdrops').map(group => <View key={group} style={styles.section}>
      <Label>{group}</Label>
      {catalog.filter(entry => entry.group === group).map(entry => {
        const { id, sku } = entry;
        const product = storefront?.products.get(id);
        const price = product?.localizedPrice ?? `${referencePrice(sku.priceCents)} USD`;
        const restriction = unavailable(entry);
        if (id === 'bs_gh_pass_999') return <Surface key={id} tone="raised" style={styles.hero}>
          <StoreArtwork tier="greenhouse" />
          <Title style={styles.heroTitle}>{catalogName(entry)}</Title>
          {greenhousePerks.map(perk => <View key={perk.icon} style={styles.perk}>
            <Icon name={perk.icon} size={20} /><Body style={styles.perkCopy}>{perk.text}</Body>
          </View>)}
          {online && restriction && <Body muted>{restriction}</Body>}
          <Button label={`Subscribe · ${price} / month`} disabled={!online || !product || !!restriction || busy}
            onPress={() => { setSelected(entry); setMessage(''); }} />
          {contractAd.available && !profile.data?.contractSetComplete && <Button label="Watch ad for a contract fragment"
            variant="secondary" disabled={contractAd.status === 'showing' || contractAd.status === 'loading'}
            onPress={() => { void contractAd.show().catch(() => undefined); }} />}
          {contractAd.error && <Notice>{contractAd.error}</Notice>}
          <Body muted>{renewalCopy}</Body>
        </Surface>;
        if (id === 'bs_season_1499') return <Surface key={id} style={styles.hero}>
          <View style={styles.perk}><Icon name="star" /><Title style={styles.heroTitle}>{catalogName(entry)}</Title></View>
          <Body><CurrencyText>{benefits(entry)}</CurrencyText></Body>
          {profile.data?.seasonEndMs != null && profile.data.seasonEndMs > now &&
            <Countdown endsAtMs={profile.data.seasonEndMs} nowMs={now} label="Season ends in" />}
          {profile.data?.freeTrackTier != null && <Body muted>Free track tier {profile.data.freeTrackTier} · Unlocks at tier {season.trigger.freeTier}</Body>}
          {online && restriction && <Body muted>{restriction}</Body>}
          <Button label={`View Season Pass · ${price}`} variant="secondary" disabled={!online || !product || !!restriction || busy}
            onPress={() => { setSelected(entry); setMessage(''); }} />
        </Surface>;
        return <Pressable key={id} style={({ pressed }) => [styles.catalogRow, pressed && styles.pressed]}
          disabled={!online || busy} accessibilityState={{ disabled: !online || busy }}
          accessibilityRole="button" accessibilityHint="Opens purchase details"
          onPress={() => { setSelected(entry); setMessage(''); }}>
          <View style={styles.rowTitle}><Body style={styles.name}>{catalogName(entry)}</Body>
            <Body style={styles.price}>{price}</Body>
          </View>
          <Body muted><CurrencyText>{benefits(entry)}</CurrencyText></Body>
          {online && restriction && <Body muted>{restriction}</Body>}
        </Pressable>;
      })}
    </View>)}
    <Label>Purchase support</Label>
    <Button label="Restore purchases" variant="secondary" disabled={!online || busy || storefront?.adapter.availability !== 'available'}
      onPress={() => void run(async () => {
        if (!storefront) return;
        await storefront.adapter.restore();
        await refreshAccount();
        setMessage('Store restore requested. Bloomshock applies entitlements from server confirmation.');
      })} />
    <Button label="Manage subscription" variant="quiet" onPress={() => open(Platform.OS === 'ios'
      ? 'https://apps.apple.com/account/subscriptions' : 'https://play.google.com/store/account/subscriptions')} />
    <View style={styles.links}>
      <Button label="Terms" variant="quiet" onPress={() => open(`${legalSite}/terms`)} />
      <Button label="Privacy" variant="quiet" onPress={() => open(`${legalSite}/privacy`)} />
    </View>
    <Sheet visible={!!selected} title={selected ? catalogName(selected) : 'Store'} onClose={() => setSelected(undefined)}>
      {selected && <>
        <Body><CurrencyText>{benefits(selected)}</CurrencyText></Body>
        {selected.id === 'bs_gh_pass_999' && <Body muted>{renewalCopy}</Body>}
        {selected.id === 'bs_season_1499' && <Body muted>Requires free tier {season.trigger.freeTier}. {profile.data?.seasonEndMs == null
          ? 'The current season end date is unavailable.' : `Season ends ${new Date(profile.data.seasonEndMs).toLocaleString()}.`}</Body>}
        {selected.id === starter.id && <Button label="Decline offer" variant="quiet" onPress={() => { contextualStarter?.decline(); setSelected(undefined); }} />}
        {selected.id === 'bs_totem_9999' && <Body>Prismatic sponsorship upgrades the permanent monument through Tier X. At Tier X, a repeated sponsorship adds a dated Honor Roll engraving and leaves the tier at {monument.maxTier}.</Body>}
        {reservation?.sku === selected.id && <Notice>{reservation.sponsorshipOnly
          ? 'Your guild is at Tier X. This reservation sponsors a Prismatic Storm and a dated Honor Roll engraving.'
          : 'Guild storm slot reserved before payment.'} Expires at {new Date(reservation.expiresAtMs).toLocaleTimeString()}.</Notice>}
        {message && <Notice><CurrencyText>{message}</CurrencyText></Notice>}
        {(reason || unavailable(selected)) && <Body muted>{unavailable(selected) ?? reason}</Body>}
        {selectableProductIds(selected).map((productId, index) => {
          const product = storefront?.products.get(productId);
          const price = product?.localizedPrice ?? `${referencePrice(selected.sku.priceCents)} USD`;
          const requiresReservation = isTotem(selected.id) && activeReservation?.sku !== selected.id;
          const disableReason = unavailable(selected) || !online || !product || !!submitted[productId] || isTotem(selected.id) && !!awaitingTotem;
          return <View key={productId} style={styles.row}>
            {selected.sku.cap === 'once_per_item' && <Body>{product?.title ?? `${catalogName(selected)} · ${String(index + 1).padStart(2, '0')}`}</Body>}
            {!product && online && !reason && <Body muted>This product is unavailable in your store.</Body>}
            <Button label={submitted[productId] ? 'Awaiting server confirmation' : requiresReservation ? `Reserve slot · ${price}` : `Buy · ${price}`}
              disabled={busy || !!disableReason} onPress={() => {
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
  section: { gap: 10 },
  row: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.trace, gap: 6, paddingBottom: 10 },
  catalogRow: { minHeight: 48, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.trace,
    gap: 6, paddingVertical: 8, justifyContent: 'center' },
  pressed: { backgroundColor: colors.panel },
  rowTitle: { flexDirection: 'row', alignItems: 'baseline', gap: 12 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 8 },
  pack: { width: '49%', padding: 8, gap: 5 },
  fullPack: { width: '100%' },
  badge: { minHeight: 30, justifyContent: 'center', alignSelf: 'flex-start' },
  bonus: { flex: 1, textAlign: 'center' },
  heading: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderWidth: 1,
    borderRadius: 6, borderColor: colors.trace, backgroundColor: colors.deep },
  featured: { borderColor: colors.brass, borderWidth: StyleSheet.hairlineWidth },
  packTitleSlot: { justifyContent: 'center' },
  packName: { color: colors.text, fontSize: 19, lineHeight: 23, textAlign: 'center' },
  hero: { gap: 10, padding: 14 },
  heroTitle: { fontSize: 27 },
  perk: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  perkCopy: { flex: 1 },
  name: { flex: 1 },
  price: { color: colors.copper },
  links: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
