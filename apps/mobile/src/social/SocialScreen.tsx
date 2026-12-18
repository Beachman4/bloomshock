import { AUCTION } from '@bloomshock/engine';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Platform, Share, StyleSheet, TextInput, View, type TextInputProps } from 'react-native';
import { GuildCup } from '../competition/Competition';
import { randomBotanicalHandle } from '../game/meta-client';
import { api, gardenStore, useGarden } from '../game/native-store';
import { WEB_BASE_URL } from '../links/web-url';
import { ApiError, ApiProtocolError, ApiUnavailableError, type ApiPath } from '../net/api';
import { integer, object, text } from '../net/decode-fields';
import { storage } from '../platform/native-storage';
import { displayName } from '../renderer/species';
import { SpecimenImage, speciesArtId } from '../renderer/SpecimenImage';
import { TrophyCloche } from '../renderer/TrophyCloche';
import { suncoin } from '../shop/exchange';
import { colors, fonts, space } from '../theme';
import { Badge, Body, Button, Countdown, CurrencyGlyph, CurrencyText, Icon, Label, Notice, NpcName, OddsRow, Screen, SegmentedTabs, Sheet, Surface, Title } from '../ui';
import { emitMilestone } from '../ui/MilestoneBanner';
import { GeneBadge } from '../ui/GeneBadge';
import { ProvenanceCard } from '../ui/ProvenanceCard';
import {
  auctionBrowsePath, auctionGeneFilters, decodeAuction, decodeAuctionBrowse, decodeNeighbors, decodePublicAuction, decodeReferral,
  decodeSocialProfile, eligibility, hourMs, listingFee, parseSuncoins, roofBreakerLabel, type AuctionGeneFilter, type AuctionView,
  type SocialProfile,
} from './social';
import { isReportableHandle, PlayerSafetySheet, SafetyIconButton } from './PlayerSafetySheet';
import { decodeDomeCache, mergeTrophyEvents, speciesRarity, type DomeTrophy } from './trophies';

const sections = [
  { key: 'Guilds', label: 'Guilds', icon: 'guild' },
  { key: 'Auctions', label: 'Auctions', icon: 'auction' },
  { key: 'Invite', label: 'Invite', icon: 'invite' },
] as const;
type Pane = typeof sections[number]['key'];
const handlePattern = /^[A-Za-z0-9_]{3,20}$/;

type MemberAction = 'row/create' | 'row/join' | 'row/leave' | 'guild/create' | 'guild/join' | 'guild/leave';
type Task = () => Promise<void>;

const showcaseAuctions = [
  { id: 'showcase-1', speciesId: 'sp_mythic_01', rarity: 'mythic' as const, name: 'Eclipse Starfruit', appraisal: 482_400, price: 2_850, seller: '[NPC] Collector House' },
  { id: 'showcase-2', speciesId: 'sp_epic_01', rarity: 'epic' as const, name: 'Conducted Red Maw', appraisal: 148_900, price: 960, seller: '[NPC] Curator Vane' },
  { id: 'showcase-3', speciesId: 'sp_rare_01', rarity: 'rare' as const, name: 'Glasswort Orchid', appraisal: 64_250, price: 420, seller: '[NPC] Baroness Mara' },
] as const;

const rowUnlockMs = 2 * 24 * hourMs;

const inviteRewards: Readonly<Record<number, string>> = {
  1: 'Bound Seed Pack',
  3: 'Exclusive Companion Skin',
  5: 'Conservatory Crest',
};

function Field({ style, ...props }: TextInputProps) {
  return <TextInput placeholderTextColor={colors.muted} style={[styles.input, style]} {...props} />;
}

export function SocialScreen() {
  const accountId = useGarden(state => state.server?.accountId);
  const offline = useGarden(state => state.mode === 'demo');
  return <Social key={accountId ?? (offline ? 'offline' : 'connecting')} offline={offline} accountId={accountId} />;
}

