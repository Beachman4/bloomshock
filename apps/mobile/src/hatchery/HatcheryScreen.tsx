import {
  craftMythic, GACHA, hatchRoster, resolveHatch, starsForCopies, type HatchBalances, type HatchPull, type HatchState,
} from '@bloomshock/engine';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import { impactAsync, ImpactFeedbackStyle } from 'expo-haptics';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from 'react-native';
import type { CueId } from '../audio/cues';
import { hatchCue } from '../audio/events';
import { playCue } from '../audio/manager';
import { useAudioFocus, useScreenAudio } from '../audio/useAudio';
import { api, gardenStore, useGarden } from '../game/native-store';
import { decodeMe } from '../game/server-sync';
import { ApiError, ApiProtocolError, ApiUnavailableError } from '../net/api';
import { integer, member, object, text } from '../net/decode-fields';
import { definitiveStatus } from '../net/intents';
import { haptic } from '../platform/haptics';
import { storage } from '../platform/native-storage';
import { displayName } from '../renderer/species';
import { SpecimenImage } from '../renderer/SpecimenImage';
import { TrophyCloche } from '../renderer/TrophyCloche';
import { PeakShareButton } from '../share/PeakShareButton';
import { colors, fonts, space } from '../theme';
import { Badge, Body, Button, CurrencyGlyph, CurrencyText, Icon, Label, Notice, Screen, Sheet, Surface, Title } from '../ui';
import { emitMilestone } from '../ui/MilestoneBanner';
import { perchCompanion, practiceCompanions, usePerchedCompanion } from './companion';
import {
  copyCap, decodeBalances, decodeBanner, decodeCraftReceipt, decodeHatchReceipt, fundingLabel, petArt, petName, petPerk,
  practiceBanner, previewFunding, pullCounts, rarities, refundLabel, rosterVersions, type Disclosure, type HatchBanner, type PullCount,
} from './hatchery';

const demoPracticeKey = 'hatchery.practice.v1';
const emptyBalances = { tickets: 0, promo: 0, purchased: 0, dust: 0, essence: 0 };
const initialPractice: HatchState = {
  accountId: 'offline-hatch-practice', rosterVersion: 'launch', c: 0, copies: {},
  balances: { ...emptyBalances, tickets: pullCounts[1] },
};
const percentage = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 4 });

function readPractice(): HatchState {
  try {
    const data = object(JSON.parse(storage.getString(demoPracticeKey) ?? 'null'));
    const copies = Object.fromEntries(Object.entries(object(data.copies)).map(([id, count]) =>
      [member(id, hatchRoster('launch')), integer(count, 0, copyCap)]));
    const balances = decodeBalances(data.balances);
    return { ...initialPractice, c: integer(data.c, 0, GACHA.pity.guaranteeAt - 1), copies,
      balances: { ...balances, promo: 0, purchased: 0 } };
  } catch { return initialPractice; }
}

type PendingHatch =
  | { key: string; kind: 'craft'; target: string }
  | { key: string; kind: 'pull'; target: string; count: PullCount; rosterVersion: Disclosure['rosterVersion']; probTableVersion: string };

function readPending(key: string): PendingHatch | undefined {
  try {
    const data = object(JSON.parse(storage.getString(key) ?? 'null'));
    const kind = member(data.kind, ['pull', 'craft'] as const);
    const base = { key: text(data.key), target: member(data.target, hatchRoster('year1').filter(id => id.startsWith('pet_m_'))) };
    if (kind === 'craft') return { ...base, kind };
    const count = pullCounts.find(value => value === data.count);
    if (!count) return;
    return { ...base, kind, count, rosterVersion: member(data.rosterVersion, rosterVersions), probTableVersion: text(data.probTableVersion) };
  } catch { return undefined; }
}

function readStars(key: string): Record<string, number> {
  try {
    return Object.fromEntries(Object.entries(object(JSON.parse(storage.getString(key) ?? '{}'))).map(([id, stars]) =>
      [member(id, hatchRoster('year1')), integer(stars, 1, GACHA.fusionCopies.length)]));
  } catch { return {}; }
}

export function HatcheryScreen() {
  const mode = useGarden(value => value.mode);
  const accountId = useGarden(value => value.server?.accountId);
  return <Hatchery key={mode === 'demo' ? 'practice' : accountId ?? 'connecting'} offline={mode === 'demo'} accountId={accountId} />;
}

