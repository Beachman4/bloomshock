import {
  craftMythic, GACHA, hatchRoster, resolveHatch, starsForCopies, type HatchBalances, type HatchPull, type HatchState,
} from '@bloomshock/engine';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import { impactAsync, ImpactFeedbackStyle } from 'expo-haptics';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, StyleSheet, View } from 'react-native';
import type { CueId } from '../audio/cues';
import { hatchCue } from '../audio/events';
import { playCue } from '../audio/manager';
import { useAudioFocus, useScreenAudio } from '../audio/useAudio';
import { api, gardenStore, useGarden } from '../game/native-store';
import { ApiError, ApiProtocolError, ApiUnavailableError } from '../net/api';
import { definitiveStatus } from '../net/intents';
import { decodeMe } from '../game/server-sync';
import { integer, member, object, text } from '../net/decode-fields';
import { haptic } from '../platform/haptics';
import { storage } from '../platform/native-storage';
import { SpecimenImage } from '../renderer/SpecimenImage';
import { TrophyCloche } from '../renderer/TrophyCloche';
import { displayName } from '../renderer/species';
import { colors } from '../theme';
import { Body, Button, CurrencyGlyph, CurrencyText, Label, Notice, Screen, Sheet, Surface, Title } from '../ui';
import { perchCompanion, practiceCompanions, usePerchedCompanion } from './companion';
import { PeakShareButton } from '../share/PeakShareButton';
import {
  copyCap, decodeBalances, decodeBanner, decodeCraftReceipt, decodeHatchReceipt, fundingLabel, petArt, petName,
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
  const connection = useGarden(value => value.connection);
  const profile = useGarden(value => value.server?.profile);
  const online = !offline && connection === 'online' && !!accountId;
  const queryClient = useQueryClient();
  const [practice, setPractice] = useState(readPractice);
  const [target, setTarget] = useState<string>();
  const [selector, setSelector] = useState(false);
  const [collection, setCollection] = useState(false);
  const [showItemOdds, setShowItemOdds] = useState(false);
  const [showRules, setShowRules] = useState(false);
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
    return () => {
      revealFocused.current = false;
      clearTimeout(revealHaptic.current);
    };
  }, [audible]);

  useEffect(() => {
    const next = pendingFanfare.current;
    if (!next) return;
    if (!audible) { pendingFanfare.current = undefined; return; }
    if (revealed >= next.visibleAt) {
      pendingFanfare.current = undefined;
      revealSound.current = sound([next.cue], 240);
      if (next.cue === 'hatch_fanfare') {
        revealHaptic.current = setTimeout(() => haptic('success'), 240);
      }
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
          revealHaptic.current = setTimeout(() => {
            void impactAsync(ImpactFeedbackStyle.Heavy).catch(() => undefined);
            haptic('success');
          }, 360);
        } else if (fanfare === 'hatch_mythic') {
          void impactAsync(ImpactFeedbackStyle.Heavy).catch(() => undefined);
          revealHaptic.current = setTimeout(() => haptic('success'), 400);
        } else haptic('strike');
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
  return <Screen compact gutter={16} scrollFade statusBarScrim>
    <Title>Hatchery</Title>
    {offline && <Notice>Practice mode. Tickets, pets and Mythic progress here stay offline.</Notice>}
    {message ? <Notice>{message}</Notice> : null}
    {!offline && disclosure.isError && <Notice tone="danger">{disclosure.error.message}
      <Body onPress={() => void disclosure.refetch()} accessibilityRole="button"> Try again</Body>
    </Notice>}
    {!banner && !disclosure.isError && <Body muted>Loading hatch odds…</Body>}
    {pending && <Button label={pending.kind === 'pull' ? `Retry ${pending.count}× ${petName(pending.target)}` : 'Retry craft'}
      disabled={!online || busy} onPress={() => void submit(pending)} />}
    {balanceBlocked && !pending && <Button label="Refresh hatchery" disabled={!online || busy}
      onPress={() => void refreshPaidData().catch(error => setMessage(error instanceof Error ? error.message : 'Couldn’t refresh. Try again.'))} />}
    <View style={styles.stats}>
      <Body>{balances.tickets.toLocaleString()} {offline ? 'practice tickets' : 'hatch tickets'}</Body>
      {!offline && <Body>{balances.promo.toLocaleString()} bonus <CurrencyGlyph kind="dewdrops" /> · {balances.purchased.toLocaleString()} purchased <CurrencyGlyph kind="dewdrops" /></Body>}
      <Body><CurrencyGlyph kind="dust" /> {balances.dust.toLocaleString()} Dust · <CurrencyGlyph kind="essence" /> {balances.essence.toLocaleString()} Essence</Body>
    </View>
    {banner?.locked && <Notice>Set complete! Every Mythic here is maxed at ★{GACHA.fusionCopies.length}.</Notice>}
    {banner && !banner.locked && <>
      <Surface tone="raised" style={styles.target}>
        <TrophyCloche artId={petArt(banner.target)} size={120} />
        <View style={styles.grow}>
          <Label>Mythic target</Label>
          <Title style={styles.targetName} accessibilityRole="text">{petName(banner.target)}</Title>
          <Body muted>{percentage.format(banner.targetDelivery)} of Mythic pulls are this pet</Body>
        </View>
      </Surface>
      <Button label="Choose Mythic target" variant="secondary" disabled={!canAct} onPress={() => setSelector(true)} />
      <View style={styles.oddsLedger}>
        <Label>Next pull odds</Label>
        <View style={styles.oddsRow}>{rarities.map(rarity => <View key={rarity} style={styles.rarity}>
          <Body>{displayName(rarity)}</Body>
          <Body style={{ color: colors.rarity[rarity] }}>{percentage.format(banner.rarityOdds[rarity])}</Body>
        </View>)}</View>
        <Body muted>Pulls since last Mythic: {banner.c} · Next pull: #{banner.n} · Mythic guaranteed within: {banner.pullsToGuarantee}</Body>
        {!offline && <Body><CurrencyText>{banner.localizedPrice}</CurrencyText> per pull</Body>}
      </View>
      <View style={styles.oddsRow}>
      {pullCounts.map(count => {
        const funding = previewFunding(balances, count, offline);
        return <View key={count} style={styles.cost}>
          <Body><CurrencyText>{fundingLabel(funding, offline)}</CurrencyText>{funding.affordable ? '' : ' · not enough'}</Body>
          <Button label={offline ? `Practice ${count === 1 ? '1 pull' : '10 pulls'}` : `Hatch ${count === 1 ? '1 companion' : '10 companions'}`}
            compact cue={false} disabled={!canAct || !funding.affordable}
            onPress={() => void submit({ key: randomUUID(), kind: 'pull', target: banner.target, count,
              probTableVersion: banner.probTableVersion, rosterVersion: banner.rosterVersion })} />
        </View>;
      })}
      </View>
      <Button compact label={showItemOdds ? 'Hide odds' : 'Odds for each companion'} variant="secondary"
        onPress={() => setShowItemOdds(value => !value)} />
      {showItemOdds && <View style={styles.oddsLedger}>{banner.itemOdds.map(item => <View key={item.petId} style={styles.itemOdds}>
        <View style={styles.itemName}>
          <Body>{petName(item.petId)}{item.petId === chosen ? ' · Target' : ''}</Body>
          <Body muted>{displayName(item.rarity)}</Body>
        </View>
        <Body style={{ color: colors.rarity[item.rarity] }}>{percentage.format(item.probability)}</Body>
      </View>)}<Body muted>{displayedRoster.length} companions in this set</Body></View>}
      <Button compact label={showRules ? 'Hide rules' : 'How hatching works'} variant="quiet"
        onPress={() => setShowRules(value => !value)} />
      {showRules && <View style={styles.oddsLedger}>
      <Label>How it works</Label>
      <Body><CurrencyText>{offline ? 'Each practice pull costs 1 practice ticket.' : `${banner.localizedPrice} per pull. Hatch tickets go first, then bonus Dewdrops, then purchased Dewdrops.`}</CurrencyText></Body>
      <Body muted>After {GACHA.pity.baseThrough} pulls without a Mythic, your Mythic odds rise with every pull, even inside a ten-pull. Getting a Mythic resets the count. Your count carries over to new seasons and new companions.</Body>
      <Body muted>Copies needed for ★1–★{GACHA.fusionCopies.length}: {banner.fusionCopies.join(' / ')}. Extra copies of a maxed Common, Rare or Epic give {banner.dust.common} / {banner.dust.rare} / {banner.dust.epic} <CurrencyGlyph kind="dust" />, spent only on cosmetic furniture.</Body>
      <Body muted>Extra copies of a maxed Mythic give {banner.essence.overflow} <CurrencyGlyph kind="essence" />. Spend {banner.essence.targetCraft} <CurrencyGlyph kind="essence" /> to craft the Mythic you picked.</Body>
      <Body muted>If you max your target partway through a ten-pull, the first unfinished Mythic in the collection becomes your new target. Once every Mythic is maxed, hatching closes and unused pulls are refunded as the same tickets or Dewdrops you spent.</Body>
      <Button label={<>Craft {petName(banner.target)} · {banner.essence.targetCraft} <CurrencyGlyph kind="essence" /></>} variant="secondary"
        disabled={!canAct || balances.essence < banner.essence.targetCraft}
        onPress={() => void submit({ key: randomUUID(), kind: 'craft', target: banner.target })} />
      </View>}
    </>}
    {banner && <Button label={collection ? 'Hide collection' : 'Open collection'} variant="quiet" onPress={() => setCollection(value => !value)} />}
    {collection && banner && <>
      <Label>Companion collection</Label>
      <Body muted>Pick one to sit on your garden arch. It’s only for looks.</Body>
      {!offline && <Body muted>Shows stars from hatches on this device, plus Mythics you’ve maxed.</Body>}
      <View style={styles.collection}>
        {displayedRoster.map(id => {
          const count = practice.copies[id] ?? 0;
          const confirmed = offline ? starsForCopies(count) : id.startsWith('pet_m_') && !banner.targets.includes(id)
            ? GACHA.fusionCopies.length : stars[id];
          return <View style={styles.companion} key={id}>
            <SpecimenImage artId={petArt(id)} size={58} />
            <Body>{petName(id)}</Body>
            <Body muted>{offline ? `★${confirmed} · ${count}/${copyCap}` : confirmed ? `★${confirmed}` : 'Not hatched here'}</Body>
            {!!confirmed && perchAccount && <Button compact label={id === perched ? 'On the arch' : 'Perch'} variant={id === perched ? 'secondary' : 'quiet'}
              accessibilityLabel={id === perched ? `Take ${petName(id)} off the arch` : `Perch ${petName(id)} on the arch`}
              onPress={() => perchCompanion(perchAccount, id === perched ? undefined : id)} />}
          </View>;
        })}
      </View>
    </>}
    <Sheet visible={selector} title="Mythic target" onClose={() => setSelector(false)}>
      {banner?.targets.map(id => <Button key={id} label={`${petName(id)}${id === chosen ? ' · selected' : ''}`}
        variant={id === chosen ? 'secondary' : 'quiet'} onPress={() => { setSelector(false); void refreshTarget(id); }} />)}
    </Sheet>
    <Sheet visible={results.length > 0} title={offline ? 'Practice results' : 'Hatch results'} sound={false}
      onClose={() => {
        pendingFanfare.current = undefined;
        revealSound.current?.();
        clearTimeout(revealHaptic.current);
        playCue('ui_close');
        setResults([]);
      }}>
      {results.slice(0, revealed).map((pull, index) => <View style={styles.result} key={index}>
        {pull.refunded ? <Body><CurrencyText>{refundLabel(pull, offline) ?? 'Pull refunded'}</CurrencyText></Body> : <>
          <View style={styles.resultRow}>
            <SpecimenImage artId={petArt(pull.petId)} size={56} />
            <Body style={styles.grow}>{petName(pull.petId)} · ★{pull.stars}</Body>
          </View>
          {!offline && pull.rarity === 'mythic' && <PeakShareButton label="Share Mythic hatch"
            peak={{ kind: 'hatch', name: petName(pull.petId), artId: petArt(pull.petId), stars: pull.stars }} />}
        </>}
      </View>)}
      {revealed < results.length && <Button label="Reveal all" onPress={() => setRevealed(results.length)} />}
    </Sheet>
  </Screen>;
}

const styles = StyleSheet.create({
  stats: { borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.trace, paddingVertical: 12, gap: 4 },
  target: { flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: colors.panel, padding: 8 },
  targetName: { fontSize: 25 },
  grow: { flex: 1 },
  oddsLedger: { gap: 6, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.trace, backgroundColor: colors.panel,
    paddingHorizontal: 12 },
  oddsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  rarity: { flexGrow: 1, minWidth: '21%', alignItems: 'center' },
  itemName: { flex: 1 },
  itemOdds: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 },
  cost: { flex: 1, gap: 6, justifyContent: 'space-between' },
  collection: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  companion: { width: '30%', alignItems: 'center', borderBottomColor: colors.trace, borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: 8 },
  result: { gap: 8 },
  resultRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});