function Social({ offline, accountId }: { offline: boolean; accountId: string | undefined }) {
  const router = useRouter();
  const online = useGarden(state => state.mode === 'server' && state.connection === 'online');
  const now = useGarden(state => state.nowMs);
  const snapshot = useGarden(state => state.server?.snapshot);
  const wallet = useGarden(state => state.server?.snapshot.suncoins ?? 0);
  const queryClient = useQueryClient();
  const [pane, setPane] = useState<Pane>('Guilds');
  const [cupOpen, setCupOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [unlockDetails, setUnlockDetails] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [handle, setHandle] = useState(() => randomBotanicalHandle());
  const [handlePrompt, setHandlePrompt] = useState(false);
  const [groupInput, setGroupInput] = useState('');
  const [groupAction, setGroupAction] = useState<MemberAction>();
  const [auctionId, setAuctionId] = useState<string>();
  const [geneFilter, setGeneFilter] = useState<AuctionGeneFilter>('all');
  const [maxBid, setMaxBid] = useState('');
  const [listingOpen, setListingOpen] = useState(false);
  const [trophyId, setTrophyId] = useState('');
  const [reserve, setReserve] = useState('');
  const [duration, setDuration] = useState<number>(AUCTION.minHours);
  const [safetyHandle, setSafetyHandle] = useState<string | null>(null);
  const trophiesKey = `social.trophy-receipts.v1:${accountId}`;
  const [confirmedTrophies, setConfirmedTrophies] = useState<DomeTrophy[]>(() => {
    if (offline) return [];
    try { return decodeDomeCache(JSON.parse(storage.getString(trophiesKey) ?? '[]')); }
    catch { return []; }
  });
  const inFlight = useRef(false);
  const nextSocialAction = useRef<Task | undefined>(undefined);
  const auctionKeys = useRef(new Map<string, string>());
  const modalHandoff = useRef<(() => void) | undefined>(undefined);
  const handoffTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => {
    if (handoffTimer.current) clearTimeout(handoffTimer.current);
  }, []);

  function flushModalHandoff() {
    if (handoffTimer.current) {
      clearTimeout(handoffTimer.current);
      handoffTimer.current = undefined;
    }
    const next = modalHandoff.current;
    modalHandoff.current = undefined;
    next?.();
  }

  function scheduleAfterDismiss(next: () => void) {
    modalHandoff.current = next;
    if (handoffTimer.current) clearTimeout(handoffTimer.current);
    handoffTimer.current = setTimeout(flushModalHandoff, Platform.OS === 'ios' ? 350 : 180);
  }

  function openSafety(targetHandle: string) {
    const clean = targetHandle.trim().replace(/^@+/, '');
    if (groupAction || listingOpen || auctionId || rulesOpen || handlePrompt) {
      setGroupAction(undefined);
      setListingOpen(false);
      setAuctionId(undefined);
      setRulesOpen(false);
      setHandlePrompt(false);
      scheduleAfterDismiss(() => setSafetyHandle(clean));
    } else {
      setSafetyHandle(clean);
    }
  }

  const profileKey = ['social-profile', accountId] as const;
  const auctionsKey = ['social-auctions', accountId] as const;
  const nemesisKey = ['social-nemesis', accountId] as const;
  const profile = useQuery({ queryKey: profileKey, enabled: online && !!accountId,
    queryFn: ({ signal }) => api.request('/v1/me', decodeSocialProfile, { signal }) });
  const auctions = useQuery({ queryKey: [...auctionsKey, geneFilter], enabled: online && pane === 'Auctions',
    queryFn: ({ signal }) => api.request(auctionBrowsePath(geneFilter), decodeAuctionBrowse, { signal }) });
  const neighbors = useQuery({ queryKey: ['social-neighbors', accountId], enabled: online && pane === 'Guilds',
    queryFn: ({ signal }) => api.request('/v1/social/neighbors', decodeNeighbors, { signal }) });
  const listing = useQuery({ queryKey: ['auction-detail', accountId, auctionId], enabled: online && !!auctionId,
    queryFn: ({ signal }) => api.request(`/v1/auction/${encodeURIComponent(auctionId ?? '')}`, decodePublicAuction, { signal }) });
  const referral = useQuery({ queryKey: ['social-referrals', accountId], enabled: online && pane === 'Invite',
    queryFn: ({ signal }) => api.request('/v1/referral/progress', decodeReferral, { signal }) });
  const nemesis = useQuery({ queryKey: nemesisKey, enabled: online && pane === 'Guilds',
    queryFn: ({ signal }) => api.request('/v1/raid/targets', raw => {
      const data = object(raw).weeklyNemesis;
      if (data === null) return null;
      const entry = object(data);
      return { handle: entry.handle === null ? null : text(entry.handle), week: integer(entry.week) };
    }, { signal }) });

  const me = profile.data;
  const rowLocked = !!me && !me.rowId && !me.guestAccess && now < me.createdAtMs + rowUnlockMs;
  const rows = me ? eligibility(me, now) : [];
  const metCount = rows.filter(row => row.current >= row.target).length;
  const auctionEnabled = online && rows.length > 0 && metCount === rows.length;
  const currentAuction = listing.data ?? auctions.data?.find(entry => entry.id === auctionId);
  const numericReserve = parseSuncoins(reserve);
  const fee = numericReserve === undefined ? undefined : listingFee(numericReserve);
  const numericBid = parseSuncoins(maxBid);

  useEffect(() => {
    if (offline || !accountId || !snapshot) return;
    const next = mergeTrophyEvents(confirmedTrophies, snapshot.events, snapshot.garden.plants);
    const encoded = JSON.stringify(next);
    if (encoded === JSON.stringify(confirmedTrophies)) return;
    storage.set(trophiesKey, encoded);
    setConfirmedTrophies(next);
  }, [offline, accountId, snapshot, trophiesKey, confirmedTrophies]);

  async function run(work: Task) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage('');
    try { await work(); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'That didn’t work. Try again.'); }
    finally { inFlight.current = false; setBusy(false); }
  }

  function withHandle(action: Task) {
    if (!online || busy || !me) return;
    if (me.handle) { void run(action); return; }
    nextSocialAction.current = action;
    setHandle(prior => prior.trim() ? prior : randomBotanicalHandle());
    if (groupAction || listingOpen || auctionId || rulesOpen || safetyHandle) {
      setGroupAction(undefined);
      setListingOpen(false);
      setAuctionId(undefined);
      setRulesOpen(false);
      setSafetyHandle(null);
      scheduleAfterDismiss(() => setHandlePrompt(true));
    } else {
      setHandlePrompt(true);
    }
  }

  function saveHandle() {
    const normalized = handle.trim();
    if (!handlePattern.test(normalized)) return;
    void run(async () => {
      const result = await api.request('/v1/profile/handle', value => text(object(value).handle), { method: 'POST', body: { handle: normalized } });
      queryClient.setQueryData<SocialProfile>(profileKey, previous => previous ? { ...previous, handle: result } : undefined);
      await profile.refetch();
      void gardenStore.getState().sync();
      const action = nextSocialAction.current;
      nextSocialAction.current = undefined;
      setHandlePrompt(false);
      if (action) scheduleAfterDismiss(() => { void run(action); });
    });
  }

  function postMembership(action: MemberAction, body?: object) {
    withHandle(async () => {
      const key = action.startsWith('row/') ? 'rowId' : 'guildId';
      const membership = await api.request(`/v1/${action}`, value => {
        const id = object(value)[key];
        return id === null ? null : text(id);
      }, { method: 'POST', ...(body ? { body } : {}) });
      setGroupAction(undefined);
      setGroupInput('');
      setMessage(membership === null ? 'Membership updated.' : 'Welcome aboard!');
      if (membership !== null) {
        emitMilestone({ title: action.startsWith('guild/') ? 'Guild Joined!' : 'Seated in a Conservatory Row!', subtitle: 'Shared weather, rivals, and Conservation Cup unlocked', icon: 'guild' });
      }
      await Promise.all([profile.refetch(), nemesis.refetch()]);
    });
  }

  async function auctionAction(path: ApiPath, body: object) {
    const fingerprint = JSON.stringify([path, body]);
    const key = auctionKeys.current.get(fingerprint) ?? randomUUID();
    auctionKeys.current.set(fingerprint, key);
    try {
      const result = await api.request(path, decodeAuction, { method: 'POST', body, idempotencyKey: key });
      auctionKeys.current.delete(fingerprint);
      return result;
    } catch (error) {
      if (!(error instanceof ApiUnavailableError) && !(error instanceof ApiProtocolError) &&
          (!(error instanceof ApiError) || error.status < 500)) auctionKeys.current.delete(fingerprint);
      throw error;
    }
  }

  if (cupOpen) {
    return <GuildCup guildId={me?.guildId} onGuilds={() => setCupOpen(false)}
      navigation={<Button compact variant="quiet" icon="back" label="Back to Guilds" onPress={() => setCupOpen(false)} />} />;
  }

  let content: ReactNode = null;

  if (pane === 'Guilds') {
    content = <>
      {/* Hero 1-Tap Row Auto-Match Card (Item 36) */}
      <Surface tone="raised" style={[styles.card, !me?.rowId && styles.heroCard]}>
        <View style={styles.rowBetween}>
          <View style={styles.iconRow}>
            <View style={styles.crest}><Icon name="garden" size={20} color={colors.gold} /></View>
            <View style={styles.fill}>
              <Label style={styles.gold}>Conservatory Row</Label>
              <Body muted style={styles.small}>
                {me?.rowId ? `Seated in Row ${me.rowId.slice(0, 8)}…` : `${AUCTION.row.minPlayers}–${AUCTION.row.maxPlayers} gardeners sharing storms & rivals`}
              </Body>
            </View>
          </View>
          <Badge label={me?.rowId ? 'Seated' : rowLocked ? 'Unlocks Day 2' : 'Open'} tone={me?.rowId ? 'emerald' : rowLocked ? 'neutral' : 'gold'} />
        </View>
        {me?.rowId ? (
          <Button compact label="Leave Row" variant="quiet" disabled={!online || busy} onPress={() => postMembership('row/leave')} />
        ) : <>
          {rowLocked && <Body muted style={styles.small}>
            Conservatory Rows unlock on Day 2 (48 hours after joining), or right away with a friend’s invite.
          </Body>}
          <Button icon="guild" label="Join an Active Row (1 Tap)" disabled={!online || !me || busy || rowLocked}
            onPress={() => postMembership('row/join', {})} />
          <View style={styles.panes}>
            <Button fill compact label="Create Row" variant="secondary" disabled={!online || !me || busy || rowLocked}
              onPress={() => postMembership('row/create')} />
            <Button fill compact label="Join by ID" variant="quiet" disabled={!online || !me || busy || rowLocked}
              onPress={() => { setGroupInput(''); setGroupAction('row/join'); }} />
          </View>
        </>}
      </Surface>

      {/* Guild Conservatory & Monument Card (Item 36) */}
      <Surface tone="raised" style={styles.card}>
        <View style={styles.rowBetween}>
          <View style={styles.iconRow}>
            <View style={styles.crest}><Icon name="guild" size={20} color={colors.gold} /></View>
            <View style={styles.fill}>
              <Label style={styles.gold}>Guild Conservatory</Label>
              <Body muted style={styles.small}>
                {me?.guildId ? `Guild ${me.guildId.slice(0, 8)}… · Storm Totems & Monument active`
                  : `${AUCTION.guild.minPlayers}–${AUCTION.guild.maxPlayers} gardeners sharing Storm Totems & Monument`}
              </Body>
            </View>
          </View>
          <Badge label={me?.guildId ? 'Member' : 'Join Row First'} tone={me?.guildId ? 'emerald' : 'neutral'} />
        </View>
        <View style={styles.panes}>
          {me?.guildId ? (
            <Button compact label="Leave Guild" variant="quiet" disabled={!online || busy} onPress={() => postMembership('guild/leave')} />
          ) : <>
            <Button fill compact label="Create Guild" variant="secondary" disabled={!online || !me?.rowId || busy}
              onPress={() => { setGroupInput(''); setGroupAction('guild/create'); }} />
            <Button fill compact label="Join Guild" variant="quiet" disabled={!online || !me?.rowId || busy}
              onPress={() => { setGroupInput(''); setGroupAction('guild/join'); }} />
          </>}
        </View>
        <Surface style={styles.monumentCard}>
          <View style={styles.rowBetween}>
            <Label style={[styles.gold, styles.fill]}>Guild Monument · Tier I → X</Label>
            <Badge label="Permanent" tone="brass" />
          </View>
          <Body muted style={styles.small}>
            Activate Guild Storm Totems to raise your Guild’s permanent Monument and engrave sponsors onto the Honor Roll.
          </Body>
          <Button compact variant="quiet" icon="star" label="View Storm Totems in Shop" onPress={() => router.push('/store')} />
        </Surface>
      </Surface>

      {/* Inline Guild Conservation Cup Card (Item 10 & 36 — zero nested segmented tabs!) */}
      <Surface tone="raised" style={styles.card}>
        <View style={styles.rowBetween}>
          <View style={styles.iconRow}>
            <View style={styles.crest}><Icon name="trophy" size={20} color={colors.gold} /></View>
            <View style={styles.fill}>
              <Label style={styles.gold}>Guild Conservation Cup</Label>
              <Body muted style={styles.small}>3 daily skill runs · Equal tray & storms · Zero-P2W guild leaderboard.</Body>
            </View>
          </View>
        </View>
        <Button compact variant="secondary" icon="trophy" label="Enter Conservation Cup" onPress={() => setCupOpen(true)} />
      </Surface>

      {/* Row & Guild neighbors with Roof-Breaker badges */}
      {!!neighbors.data?.neighbors.length && <Surface style={styles.card}>
        <View style={styles.rowBetween}>
          <Label>Row & Guild Gardeners</Label>
          {neighbors.data.roofBreakerBucket && <Badge label={roofBreakerLabel(neighbors.data.roofBreakerBucket)} tone="gold" />}
        </View>
        {neighbors.data.neighbors.map(entry => <View key={entry.group + entry.handle} style={styles.rowBetween}>
          <Body numberOfLines={1} style={[styles.small, styles.fill]}>
            {/^\[NPC\]/i.test(entry.handle) ? entry.handle : '@' + entry.handle}{entry.self ? ' (you)' : ''} · {entry.group === 'row' ? 'Row' : 'Guild'}
          </Body>
          {entry.roofBreakerBucket && <View style={[styles.roofBadge, entry.roofBreakerBucket === 'kg250' && styles.roofBadgeBig]}>
            <Label style={styles.roofText}>{roofBreakerLabel(entry.roofBreakerBucket)}</Label>
          </View>}
          {!entry.self && isReportableHandle(entry.handle, me?.handle) &&
            <SafetyIconButton handle={entry.handle} onPress={openSafety} />}
        </View>)}
        <Body muted style={styles.tiny}>Roof-Breakers are growing a 50 kg+ or 250 kg+ specimen that’s bursting their glasshouse.</Body>
      </Surface>}

      {/* Weekly Nemesis Spotlight */}
      <Surface style={styles.card}>
        <View style={styles.rowBetween}>
          <Label>Weekly Nemesis</Label>
          <Button compact variant="quiet" icon="bolt" label="Open Raids" onPress={() => router.push('/raid/targets')} />
        </View>
        {nemesis.data?.handle
          ? (/^\[NPC\]/i.test(nemesis.data.handle) ? <NpcName name={nemesis.data.handle} />
            : <View style={styles.rowBetween}>
                <Body style={styles.fill}>{nemesis.data.handle.startsWith('@') ? nemesis.data.handle : '@' + nemesis.data.handle}</Body>
                {isReportableHandle(nemesis.data.handle, me?.handle) &&
                  <SafetyIconButton handle={nemesis.data.handle} onPress={openSafety} />}
              </View>)
          : <Body muted style={styles.small}>{offline ? 'Go online to see your Weekly Nemesis.' : 'Finding your rival…'}</Body>}
      </Surface>
    </>;
  }

  if (pane === 'Auctions') {
    const liveListings = auctions.data ?? [];
    content = <>
      <View style={styles.rowBetween}>
        <Label style={styles.gold}>Cloche Trophy Auctions</Label>
        <Button compact variant="quiet" label="ⓘ Rules" onPress={() => setRulesOpen(true)} />
      </View>

      {online && <Button label="List a Trophy for Auction" variant="secondary" disabled={!auctionEnabled || busy}
        onPress={() => { setTrophyId(''); setReserve(''); setDuration(AUCTION.minHours); setListingOpen(true); }} />}

      {online && <View style={styles.panes} accessibilityRole="tablist">
        {auctionGeneFilters.map(filter => <Button key={filter.key} compact label={filter.label}
          variant={geneFilter === filter.key ? 'primary' : 'quiet'} onPress={() => setGeneFilter(filter.key)} />)}
      </View>}
      {online && geneFilter !== 'all' && auctions.isSuccess && !auctions.data.length &&
        <Body muted style={styles.small}>No {geneFilter === 'ghost' ? 'Ghost' : 'Half-Moon'} specimens are on the block right now.</Body>}

      {/* Live Listings */}
      {online && auctions.isError && <Notice>{auctions.error.message}</Notice>}
      {liveListings.map(entry => {
        const art = speciesArtId(entry.trophy.speciesId, speciesRarity(entry.trophy.speciesId));
        return <Surface key={entry.id} tone="raised" style={styles.card}>
          <View style={styles.iconRow}>
            <TrophyCloche artId={art} size={74} lit gene={entry.trophy.gene} genePattern={entry.trophy.genePattern}
              rarity={speciesRarity(entry.trophy.speciesId)} />
            <View style={styles.fill}>
              <Body>{displayName(art)}</Body>
              <GeneBadge gene={entry.trophy.gene} compact />
              <Body muted style={styles.small}>
                <CurrencyGlyph kind="appraisal" /> {entry.trophy.appraisal.toLocaleString()} · Bid <CurrencyGlyph kind="suncoins" /> {entry.price.toLocaleString()}
              </Body>
              {entry.sellerHandle && (/^\[NPC\]/i.test(entry.sellerHandle) ? <NpcName name={entry.sellerHandle} />
                : <View style={styles.rowBetween}>
                    <Body muted style={[styles.tiny, styles.fill]}>Seller: @{entry.sellerHandle.replace(/^@+/, '')}</Body>
                    {isReportableHandle(entry.sellerHandle, me?.handle) &&
                      <SafetyIconButton handle={entry.sellerHandle} onPress={openSafety} />}
                  </View>)}
              <Countdown endsAtMs={entry.endAt} nowMs={now} label="Closes in" />
            </View>
          </View>
          <Button compact variant="secondary" label={auctionEnabled ? 'Inspect & Bid' : 'Preview Listing'}
            onPress={() => { setMaxBid(''); setMessage(''); setAuctionId(entry.id); }} />
        </Surface>;
      })}

      {/* Aspirational Curated Collector Showcase (Always Browsable Pre-Day 7 — Item 37) */}
      {liveListings.length === 0 && geneFilter === 'all' && <>
        <Label>Featured Collector Showcase</Label>
        <Body muted style={styles.small}>Preview prized glasshouse specimens traded in the Auction Hall.</Body>
        {showcaseAuctions.map(item => {
          const art = speciesArtId(item.speciesId, item.rarity);
          return <Surface key={item.id} tone="raised" style={styles.card}>
            <View style={styles.iconRow}>
              <TrophyCloche artId={art} size={72} lit />
              <View style={styles.fill}>
                <View style={styles.rowBetween}>
                  <Body>{item.name}</Body>
                  <Badge label={displayName(item.rarity)} tone={item.rarity} />
                </View>
                <Body muted style={styles.small}>
                  <CurrencyGlyph kind="appraisal" /> {item.appraisal.toLocaleString()} · Est. <CurrencyGlyph kind="suncoins" /> {item.price.toLocaleString()}
                </Body>
                <NpcName name={item.seller} />
              </View>
            </View>
          </Surface>;
        })}
      </>}

      {/* Compact Eligibility Progress Footer (Item 37) */}
      {!offline && !auctionEnabled && rows.length > 0 && <Surface style={styles.card}>
        <View style={styles.rowBetween}>
          <Body muted style={[styles.small, styles.fill]}>Bidding & selling unlock at Day 7 · {metCount}/{rows.length}</Body>
          <Button compact variant="quiet" label={unlockDetails ? 'Hide' : 'Progress ▸'}
            onPress={() => setUnlockDetails(v => !v)} />
        </View>
        {unlockDetails && rows.map(row => (
          <OddsRow key={row.label} label={row.label} value={`${row.current.toLocaleString()} / ${row.target.toLocaleString()}`} />
        ))}
      </Surface>}
    </>;
  }

  if (pane === 'Invite') {
    const qualified = referral.data?.qualified ?? 0;
    const milestones = referral.data?.milestones ?? [{ count: 1, earned: false }, { count: 3, earned: false }, { count: 5, earned: false }];
    content = <>
      <Surface tone="raised" style={[styles.card, styles.heroCard]}>
        <Label style={styles.gold}>Grow Together · Earn Referral Rewards</Label>
        <Body style={styles.small}>
          Every invited friend receives <Body style={styles.gold}>1× Welcome Hatch Ticket</Body> + a Starter Row seat — and you both unlock the Paired Trophy Frame after their first harvest.
        </Body>
        {me ? <Button icon="invite" label="Share Invite Card" disabled={busy} onPress={() => withHandle(async () => {
          const code = encodeURIComponent(me.inviteCode);
          await Share.share({
            message: `Grow storm-mutated blooms with me in Bloomshock! Claim your Welcome Hatch Ticket & Starter Row seat: ${WEB_BASE_URL}/invite/${code}`,
          });
        })} /> : <Notice>Connect to generate your personal invite link.</Notice>}
      </Surface>

      <Surface tone="raised" style={styles.card}>
        <View style={styles.rowBetween}>
          <Label style={[styles.gold, styles.fill]}>Friend Milestone Rewards</Label>
          <Badge label={`${qualified} Qualified`} tone="gold" />
        </View>
        <Body muted style={styles.small}>Friends count toward seasonal milestones after 3 active days, 20 harvests, and a completed contract.</Body>
        {milestones.map(item => {
          const reward = inviteRewards[item.count] ?? 'Seasonal Referral Reward';
          return <Surface key={item.count} style={[styles.milestoneTile, item.earned && styles.milestoneDone]}>
            <View style={styles.rowBetween}>
              <Label style={item.earned ? styles.gold : undefined}>{item.count} Friend{item.count === 1 ? '' : 's'}</Label>
              <Badge label={item.earned ? 'Earned' : `${Math.min(item.count, qualified)} / ${item.count}`}
                tone={item.earned ? 'emerald' : 'brass'} />
            </View>
            <Body style={styles.small}><CurrencyText>{reward}</CurrencyText></Body>
          </Surface>;
        })}
      </Surface>
    </>;
  }

  return <>
    <Screen compact gutter={14} scrollFade>
      <View style={styles.rowBetween}>
        <Title style={styles.title}>Social</Title>
        <Button compact variant="quiet" icon="dome" label="Museum" onPress={() => router.push('/(tabs)')} />
      </View>
      <SegmentedTabs items={sections} value={pane} onChange={value => { setPane(value); setMessage(''); }} />
      {message !== '' && <Notice>{message}</Notice>}
      {content}
    </Screen>

    <Sheet visible={rulesOpen} title="Auction Rules" onClose={() => setRulesOpen(false)} onDismiss={flushModalHandoff}>
      <Body muted style={styles.small}>
        • Auctions run {AUCTION.minHours}–{AUCTION.maxHours} hours with automatic proxy bidding — your max stays private.
      </Body>
      <Body muted style={styles.small}>
        • Minimum bid increment is {AUCTION.minIncrementPercent}%. Bids in the last {AUCTION.antiSnipeMinutes}m extend the timer up to {AUCTION.maxExtensionMinutes}m.
      </Body>
      <Body muted style={styles.small}>
        • NPC Collectors keep won trophies permanently; only earned, non-heirloom trophies can be listed.
      </Body>
    </Sheet>

    <Sheet visible={handlePrompt} title="Claim Your Handle"
      onClose={() => { nextSocialAction.current = undefined; setHandlePrompt(false); }} onDismiss={flushModalHandoff}>
      <Body muted style={styles.small}>Pick a 3–20 character handle for Rows, Guilds, and Auctions.</Body>
      {message !== '' && <Notice>{message}</Notice>}
      <View style={styles.rowBetween}>
        <Field accessibilityLabel="Public handle" autoCapitalize="none" autoCorrect={false} maxLength={20}
          value={handle} onChangeText={setHandle} style={styles.fill} />
        <Button compact variant="quiet" label="Reroll" onPress={() => setHandle(randomBotanicalHandle())} />
      </View>
      <Button label="Save & Continue" disabled={busy || !online || !handlePattern.test(handle.trim())} onPress={saveHandle} />
    </Sheet>

    <Sheet visible={!!groupAction} title={groupAction === 'guild/create' ? 'Create Guild' : groupAction === 'guild/join' ? 'Join Guild' : 'Join Row'}
      onClose={() => setGroupAction(undefined)} onDismiss={flushModalHandoff}>
      {message !== '' && <Notice>{message}</Notice>}
      <Field accessibilityLabel={groupAction === 'guild/create' ? 'Guild name' : 'Row or Guild ID'}
        placeholder={groupAction === 'guild/create' ? 'Guild name' : 'Row or Guild ID'}
        maxLength={groupAction === 'guild/create' ? 48 : 128} value={groupInput} onChangeText={setGroupInput} />
      <Button label="Continue" disabled={busy || !online || !groupInput.trim()} onPress={() => {
        if (groupAction === 'guild/create') postMembership(groupAction, { name: groupInput.trim() });
        if (groupAction === 'guild/join') postMembership(groupAction, { guildId: groupInput.trim() });
        if (groupAction === 'row/join') postMembership(groupAction, { rowId: groupInput.trim() });
      }} />
    </Sheet>

    <Sheet visible={listingOpen} title="List a Trophy" onClose={() => setListingOpen(false)} onDismiss={flushModalHandoff}>
      {message !== '' && <Notice>{message}</Notice>}
      <Body muted style={styles.small}>Pick an earned trophy below or enter its ID.</Body>
      {confirmedTrophies.filter(trophy => trophy.mark === 'earned' && trophy.harvestReceipt).map(trophy =>
        <Button key={trophy.id} compact variant={trophy.id === trophyId ? 'secondary' : 'quiet'}
          label={<CurrencyText>{`${trophy.speciesId ? displayName(speciesArtId(trophy.speciesId, trophy.rarity ?? speciesRarity(trophy.speciesId))) : 'Specimen'} · ✦ ${trophy.appraisal.toLocaleString()}`}</CurrencyText>}
          onPress={() => setTrophyId(trophy.id)} />)}
      <Field accessibilityLabel="Trophy ID" placeholder="Trophy ID" maxLength={128} value={trophyId} onChangeText={setTrophyId} />
      <Field accessibilityLabel="Starting price in Suncoins" placeholder="Starting price" keyboardType="number-pad" maxLength={16} value={reserve} onChangeText={setReserve} />
      <View style={styles.panes}>{[AUCTION.minHours, AUCTION.maxHours].map(hours =>
        <Button key={hours} fill compact label={`${hours} hours`} variant={duration === hours ? 'secondary' : 'quiet'} onPress={() => setDuration(hours)} />)}</View>
      {fee !== undefined && <Body style={styles.small}>Non-refundable listing fee · <CurrencyGlyph kind="suncoins" /> {fee.toLocaleString()}</Body>}
      <Button label="Start Auction" disabled={!auctionEnabled || busy || !trophyId.trim() || numericReserve === undefined || fee === undefined || fee > wallet}
        onPress={() => withHandle(async () => {
          await auctionAction('/v1/auction/list', { trophyId: trophyId.trim(), reserve: numericReserve, durationMs: duration * hourMs });
          setListingOpen(false);
          setMessage('Your auction is live!');
          await Promise.all([auctions.refetch(), gardenStore.getState().sync()]);
        })} />
    </Sheet>

    <Sheet visible={!!auctionId} title="Auction Details" onClose={() => setAuctionId(undefined)} onDismiss={flushModalHandoff}>
      {message !== '' && <Notice>{message}</Notice>}
      {listing.isError && <Notice>{listing.error.message}</Notice>}
      {currentAuction && <>
        <View style={styles.iconRow}>
          <SpecimenImage artId={speciesArtId(currentAuction.trophy.speciesId, speciesRarity(currentAuction.trophy.speciesId))} size={56}
            gene={currentAuction.trophy.gene} genePattern={currentAuction.trophy.genePattern} />
          <View style={styles.fill}>
            <Body>{displayName(speciesArtId(currentAuction.trophy.speciesId, speciesRarity(currentAuction.trophy.speciesId)))}</Body>
            <GeneBadge gene={currentAuction.trophy.gene} compact />
            <Body muted><CurrencyGlyph kind="appraisal" /> {currentAuction.trophy.appraisal.toLocaleString()}</Body>
          </View>
        </View>
        {currentAuction.sellerHandle && (/^\[NPC\]/i.test(currentAuction.sellerHandle) ? <NpcName name={currentAuction.sellerHandle} />
          : <View style={styles.rowBetween}>
              <Body muted style={[styles.small, styles.fill]}>Seller: @{currentAuction.sellerHandle.replace(/^@+/, '')}</Body>
              {isReportableHandle(currentAuction.sellerHandle, me?.handle) &&
                <SafetyIconButton handle={currentAuction.sellerHandle} onPress={openSafety} />}
            </View>)}
        {currentAuction.provenance && <ProvenanceCard compact card={{
          species: displayName(speciesArtId(currentAuction.trophy.speciesId, speciesRarity(currentAuction.trophy.speciesId))),
          gene: currentAuction.provenance.gene, weightGrams: currentAuction.provenance.weightGrams,
          stormsSurvived: currentAuction.provenance.stormsSurvived, peakShatterPercent: currentAuction.provenance.peakShatterPercent,
          cultivatedBy: currentAuction.provenance.cultivatedBy, recordedAtMs: currentAuction.provenance.recordedAtMs,
          serial: currentAuction.provenance.serial,
        }} />}
        {currentAuction.trophy.gene && <Body muted style={styles.tiny}>
          <CurrencyText>{`Genes are prestige only: Gallery NPC bids value the base specimen, and payouts in ${suncoin} Suncoins stay 1.00×.`}</CurrencyText>
        </Body>}
        <OddsRow label="Starting price" value={`${suncoin} ${currentAuction.reserve.toLocaleString()}`} />
        <OddsRow label="Current bid" value={`${suncoin} ${currentAuction.price.toLocaleString()}`} />
        <Countdown endsAtMs={currentAuction.endAt} nowMs={now} label="Closes in" />
        <Field accessibilityLabel="Maximum bid Suncoins" placeholder="Maximum bid" keyboardType="number-pad" maxLength={16} value={maxBid} onChangeText={setMaxBid} />
        <Button label={auctionEnabled ? 'Place Proxy Bid' : 'Unlocks at Day 7'}
          disabled={busy || !auctionEnabled || numericBid === undefined || numericBid < currentAuction.price ||
            currentAuction.status !== 'open' || currentAuction.endAt <= now}
          onPress={() => withHandle(async () => {
            await auctionAction('/v1/auction/bid', { auctionId: currentAuction.id, maxBid: numericBid });
            setMessage('Proxy bid placed!');
            await Promise.all([listing.refetch(), auctions.refetch(), gardenStore.getState().sync()]);
          })} />
      </>}
    </Sheet>

    <PlayerSafetySheet handle={safetyHandle} onClose={() => setSafetyHandle(null)} onDismiss={flushModalHandoff} />
  </>;
}