function Hatchery({ offline, accountId }: { offline: boolean; accountId: string | undefined }) {
  const router = useRouter();
  const connection = useGarden(value => value.connection);
  const profile = useGarden(value => value.server?.profile);
  const online = !offline && connection === 'online' && !!accountId;
  const queryClient = useQueryClient();
  const [practice, setPractice] = useState(readPractice);
  const [target, setTarget] = useState<string>();
  const [selector, setSelector] = useState(false);
  const [collection, setCollection] = useState(false);
  const [ratesOpen, setRatesOpen] = useState(false);
  const [fundSheet, setFundSheet] = useState<PullCount>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [results, setResults] = useState<readonly HatchPull[]>([]);
  const [revealed, setRevealed] = useState(0);
  const [reduceMotion, setReduceMotion] = useState(true);
  const [disclosureGeneration, setDisclosureGeneration] = useState(0);
  const [balanceBlocked, setBalanceBlocked] = useState(false);
  const [verifiedBalance, setVerifiedBalance] = useState<{ prior: typeof profile; balances: HatchBalances }>();
  const pendingKey = `hatchery.pending.v1:${accountId}`;
  const starsKey = `hatchery.stars.v1:${accountId}`;
  const [pending, setPending] = useState(() => offline ? undefined : readPending(pendingKey));
  const [stars, setStars] = useState(() => offline ? {} : readStars(starsKey));
  const perchAccount = offline ? practiceCompanions : accountId;
  const perched = usePerchedCompanion(perchAccount);
  const inFlight = useRef(false);
  const sound = useScreenAudio();
  const audible = useAudioFocus();
  const sounded = useRef(new Set<string>());
  const revealSound = useRef<(() => void) | undefined>(undefined);
  const revealHaptic = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const revealFocused = useRef(false);
  const pendingFanfare = useRef<{ cue: CueId; visibleAt: number }>(undefined);

  const disclosure = useQuery({
    queryKey: ['hatch-banner', accountId, disclosureGeneration, target],
    queryFn: ({ signal }) => api.request(target ? `/v1/gacha/disclosures?target=${encodeURIComponent(target)}` : '/v1/gacha/disclosures',
      decodeBanner, { signal }),
    enabled: online,
  });
  const banner: HatchBanner | undefined = offline ? practiceBanner(practice, target) : disclosure.data;
  const balances: HatchBalances = offline ? practice.balances : verifiedBalance && verifiedBalance.prior === profile
    ? verifiedBalance.balances : profile ? {
      tickets: profile.balances.hatchTickets, promo: profile.balances.promoDewdrops,
      purchased: profile.balances.purchasedDewdrops, dust: profile.balances.dust, essence: profile.balances.essence,
    } : emptyBalances;

  useEffect(() => {
    let active = true;
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    void AccessibilityInfo.isReduceMotionEnabled().then(value => { if (active) setReduceMotion(value); }).catch(() => undefined);
    return () => { active = false; subscription.remove(); };
  }, []);
  useEffect(() => {
    if (!results.length || revealed >= results.length) return;
    if (reduceMotion) { setRevealed(results.length); return; }
    const timer = setTimeout(() => setRevealed(count => count + 1), 320);
    return () => clearTimeout(timer);
  }, [results, revealed, reduceMotion]);

  useEffect(() => {
    revealFocused.current = audible;
    return () => { revealFocused.current = false; clearTimeout(revealHaptic.current); };
  }, [audible]);

  useEffect(() => {
    const next = pendingFanfare.current;
    if (!next) return;
    if (!audible) { pendingFanfare.current = undefined; return; }
    if (revealed >= next.visibleAt) {
      pendingFanfare.current = undefined;
      revealSound.current = sound([next.cue], 240);
      if (next.cue === 'hatch_fanfare') revealHaptic.current = setTimeout(() => haptic('success'), 240);
    }
  }, [audible, revealed, results, sound]);

  function updatePractice(next: HatchState) {
    storage.set(demoPracticeKey, JSON.stringify(next));
    setPractice(next);
  }

  function reveal(pulls: readonly HatchPull[], id: string, replayed = false) {
    pendingFanfare.current = undefined;
    clearTimeout(revealHaptic.current);
    if (!replayed && !sounded.current.has(id)) {
      sounded.current.add(id);
      const fanfare = hatchCue(pulls.flatMap(pull => pull.refunded ? [] : [pull.rarity]));
      if (fanfare && revealFocused.current) {
        const visibleAt = pulls.findIndex(pull => !pull.refunded &&
          (fanfare === 'hatch_fanfare' || hatchCue([pull.rarity]) === fanfare)) + 1;
        pendingFanfare.current = { cue: fanfare, visibleAt };
        sound(['hatch_crack']);
        if (fanfare === 'hatch_prismatic') {
          void impactAsync(ImpactFeedbackStyle.Heavy).catch(() => undefined);
          revealHaptic.current = setTimeout(() => { void impactAsync(ImpactFeedbackStyle.Heavy).catch(() => undefined); haptic('success'); }, 360);
        } else if (fanfare === 'hatch_mythic') {
          void impactAsync(ImpactFeedbackStyle.Heavy).catch(() => undefined);
          revealHaptic.current = setTimeout(() => haptic('success'), 400);
        } else haptic('strike');
      }
      const mythicHit = pulls.find(pull => !pull.refunded && pull.rarity === 'mythic');
      if (mythicHit && !mythicHit.refunded) {
        emitMilestone({ title: `Mythic Hatched: ${petName(mythicHit.petId)}!`, subtitle: `★${mythicHit.stars} · ${petPerk(mythicHit.petId).short}`, icon: 'hatchery', sound: false });
      }
    }
    setRevealed(reduceMotion ? pulls.length : 1);
    setResults(pulls);
  }

  function rememberStars(changes: readonly { petId: string; stars: number }[]) {
    const next = readStars(starsKey);
    for (const change of changes) next[change.petId] = Math.max(next[change.petId] ?? 0, change.stars);
    storage.set(starsKey, JSON.stringify(next));
    setStars(next);
  }

  async function refreshPaidData() {
    void queryClient.invalidateQueries({ queryKey: ['hatch-banner', accountId], refetchType: 'none' });
    setDisclosureGeneration(generation => generation + 1);
    const fresh = await api.request('/v1/me', decodeMe);
    const value = fresh.balances;
    setVerifiedBalance({ prior: profile, balances: { tickets: value.hatchTickets, promo: value.promoDewdrops,
      purchased: value.purchasedDewdrops, dust: value.dust, essence: value.essence } });
    setBalanceBlocked(false);
    void gardenStore.getState().sync();
  }

  async function submit(intent: PendingHatch) {
    if (inFlight.current || (!offline && !online)) return;
    inFlight.current = true;
    setBusy(true);
    setMessage('');
    try {
      if (offline) {
        if (intent.kind === 'craft') {
          updatePractice(craftMythic(practice, intent.target).state);
          sound(['hatch_crack', 'hatch_mythic'], 0, 320);
          setMessage(`${petName(intent.target)} crafted in practice.`);
        } else {
          const next = resolveHatch(practice, {
            accountId: practice.accountId, idempotencyKey: intent.key, target: intent.target, count: intent.count,
            probTableVersion: intent.probTableVersion, rosterVersion: intent.rosterVersion,
          }, [], Math.random);
          updatePractice(next.state);
          reveal(next.receipt.pulls, intent.key, next.replayed);
        }
      } else {
        setBalanceBlocked(true);
        storage.set(pendingKey, JSON.stringify(intent));
        setPending(intent);
        if (intent.kind === 'craft') {
          const receipt = await api.request('/v1/gacha/craft', decodeCraftReceipt, {
            method: 'POST', idempotencyKey: intent.key, body: { target: intent.target },
          });
          if (receipt.target !== intent.target) throw new ApiProtocolError();
          rememberStars([{ petId: receipt.target, stars: receipt.stars }]);
          sound(['hatch_crack', 'hatch_mythic'], 0, 320);
          setMessage(`${petName(receipt.target)} crafted · ★${receipt.stars}`);
          if (receipt.stars === GACHA.fusionCopies.length) setTarget(undefined);
        } else {
          const { key, kind, ...body } = intent;
          const receipt = await api.request('/v1/gacha/pull', decodeHatchReceipt, { method: 'POST', idempotencyKey: key, body });
          if (receipt.pulls.length !== body.count || receipt.rosterVersion !== body.rosterVersion ||
              receipt.probTableVersion !== body.probTableVersion) throw new ApiProtocolError();
          rememberStars(receipt.pulls.filter(pull => !pull.refunded));
          reveal(receipt.pulls, receipt.receiptId);
          if (receipt.target !== intent.target) setTarget(receipt.target ?? undefined);
        }
        storage.delete(pendingKey);
        setPending(undefined);
        await refreshPaidData().catch(() => setMessage('Refresh to see your new balance before you spend again.'));
      }
    } catch (error) {
      const uncertain = error instanceof ApiUnavailableError || error instanceof ApiProtocolError ||
        (error instanceof ApiError && !definitiveStatus(error.status));
      if (!offline && !uncertain) {
        storage.delete(pendingKey);
        setPending(undefined);
        void refreshPaidData().catch(() => undefined);
      }
      setMessage(uncertain ? 'Connection dropped. Tap Retry to see your result. You won’t be charged twice.'
        : error instanceof Error ? error.message : 'Couldn’t reach the Hatchery. Try again.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function refreshTarget(next?: string) {
    if (next === target) await disclosure.refetch();
    else setTarget(next);
  }

  const chosen = banner && !banner.locked ? banner.target : undefined;
  const displayedRoster = banner ? hatchRoster(banner.rosterVersion) : [];
  const canAct = (offline || online) && !busy && !pending && (offline || !!profile && !!disclosure.data &&
    !balanceBlocked && !disclosure.isFetching && !disclosure.isError);
  const totalDrops = balances.promo + balances.purchased;
  const pityPct = banner && !banner.locked ? Math.min(100, Math.round((banner.c / GACHA.pity.guaranteeAt) * 100)) : 0;

  return <Screen compact gutter={14} scrollFade>
    <View style={styles.header}>
      <View style={styles.grow}>
        <Label>Companion Conservatory</Label>
        <Title style={styles.title}>Hatchery</Title>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel="Rates and Rules" onPress={() => setRatesOpen(true)} style={styles.infoPill}>
        <Label style={styles.infoText}>ⓘ Rates & Rules</Label>
      </Pressable>
    </View>

    {/* Compact Desire-First Currency Bar (Item 31) */}
    <View style={styles.pillRow}>
      <View style={[styles.currPill, balances.tickets > 0 && styles.ticketGlow]}>
        <Text style={styles.currText}>🎟 {balances.tickets.toLocaleString()}</Text>
      </View>
      {!offline && <Pressable onPress={() => router.push('/store')} style={[styles.currPill, styles.dropPill]}>
        <Text style={styles.currText}><CurrencyGlyph kind="dewdrops" /> {totalDrops.toLocaleString()} +</Text>
      </Pressable>}
      <View style={styles.currPill}>
        <Text style={styles.currText}><CurrencyGlyph kind="essence" /> {balances.essence.toLocaleString()}</Text>
      </View>
      <View style={styles.currPill}>
        <Text style={styles.currText}><CurrencyGlyph kind="dust" /> {balances.dust.toLocaleString()}</Text>
      </View>
    </View>

    {offline && <Notice>Practice mode · {balances.tickets} free practice tickets ready to hatch.</Notice>}
    {message ? <Notice>{message}</Notice> : null}
    {!offline && disclosure.isError && <Notice tone="danger">{disclosure.error.message}
      <Body onPress={() => void disclosure.refetch()} accessibilityRole="button"> Try again</Body>
    </Notice>}
    {!banner && !disclosure.isError && <Body muted>Loading Hatchery…</Body>}
    {pending && <Button label={pending.kind === 'pull' ? `Retry ${pending.count}× ${petName(pending.target)}` : 'Retry craft'}
      disabled={!online || busy} onPress={() => void submit(pending)} />}
    {balanceBlocked && !pending && <Button label="Refresh hatchery" disabled={!online || busy}
      onPress={() => void refreshPaidData().catch(err => setMessage(err instanceof Error ? err.message : 'Couldn’t refresh.'))} />}

    {banner?.locked && <Notice>Set complete! Every Mythic companion is maxed at ★{GACHA.fusionCopies.length}.</Notice>}

    {banner && !banner.locked && <>
      {/* Hero Mythic Showcase */}
      <Surface tone="raised" style={styles.heroCard}>
        <TrophyCloche artId={petArt(banner.target)} size={132} />
        <View style={styles.grow}>
          <View style={styles.heroTop}>
            <Badge label="Mythic Target" tone="mythic" />
            <Pressable accessibilityRole="button" onPress={() => setSelector(true)} style={styles.swapChip}>
              <Label style={styles.swapLabel}>Change ▸</Label>
            </Pressable>
          </View>
          <Title style={styles.targetName} accessibilityRole="text">{petName(banner.target)}</Title>
          <View style={styles.perkChip}>
            <Icon name="star" size={13} color={colors.gold} />
            <Body style={styles.perkText}>{petPerk(banner.target).short}</Body>
          </View>
          <Body muted style={styles.tiny}>Personal Conservatory only · Disabled in Ranked Modes</Body>
        </View>
      </Surface>

      {/* Sleek Pity Progress Bar (Item 31) */}
      <Surface style={styles.pityCard}>
        <View style={styles.header}>
          <Label style={[styles.gold, styles.grow]}>Mythic Guarantee · {banner.c} / {GACHA.pity.guaranteeAt}</Label>
          <Body muted style={styles.tiny}>Next Mythic {percentage.format(banner.rarityOdds.mythic)}</Body>
        </View>
        <View style={styles.pityTrack}>
          <View style={[styles.pityFill, { width: `${Math.max(3, pityPct)}%` }]} />
        </View>
        <Body muted style={styles.tiny}>
          Guaranteed within {banner.pullsToGuarantee} pull{banner.pullsToGuarantee === 1 ? '' : 's'} · {percentage.format(banner.targetDelivery)} target delivery · Carries across seasons
        </Body>
      </Surface>

      {/* Equal-Height Hatch ×1 / Hatch ×10 CTAs with Quick-Funding Fallback (Item 31) */}
      <View style={styles.ctaRow}>
        {pullCounts.map(count => {
          const funding = previewFunding(balances, count, offline);
          const costCopy = funding.tickets === count
            ? `${count} 🎟`
            : funding.tickets > 0
              ? `${funding.tickets} 🎟 + ${(funding.promo + funding.purchased).toLocaleString()} 💧`
              : `${(count * GACHA.dewdropsPerPull).toLocaleString()} 💧`;
          const canTap = offline ? (canAct && funding.affordable) : canAct;
          return <View key={count} style={styles.ctaCol}>
            <Button fill variant={count === 10 ? 'primary' : 'secondary'} cue={false}
              disabled={!canTap}
              label={offline ? `Practice ×${count}` : `Hatch ×${count}`}
              onPress={() => {
                if (!funding.affordable) {
                  setFundSheet(count);
                  return;
                }
                void submit({
                  key: randomUUID(), kind: 'pull', target: banner.target, count,
                  probTableVersion: banner.probTableVersion, rosterVersion: banner.rosterVersion,
                });
              }} />
            <Body muted style={styles.costSub}><CurrencyText>{costCopy}</CurrencyText></Body>
          </View>;
        })}
      </View>

      {balances.essence >= banner.essence.targetCraft && (
        <Button icon="star" variant="secondary"
          label={<>Craft {petName(banner.target)} · {banner.essence.targetCraft} <CurrencyGlyph kind="essence" /></>}
          disabled={!canAct}
          onPress={() => void submit({ key: randomUUID(), kind: 'craft', target: banner.target })} />
      )}
    </>}

    {/* Collection Toggle */}
    {banner && <Button label={collection ? 'Hide Companion Collection' : `Companion Collection (${displayedRoster.length})`}
      icon="hatchery" variant="quiet" onPress={() => setCollection(value => !value)} />}
    {collection && banner && <View style={styles.collection}>
      {displayedRoster.map(id => {
        const count = practice.copies[id] ?? 0;
        const confirmed = offline ? starsForCopies(count) : id.startsWith('pet_m_') && !banner.targets.includes(id)
          ? GACHA.fusionCopies.length : stars[id];
        const rarityCode = id.split('_')[1] ?? 'c';
        const r = rarityCode === 'm' ? 'mythic' : rarityCode === 'e' ? 'epic' : rarityCode === 'r' ? 'rare' : 'common';
        return <Surface key={id} tone={confirmed ? 'raised' : 'panel'} style={[styles.companion, { borderTopColor: colors.rarity[r] }]}>
          <SpecimenImage artId={petArt(id)} size={54} />
          <Body numberOfLines={1} style={styles.petTitle}>{petName(id)}</Body>
          <Body muted numberOfLines={1} style={styles.petPerk}>{petPerk(id).short}</Body>
          <Body muted style={styles.tiny}>{offline ? `★${confirmed} · ${count}/${copyCap}` : confirmed ? `★${confirmed}` : 'Unhatched'}</Body>
          {!!confirmed && perchAccount && <Button compact label={id === perched ? 'Perched' : 'Perch'}
            variant={id === perched ? 'secondary' : 'quiet'}
            onPress={() => perchCompanion(perchAccount, id === perched ? undefined : id)} />}
        </Surface>;
      })}
    </View>}

    {/* Illustrated 2-Column Mythic Target Gallery (Item 30) */}
    <Sheet visible={selector} title="Choose Mythic Target" onClose={() => setSelector(false)} scrollCue>
      <Body muted style={styles.small}>100% of Mythic pulls deliver your selected target. Perks apply in Personal Conservatory only.</Body>
      <View style={styles.targetGrid}>
        {banner?.targets.map(id => {
          const selectedTarget = id === chosen;
          const ownedStars = offline ? starsForCopies(practice.copies[id] ?? 0) : (stars[id] ?? 0);
          return <Pressable key={id} accessibilityRole="button" accessibilityState={{ selected: selectedTarget }}
            onPress={() => { setSelector(false); void refreshTarget(id); }}
            style={[styles.targetTile, selectedTarget && styles.targetTileSelected]}>
            <SpecimenImage artId={petArt(id)} size={74} />
            <Body numberOfLines={1} style={styles.targetTileName}>{petName(id)}</Body>
            <Label style={styles.targetTilePerk}>{petPerk(id).short}</Label>
            <Body muted style={styles.tiny}>{ownedStars > 0 ? `★${ownedStars} / ★5` : '★0 → ★5'}</Body>
            {selectedTarget && <Badge label="Selected" tone="gold" />}
          </Pressable>;
        })}
      </View>
    </Sheet>

    {/* Full Apple 3.1.1 / Google Play Rates & Rules Disclosure Sheet (Item 31) */}
    <Sheet visible={ratesOpen} title="Hatchery Rates & Rules" onClose={() => setRatesOpen(false)} scrollCue>
      {!banner && (
        <Surface style={styles.pityCard}>
          {!offline && disclosure.isError ? <>
            <Notice tone="danger">{disclosure.error.message}</Notice>
            <Button compact variant="secondary" label="Retry loading rates" onPress={() => void disclosure.refetch()} />
          </> : !offline && !online ? (
            <Body muted style={styles.small}>You’re offline. Connect to load live Hatchery rates and disclosures.</Body>
          ) : (
            <Body muted style={styles.small}>Loading Hatchery rates and rules…</Body>
          )}
        </Surface>
      )}
      {banner?.locked && (
        <Surface style={styles.pityCard}>
          <Notice>Set complete! Every Mythic companion in this roster is maxed at ★{GACHA.fusionCopies.length}.</Notice>
          <Body style={styles.small}>
            Hatching is locked while all Mythic targets are at ★{GACHA.fusionCopies.length} so you can never spend tickets or Dewdrops on maxed Mythics.
          </Body>
          <Body muted style={styles.tiny}>
            Fusion copies for ★1–★{GACHA.fusionCopies.length}: {GACHA.fusionCopies.join(' / ')}. Your Hatch Tickets, Dewdrops, Essence, and Dust stay safely in your account for future rosters.
          </Body>
          <Body muted style={styles.tiny}>
            Competitive Integrity: Companion perks apply exclusively in your Personal Conservatory and are strictly disabled in Daily Storm, Botanical Championship, and Guild Conservation Cup.
          </Body>
        </Surface>
      )}
      {banner && !banner.locked && <>
        <Label style={styles.gold}>Current Pull Odds (Pull #{banner.n})</Label>
        <View style={styles.oddsGrid}>
          {rarities.map(rarity => <Surface key={rarity} tone="raised" style={styles.rarityBox}>
            <Label style={{ color: colors.rarity[rarity], fontSize: 12 }}>{displayName(rarity)}</Label>
            <Body style={styles.oddsPct}>{percentage.format(banner.rarityOdds[rarity])}</Body>
          </Surface>)}
        </View>
        <Surface style={styles.pityCard}>
          <Body style={styles.small}>Pulls since last Mythic: {banner.c} · Guaranteed within: {banner.pullsToGuarantee} · Price: <CurrencyText>{offline ? '1 practice ticket' : banner.localizedPrice}</CurrencyText>/pull</Body>
          <Body muted style={styles.tiny}>Funding order: Hatch Tickets → Bonus Dewdrops → Purchased Dewdrops.</Body>
          <Body muted style={styles.tiny}>Soft pity ramps after pull {GACHA.pity.baseThrough}, reaching 100% by pull {GACHA.pity.guaranteeAt} and carrying over across seasons.</Body>
          <Body muted style={styles.tiny}>Fusion copies for ★1–★{GACHA.fusionCopies.length}: {banner.fusionCopies.join(' / ')}. Overflow Dust: {banner.dust.common}/{banner.dust.rare}/{banner.dust.epic}. Mythic overflow: {banner.essence.overflow} Essence (craft target for {banner.essence.targetCraft}).</Body>
          <Body muted style={styles.tiny}>If you max your target mid 10-pull, remaining pulls retarget the next unfinished Mythic; once all Mythics are maxed, unused pulls refund in original tickets/Dewdrops.</Body>
          <Body muted style={styles.tiny}>Competitive Integrity: Companion perks apply exclusively in your Personal Conservatory and are strictly disabled in Daily Storm, Botanical Championship, and Guild Conservation Cup.</Body>
        </Surface>
        <Label style={styles.gold}>Item-Level Odds ({displayedRoster.length} Companions)</Label>
        <View style={styles.itemList}>
          {banner.itemOdds.map(item => <View key={item.petId} style={styles.itemOdds}>
            <View style={styles.grow}>
              <Body style={styles.small}>{petName(item.petId)}{item.petId === chosen ? ' · Target' : ''}</Body>
              <Body muted style={styles.tiny}>{displayName(item.rarity)} · {petPerk(item.petId).short}</Body>
            </View>
            <Body style={{ color: colors.rarity[item.rarity], fontSize: 14 }}>{percentage.format(item.probability)}</Body>
          </View>)}
        </View>
      </>}
    </Sheet>

    {/* Quick-Funding Sheet when short on Tickets / Dewdrops (Item 31) */}
    <Sheet visible={fundSheet !== undefined} title="Need More Hatch Funds" onClose={() => setFundSheet(undefined)}>
      {fundSheet !== undefined && <>
        <Body>
          A {fundSheet}× Hatch needs {fundSheet} Hatch Ticket{fundSheet === 1 ? '' : 's'} or {(fundSheet * GACHA.dewdropsPerPull).toLocaleString()} <CurrencyGlyph kind="dewdrops" />.
        </Body>
        <Body muted style={styles.small}>
          You have {balances.tickets} ticket{balances.tickets === 1 ? '' : 's'} and {totalDrops.toLocaleString()} <CurrencyGlyph kind="dewdrops" />.
          Earn free tickets from the 7-Day Welcome Calendar, Season Pass, and Almanac Milestone Chests — or grab the Hatchery Bundle!
        </Body>
        <Button icon="gift" label="Open Hatchery Bundle & Dewdrops" onPress={() => { setFundSheet(undefined); router.push('/store'); }} />
        <Button icon="shop" variant="secondary" label="Claim Daily Free Gift in Shop" onPress={() => { setFundSheet(undefined); router.push('/(tabs)/shop'); }} />
      </>}
    </Sheet>

    {/* Hatch Reveal Sheet */}
    <Sheet visible={results.length > 0} title={offline ? 'Practice Results' : 'Hatch Results'} sound={false}
      onClose={() => {
        pendingFanfare.current = undefined;
        revealSound.current?.();
        clearTimeout(revealHaptic.current);
        playCue('ui_close');
        setResults([]);
      }}>
      {results.slice(0, revealed).map((pull, index) => <Surface key={index} tone="raised" style={styles.resultCard}>
        {pull.refunded ? <Body><CurrencyText>{refundLabel(pull, offline) ?? 'Pull refunded'}</CurrencyText></Body> : <>
          <View style={styles.resultRow}>
            <SpecimenImage artId={petArt(pull.petId)} size={56} />
            <View style={styles.grow}>
              <Body style={{ color: colors.rarity[pull.rarity] }}>{petName(pull.petId)} · ★{pull.stars}</Body>
              <Body muted style={styles.tiny}>{petPerk(pull.petId).short}</Body>
            </View>
            {perchAccount && <Button compact variant="quiet" label={pull.petId === perched ? 'Perched' : 'Perch'}
              onPress={() => perchCompanion(perchAccount, pull.petId)} />}
          </View>
          {!offline && pull.rarity === 'mythic' && <PeakShareButton label="Share Mythic hatch"
            peak={{ kind: 'hatch', name: petName(pull.petId), artId: petArt(pull.petId), stars: pull.stars }} />}
        </>}
      </Surface>)}
      {revealed < results.length && <Button label="Reveal All" onPress={() => setRevealed(results.length)} />}
    </Sheet>
  </Screen>;
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  title: { fontSize: 32 },
  infoPill: {
    paddingHorizontal: 10, paddingVertical: 6, borderRadius: 14,
    backgroundColor: colors.deep, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.brass,
  },
  infoText: { color: colors.gold, fontSize: 12, letterSpacing: 0.5 },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  currPill: {
    paddingHorizontal: 10, paddingVertical: 5, borderRadius: 14,
    backgroundColor: colors.panel, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace,
  },
  ticketGlow: { borderColor: colors.gold, backgroundColor: colors.raised },
  dropPill: { borderColor: colors.brass },
  currText: { color: colors.text, fontFamily: fonts.label, fontSize: 13, fontVariant: ['tabular-nums'] },
  heroCard: {
    flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12,
    borderRadius: 10, borderWidth: 1, borderColor: colors.rarity.mythic,
  },
  heroTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  swapChip: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: colors.deep, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.brass },
  swapLabel: { color: colors.gold, fontSize: 11, letterSpacing: 0.5 },
  targetName: { fontSize: 24 },
  perkChip: {
    flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start',
    paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: colors.deep,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.brass, marginTop: 2,
  },
  perkText: { fontSize: 13, color: colors.gold },
  grow: { flex: 1, minWidth: 0, gap: 3 },
  pityCard: { padding: 10, gap: 6, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace },
  pityTrack: { height: 8, borderRadius: 4, backgroundColor: colors.deep, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace },
  pityFill: { height: '100%', backgroundColor: colors.rarity.mythic },
  gold: { color: colors.gold },
  ctaRow: { flexDirection: 'row', gap: space.sm },
  ctaCol: { flex: 1, gap: 4, alignItems: 'stretch' },
  costSub: { textAlign: 'center', fontSize: 12 },
  collection: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  companion: {
    width: '31%', padding: 6, borderRadius: 8, alignItems: 'center', gap: 2,
    borderWidth: StyleSheet.hairlineWidth, borderTopWidth: 2, borderColor: colors.trace,
  },
  petTitle: { fontSize: 12, textAlign: 'center' },
  petPerk: { fontSize: 10, color: colors.gold, textAlign: 'center' },
  targetGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  targetTile: {
    width: '48%', padding: 10, borderRadius: 10, alignItems: 'center', gap: 4,
    backgroundColor: colors.deep, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace,
  },
  targetTileSelected: { borderColor: colors.gold, borderWidth: 1.5, backgroundColor: colors.raised },
  targetTileName: { fontSize: 14, color: colors.text, textAlign: 'center' },
  targetTilePerk: { fontSize: 11, color: colors.gold, textAlign: 'center', letterSpacing: 0.3 },
  oddsGrid: { flexDirection: 'row', gap: 6 },
  rarityBox: { flex: 1, padding: 8, borderRadius: 6, alignItems: 'center', gap: 2 },
  oddsPct: { fontSize: 14 },
  itemList: { gap: 6 },
  itemOdds: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8,
    paddingBottom: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.trace,
  },
  resultCard: { padding: 10, gap: 6, borderRadius: 8 },
  resultRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  small: { fontSize: 14, lineHeight: 19 },
  tiny: { fontSize: 12, lineHeight: 16 },
});