const styles = StyleSheet.create({
  title: { fontSize: 32 },
  card: { padding: space.sm, gap: 8, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace },
  heroCard: { borderColor: colors.gold, borderWidth: 1.5 },
  monumentCard: { padding: space.sm, gap: 6, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.brass, marginTop: 4 },
  milestoneTile: { padding: space.sm, gap: 4, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace },
  milestoneDone: { borderColor: colors.emerald },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  iconRow: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10 },
  crest: {
    width: 40, height: 40, borderRadius: 20, backgroundColor: colors.deep,
    borderWidth: 1, borderColor: colors.brass, alignItems: 'center', justifyContent: 'center', flexShrink: 0,
  },
  panes: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  fill: { flex: 1, minWidth: 0, gap: 2 },
  gold: { color: colors.gold },
  small: { fontSize: 14, lineHeight: 19 },
  tiny: { fontSize: 12 },
  roofBadge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5, borderWidth: 1, borderColor: colors.brass, backgroundColor: '#2b2113' },
  roofBadgeBig: { borderColor: colors.gold, backgroundColor: '#3a2a10' },
  roofText: { fontSize: 10, letterSpacing: 0.8, color: colors.gold },
  input: {
    minHeight: 44, backgroundColor: colors.panel, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace,
    borderRadius: 6, color: colors.text, fontFamily: fonts.body, fontSize: 17, fontVariant: ['tabular-nums'], paddingHorizontal: 10,
  },
});
