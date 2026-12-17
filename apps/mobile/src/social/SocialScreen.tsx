import { AUCTION, SKU_REGISTRY } from '@bloomshock/engine';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { FlatList, Linking, Share, StyleSheet, TextInput, View, type TextInputProps } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { GuildCup } from '../competition/Competition';
import { api, gardenStore, useGarden } from '../game/native-store';
import { decodeFtueReceipt } from '../game/server-sync';
import { MODERATION_EMAIL, WEB_BASE_URL } from '../links/web-url';
import { ApiError, ApiProtocolError, ApiUnavailableError, type ApiPath } from '../net/api';
import { boolean, integer, object, text } from '../net/decode-fields';
import { storage } from '../platform/native-storage';
import { showFirstFrame } from '../platform/first-frame';
import { SpecimenImage, speciesArtId } from '../renderer/SpecimenImage';
import { displayName } from '../renderer/species';
import { suncoin } from '../shop/exchange';
import { colors, fonts } from '../theme';
import { Body, Button, Countdown, Currency, CurrencyGlyph, CurrencyText, Label, Notice, OddsRow, NpcName, OfflineLabel, Screen, ScrollFade, SegmentedTabs, Sheet, Surface, SurfaceBackdrop, Title, useScrollEdges } from '../ui';
import { TrophyCloche } from '../renderer/TrophyCloche';
import { AlertPreferences } from './AlertPreferences';
import {
  decodeAuction, decodeAuctionBrowse, decodePublicAuction, decodeReferral, decodeSocialProfile, eligibility,
  hourMs, listingFee, moderationHours, parseSuncoins, type AuctionView, type SocialProfile,
} from './social';
import { decodeDomeCache, mergeTrophyEvents, selectOwnedTrophies, speciesRarity, type DomeTrophy } from './trophies';

const sections = [
  { key: 'Trophy Dome', label: 'Dome', icon: 'dome' },
  { key: 'Auctions', label: 'Auctions', icon: 'auction' },
  { key: 'Rows & Guilds', label: 'Guilds', icon: 'guild' },
  { key: 'Referrals', label: 'Invite', icon: 'invite' },
] as const;
type Pane = typeof sections[number]['key'] | 'Alerts' | 'Safety';
const guildSections = [
  { key: 'membership', label: 'Membership', icon: 'guild' },
  { key: 'cup', label: 'Conservation Cup', icon: 'trophy' },
] as const;
const handlePattern = /^[A-Za-z0-9_]{3,20}$/;

type Card = Omit<DomeTrophy, 'mark'> & { mark: string };
type MemberAction = 'row/create' | 'row/join' | 'row/leave' | 'guild/create' | 'guild/join' | 'guild/leave';
type Task = () => Promise<void>;

function Field({ style, ...props }: TextInputProps) {
  return <TextInput placeholderTextColor={colors.muted} style={[styles.input, style]} {...props} />;
}

function heading(pane: Pane, update: (pane: Pane) => void, offline: boolean) {
  return <View style={styles.group}>
    {offline && <OfflineLabel />}
    <View style={styles.headingRow}>
      <Title>Social</Title>
      <View style={styles.headerActions}>
        <Button label="Alerts" variant={pane === 'Alerts' ? 'secondary' : 'quiet'} compact onPress={() => update('Alerts')} />
        <Button label="Safety" variant={pane === 'Safety' ? 'secondary' : 'quiet'} compact onPress={() => update('Safety')} />
      </View>
    </View>
    <SegmentedTabs items={sections} value={pane === 'Alerts' || pane === 'Safety' ? undefined : pane} onChange={update} />
  </View>;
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
  const garden = useGarden(state => state);
  const currentHeirloom = useGarden(state => state.server?.ftueReceipt);
  const ftueClaimed = useGarden(state => state.server?.profile.ftueClaimed === true);
  const snapshot = useGarden(state => state.server?.snapshot);
  const wallet = useGarden(state => state.server?.snapshot.suncoins ?? 0);
  const queryClient = useQueryClient();
  const [pane, setPane] = useState<Pane>('Trophy Dome');
  const [guildPane, setGuildPane] = useState<'membership' | 'cup'>('membership');
  const { edges: domeEdges, scrollProps: domeScrollProps } = useScrollEdges();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [handle, setHandle] = useState('');
  const [handlePrompt, setHandlePrompt] = useState(false);
  const [modHandle, setModHandle] = useState('');
  const [reportReason, setReportReason] = useState('');
  const [moderating, setModerating] = useState(false);
  const [groupInput, setGroupInput] = useState('');
  const [groupAction, setGroupAction] = useState<MemberAction>();
  const [auctionId, setAuctionId] = useState<string>();
  const [maxBid, setMaxBid] = useState('');
  const [listingOpen, setListingOpen] = useState(false);
  const [trophyId, setTrophyId] = useState('');
  const [reserve, setReserve] = useState('');
  const [duration, setDuration] = useState<number>(AUCTION.minHours);
  const trophiesKey = `social.trophy-receipts.v1:${accountId}`;
  const [confirmedTrophies, setConfirmedTrophies] = useState<DomeTrophy[]>(() => {
    if (offline) return [];
    try { return decodeDomeCache(JSON.parse(storage.getString(trophiesKey) ?? '[]')); }
    catch { return []; }
  });
  const inFlight = useRef(false);
  const nextSocialAction = useRef<Task | undefined>(undefined);
  const auctionKeys = useRef(new Map<string, string>());

  const profileKey = ['social-profile', accountId] as const;
  const auctionsKey = ['social-auctions', accountId] as const;
  const nemesisKey = ['social-nemesis', accountId] as const;
  const profile = useQuery({ queryKey: profileKey, enabled: online && !!accountId,
    queryFn: ({ signal }) => api.request('/v1/me', decodeSocialProfile, { signal }) });
  const heirloomReceipt = useQuery({ queryKey: ['trophy-heirloom', accountId], staleTime: Infinity,
    enabled: online && pane === 'Trophy Dome' && ftueClaimed && !currentHeirloom,
    queryFn: ({ signal }) => api.request('/v1/ftue/claim', decodeFtueReceipt,
      { method: 'POST', body: {}, idempotencyKey: 'ftue-v1', signal }) });
  const heirloom = currentHeirloom ?? heirloomReceipt.data;
  const auctions = useQuery({ queryKey: auctionsKey, enabled: online && pane === 'Auctions',
    queryFn: ({ signal }) => api.request('/v1/auction', decodeAuctionBrowse, { signal }) });
  const listing = useQuery({ queryKey: ['auction-detail', accountId, auctionId], enabled: online && !!auctionId,
    queryFn: ({ signal }) => api.request(`/v1/auction/${encodeURIComponent(auctionId ?? '')}`, decodePublicAuction, { signal }) });
  const referral = useQuery({ queryKey: ['social-referrals', accountId], enabled: online && pane === 'Referrals',
    queryFn: ({ signal }) => api.request('/v1/referral/progress', decodeReferral, { signal }) });
  const nemesis = useQuery({ queryKey: nemesisKey, enabled: online && pane === 'Rows & Guilds',
    queryFn: ({ signal }) => api.request('/v1/raid/targets', raw => {
      const data = object(raw).weeklyNemesis;
      if (data === null) return null;
      const entry = object(data);
      return { handle: entry.handle === null ? null : text(entry.handle), week: integer(entry.week) };
    }, { signal }) });
  const contact = useQuery({ queryKey: ['moderation-contact'],
    enabled: online && (pane === 'Safety' || moderating),
    queryFn: ({ signal }) => api.request('/v1/moderation/contact', value => text(object(value).email), { signal }) });
  const me = profile.data;
  const rows = me ? eligibility(me, now) : [];
  const auctionEnabled = online && rows.length > 0 && rows.every(row => row.current >= row.target);
  const confirmedHeirloom = heirloom && !confirmedTrophies.some(trophy => trophy.id === heirloom.trophyId)
    ? [{ id: heirloom.trophyId, speciesId: 'ftue_starfruit', rarity: 'mythic' as const, appraisal: heirloom.appraisal,
      mark: 'heirloom', harvestReceipt: false }, ...confirmedTrophies] : confirmedTrophies;
  const owned = selectOwnedTrophies(garden);
  const cards: readonly Card[] = offline || snapshot?.hasOwnedTrophies ? owned : confirmedHeirloom;
  const hero = cards.find(card => card.mark === 'heirloom') ?? cards[0];
  const remainingCards = cards.filter(card => card !== hero);
  const shelfCards: readonly Card[] = [...remainingCards, ...Array.from({ length: Math.max(0, 3 - remainingCards.length) },
    (_, index) => ({ id: `empty-pedestal-${index}`, mark: 'empty', appraisal: 0, harvestReceipt: false }))];
  const currentAuction = listing.data ?? auctions.data?.find(entry => entry.id === auctionId);
  const numericReserve = parseSuncoins(reserve);
  const fee = numericReserve === undefined ? undefined : listingFee(numericReserve);
  const numericBid = parseSuncoins(maxBid);

  useEffect(() => {
    if (offline || !accountId || !snapshot) return;
    const next = mergeTrophyEvents(confirmedTrophies, snapshot.events, snapshot.garden.plants);
    if (heirloom && !next.some(trophy => trophy.id === heirloom.trophyId)) {
      next.unshift({ id: heirloom.trophyId, speciesId: 'ftue_starfruit', rarity: 'mythic', appraisal: heirloom.appraisal,
        mark: 'heirloom', harvestReceipt: false });
    }
    const encoded = JSON.stringify(next);
    if (encoded === JSON.stringify(confirmedTrophies)) return;
    storage.set(trophiesKey, encoded);
    setConfirmedTrophies(next);
  }, [offline, accountId, snapshot, heirloom, trophiesKey, confirmedTrophies]);

  function changePane(value: Pane) { setPane(value); setMessage(''); }

  async function run(work: Task) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage('');
    try { await work(); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Social action unavailable.'); }
    finally { inFlight.current = false; setBusy(false); }
  }

  function withHandle(action: Task) {
    if (!online || busy || !me) return;
    if (me.handle) { void run(action); return; }
    nextSocialAction.current = action;
    setHandlePrompt(true);
  }

  function saveHandle() {
    const normalized = handle.trim();
    if (!handlePattern.test(normalized)) return;
    void run(async () => {
      const result = await api.request('/v1/profile/handle', value => text(object(value).handle), { method: 'POST', body: { handle: normalized } });
      queryClient.setQueryData<SocialProfile>(profileKey, previous => previous ? { ...previous, handle: result } : undefined);
      await profile.refetch();
      void gardenStore.getState().sync();
      setHandlePrompt(false);
      const action = nextSocialAction.current;
      nextSocialAction.current = undefined;
      if (action) await action();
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
      setMessage(membership === null ? 'Membership ended.' : 'Membership confirmed.');
      await Promise.all([profile.refetch(), nemesis.refetch()]);
    });
  }

  function moderationFor(value: string) {
    setModHandle(value);
    setReportReason('');
    setModerating(true);
  }

  function modAction(action: 'report' | 'block' | 'unblock') {
    const target = modHandle.trim();
    if (!handlePattern.test(target)) return;
    void run(async () => {
      if (action === 'report') {
        const report = await api.request('/v1/moderation/report', value => {
          const data = object(value);
          return { id: text(data.reportId), due: integer(data.dueAtMs) };
        }, { method: 'POST', body: { targetType: 'handle', targetId: target, reason: reportReason.trim() } });
        setMessage(`Report received. Review due by ${new Date(report.due).toLocaleString()}.`);
        setReportReason('');
      } else {
        const blocked = await api.request(`/v1/moderation/${action}`, value => boolean(object(value).blocked),
          { method: 'POST', body: { targetHandle: target } });
        setMessage(blocked ? 'Player blocked.' : 'Player unblocked.');
        await Promise.all([queryClient.invalidateQueries({ queryKey: auctionsKey }),
          queryClient.invalidateQueries({ queryKey: ['auction-detail', accountId] }),
          queryClient.invalidateQueries({ queryKey: nemesisKey })]);
        if (blocked) setAuctionId(undefined);
      }
      setModerating(false);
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

  function showBid(auction: AuctionView) {
    setMaxBid('');
    setMessage('');
    setAuctionId(auction.id);
  }

  function startListing() {
    setTrophyId('');
    setReserve('');
    setDuration(AUCTION.minHours);
    setListingOpen(true);
  }

  function contactLink() {
    const email = contact.data ?? MODERATION_EMAIL;
    return <Button label={`Contact ${email}`} variant="quiet" onPress={() => {
      void Linking.openURL(`mailto:${email}`).catch(() => setMessage('Could not open moderation contact.'));
    }} />;
  }

  function playerHandle(value: string) {
    if (/^\[NPC\]/i.test(value)) return <NpcName name={value} />;
    return <View style={styles.inline}>
      <Body>{value}</Body>
      {value !== me?.handle && <Button label="Report or block" variant="quiet" onPress={() => moderationFor(value)} />}
    </View>;
  }

  const guildNavigation = <SegmentedTabs items={guildSections} value={guildPane} onChange={setGuildPane} />;
  if (pane === 'Rows & Guilds' && guildPane === 'cup') {
    return <GuildCup guildId={me?.guildId} onGuilds={() => setGuildPane('membership')}
      navigation={<>{heading(pane, changePane, false)}{guildNavigation}</>} />;
  }

  let content: ReactNode = null;
  if (pane === 'Auctions') content = <>
    <Label>Proxy auctions</Label>
    <Body muted>{AUCTION.minHours}–{AUCTION.maxHours} hour auctions for earned trophies. Max bids are private and held in escrow. The proxy increases your bid only as needed and refunds outbid escrow and any unused winning balance.</Body>
    <Body muted>{AUCTION.minIncrementPercent}% minimum increment. Bids in the last {AUCTION.antiSnipeMinutes} minutes extend closing by up to {AUCTION.maxExtensionMinutes} minutes in total.</Body>
    <Body muted><Body>Collectors{'\u00a0'}</Body><Body style={styles.inlineNpc}>NPC</Body> permanently retire trophies they win.</Body>
    {offline ? <Notice>Auctions require a server connection.</Notice> : <>
      <Label>Unlock progress</Label>
      {rows.map(row => <OddsRow key={row.label} label={row.label} value={`${row.current.toLocaleString()} / ${row.target.toLocaleString()}`} />)}
      {profile.isError && <Notice>{profile.error.message}</Notice>}
      <Button label="List an earned trophy" variant="secondary" disabled={!auctionEnabled || busy} onPress={startListing} />
      <Label>Open listings</Label>
      {auctions.isError && <Notice>{auctions.error.message}</Notice>}
      {auctions.isPending && <Body muted>Checking auction listings…</Body>}
      {auctions.data?.length === 0 && <Body muted>No open listings.</Body>}
      {auctions.data?.map(entry => <View style={styles.ledger} key={entry.id}>
        <View style={styles.inline}>
          <SpecimenImage artId={speciesArtId(entry.trophy.speciesId, speciesRarity(entry.trophy.speciesId))} size={52} />
          <View style={styles.fill}><Body>{displayName(speciesArtId(entry.trophy.speciesId, speciesRarity(entry.trophy.speciesId)))}</Body>
            <Body muted><CurrencyGlyph kind="appraisal" /> {entry.trophy.appraisal.toLocaleString()} · <CurrencyGlyph kind="suncoins" /> {entry.price.toLocaleString()}</Body></View>
          <Countdown endsAtMs={entry.endAt} nowMs={now} label="Auction closes in" />
        </View>
        {entry.sellerHandle && playerHandle(entry.sellerHandle)}
        <Button label="View auction" variant="secondary" onPress={() => showBid(entry)} />
      </View>)}
    </>}
  </>;
  if (pane === 'Rows & Guilds') content = <>
    {guildNavigation}
    <Label>Conservatory Rows</Label>
    <Body>{AUCTION.row.minPlayers}–{AUCTION.row.maxPlayers} gardeners per Row · up to {AUCTION.row.guestSeats} referral Guest Seats. Starter Rows can hold up to {AUCTION.row.starterMaxSeats}.</Body>
    <Body muted>{me?.rowId ? `Your Row · ${me.rowId}` : me?.guestAccess ? 'Your referral grants early Row access.' : 'Rows open during early progression.'}</Body>
    <View style={styles.panes}>
      {me?.rowId ? <Button label="Leave Row" variant="quiet" disabled={!online || busy}
        onPress={() => postMembership('row/leave')} /> : <>
        <Button label="Find my Row" variant="secondary" disabled={!me || busy} onPress={() => postMembership('row/join', {})} />
        <Button label="Create Row" variant="quiet" disabled={!me || busy} onPress={() => postMembership('row/create')} />
        <Button label="Join by ID" variant="quiet" disabled={!me || busy} onPress={() => { setGroupInput(''); setGroupAction('row/join'); }} />
      </>}
    </View>
    <Label>Guild Conservatories</Label>
    <Body>{AUCTION.guild.minPlayers}–{AUCTION.guild.maxPlayers} gardeners · shared Storm Totems and a permanent Monument.</Body>
    <Body muted>{me?.guildId ? `Your Guild · ${me.guildId}` : 'Join a Row to create or join a Guild.'}</Body>
    <View style={styles.panes}>
      {me?.guildId ? <Button label="Leave Guild" variant="quiet" disabled={!online || busy}
        onPress={() => postMembership('guild/leave')} /> : <>
        <Button label="Create Guild" variant="secondary" disabled={!me?.rowId || busy}
          onPress={() => { setGroupInput(''); setGroupAction('guild/create'); }} />
        <Button label="Join Guild" variant="quiet" disabled={!me?.rowId || busy}
          onPress={() => { setGroupInput(''); setGroupAction('guild/join'); }} />
      </>}
    </View>
    {offline ? <Notice>Rows, Guilds and Weekly Nemesis require a connection.</Notice>
      : <Body muted>Member lists, Guest Seat occupancy and Monument tiers are unavailable.</Body>}
    <Button label="View Guild Storm Totems" variant="quiet" onPress={() => router.push('/store')} />
    <Label>Weekly Nemesis</Label>
    {nemesis.data?.handle ? playerHandle(nemesis.data.handle) :
      <Body muted>{nemesis.isError ? nemesis.error.message : online && nemesis.isPending ? 'Checking for a match…' : 'No current match.'}</Body>}
  </>;
  if (pane === 'Referrals') content = <>
    <Label>Referral progress</Label>
    {offline ? <Notice>Referral progress requires a server connection.</Notice> : <>
      <Body muted>Qualified referrals count once the invitee earns their Day 3 milestone.</Body>
      {me && <Button label={`Share invite · ${me.inviteCode}`} variant="secondary" disabled={busy} onPress={() => withHandle(async () => {
        const code = encodeURIComponent(me.inviteCode);
        await Share.share({ message: `Join my Conservatory in Bloomshock. ${WEB_BASE_URL}/invite/${code}` });
      })} />}
      {referral.isError && <Notice>{referral.error.message}</Notice>}
      {referral.isPending && <Body muted>Checking referral progress…</Body>}
      {referral.data && <>
        <Body>{referral.data.qualified} qualified this season</Body>
        {referral.data.milestones.map(item => <OddsRow key={item.count} label={`${item.count} qualified referrals`}
          value={item.earned ? 'Earned' : `${Math.min(item.count, referral.data.qualified)} / ${item.count}`} />)}
      </>}
    </>}
  </>;
  if (pane === 'Alerts') content = <AlertPreferences />;
  if (pane === 'Safety') content = <>
    <Label>Player safety</Label>
    <Body>Moderation reviews reports within {moderationHours} hours.</Body>
    {contactLink()}
    <Button label="Report, block or unblock a handle" variant="secondary" disabled={!online} onPress={() => moderationFor('')} />
    <Button label={me?.privacyEnabled ? 'Turn privacy mode off' : 'Turn privacy mode on'} variant="quiet"
      disabled={!online || !me || busy} onPress={() => {
        if (!me) return;
        void run(async () => {
          const enabled = await api.request('/v1/moderation/privacy', value => boolean(object(value).privacyEnabled),
            { method: 'POST', body: { enabled: !me.privacyEnabled } });
          queryClient.setQueryData<SocialProfile>(profileKey, previous => previous ? { ...previous, privacyEnabled: enabled } : undefined);
          setMessage(enabled ? 'Privacy mode on.' : 'Privacy mode off.');
        });
      }} />
    <Body muted>Privacy mode hides your handle from public social views.</Body>
  </>;

  function trophyCard(item: Card, featured = false) {
    const art = item.speciesId ? speciesArtId(item.speciesId, item.rarity ?? speciesRarity(item.speciesId)) : undefined;
    return <Surface tone="raised" style={[styles.specimen, featured && styles.featuredSpecimen]}>
      <TrophyCloche artId={art ?? ''} size={featured ? 288 : 80} lit={item.mark !== 'empty'} />
      {item.mark === 'empty' ? <Body muted style={styles.pedestalHint}>Preserve a specimen</Body> : <>
        <Body style={[styles.pedestalHint, featured && styles.plaque]}>
          {item.mark === 'heirloom' ? 'Starfruit Heirloom' : art ? displayName(art) : 'Specimen'}
        </Body>
        <Currency kind="appraisal" amount={item.appraisal} />
        <Body muted style={styles.pedestalHint}>{item.mark === 'heirloom' ? 'Permanent · Untradeable' : displayName(item.mark)}</Body>
      </>}
    </Surface>;
  }

  return <>
    {pane === 'Trophy Dome' ? <SafeAreaView style={styles.dome} edges={['top', 'left', 'right']} onLayout={showFirstFrame}>
      <SurfaceBackdrop tone="screen" />
      <FlatList {...domeScrollProps} data={shelfCards} keyExtractor={item => item.id} numColumns={3} initialNumToRender={8} windowSize={5}
        contentContainerStyle={styles.domeContent} columnWrapperStyle={styles.columns}
        ListHeaderComponent={<View style={styles.group}>
          {heading(pane, changePane, offline)}
          <Label>Trophy Dome</Label>
          <Body muted>Preserved specimens. Greenhouse Pass adds {SKU_REGISTRY.bs_gh_pass_999.entitlements.exhibitionRows.count} display shelves.</Body>
          {me?.greenhousePassUntilMs != null && me.greenhousePassUntilMs > now && <Body>Greenhouse Exhibition Rows active.</Body>}
          {!offline && !snapshot?.hasOwnedTrophies && <Body muted>Showing trophy receipts confirmed on this device.</Body>}
          {hero ? trophyCard(hero, true) : <Body muted>{ftueClaimed && heirloomReceipt.isPending ? 'Loading your Heirloom…' : 'Preserve a specimen in the garden to display it here.'}</Body>}
        </View>}
        renderItem={({ item }) => trophyCard(item)} />
      <ScrollFade {...domeEdges} />
    </SafeAreaView> : <Screen compact gutter={16} scrollFade
      {...(pane === 'Alerts' || pane === 'Safety' ? { onBack: () => changePane('Trophy Dome') } : {})}>
      {heading(pane, changePane, false)}
      {message !== '' && <Notice>{message}</Notice>}
      {content}
    </Screen>}
    <Sheet visible={handlePrompt} title="Choose your handle" onClose={() => { nextSocialAction.current = undefined; setHandlePrompt(false); }}>
      <Body muted>Use 3–20 letters, numbers or underscores. Other gardeners can see your handle.</Body>
      {message !== '' && <Notice>{message}</Notice>}
      <Field accessibilityLabel="Public handle" autoCapitalize="none" autoCorrect={false} maxLength={20} value={handle} onChangeText={setHandle} />
      <Button label="Save handle and continue" disabled={busy || !online || !handlePattern.test(handle.trim())} onPress={saveHandle} />
    </Sheet>
    <Sheet visible={moderating && !handlePrompt} title="Player safety" onClose={() => setModerating(false)}>
      {message !== '' && <Notice>{message}</Notice>}
      <Field accessibilityLabel="Player handle" autoCapitalize="none" autoCorrect={false} value={modHandle}
        onChangeText={setModHandle} placeholder="Player handle" maxLength={20} />
      <Field accessibilityLabel="Reason for report" value={reportReason} onChangeText={setReportReason}
        placeholder="Reason for report" maxLength={500} multiline />
      <Button label="Submit report" disabled={!online || busy || !handlePattern.test(modHandle.trim()) || !reportReason.trim()} onPress={() => modAction('report')} />
      <Button label="Block player" variant="secondary" disabled={!online || busy || !handlePattern.test(modHandle.trim())} onPress={() => modAction('block')} />
      <Button label="Unblock player" variant="quiet" disabled={!online || busy || !handlePattern.test(modHandle.trim())} onPress={() => modAction('unblock')} />
      <Body muted>Moderation reviews reports within {moderationHours} hours.</Body>
      {contactLink()}
    </Sheet>
    <Sheet visible={!!groupAction && !handlePrompt} title={groupAction === 'guild/create' ? 'Create Guild' : groupAction === 'guild/join' ? 'Join Guild' : 'Join Row'}
      onClose={() => setGroupAction(undefined)}>
      {message !== '' && <Notice>{message}</Notice>}
      <Field accessibilityLabel={groupAction === 'guild/create' ? 'Guild name' : 'Invitation ID'}
        placeholder={groupAction === 'guild/create' ? 'Guild name' : 'Invitation ID'}
        maxLength={groupAction === 'guild/create' ? 48 : 128} value={groupInput} onChangeText={setGroupInput} />
      <Button label="Continue" disabled={busy || !online || !groupInput.trim()} onPress={() => {
        if (groupAction === 'guild/create') postMembership(groupAction, { name: groupInput.trim() });
        if (groupAction === 'guild/join') postMembership(groupAction, { guildId: groupInput.trim() });
        if (groupAction === 'row/join') postMembership(groupAction, { rowId: groupInput.trim() });
      }} />
    </Sheet>
    <Sheet visible={listingOpen && !handlePrompt} title="List an earned trophy" onClose={() => setListingOpen(false)}>
      {message !== '' && <Notice>{message}</Notice>}
      <Body muted>Enter the ID from a confirmed trophy receipt. Only earned, tradeable trophies can be listed.</Body>
      {confirmedTrophies.filter(trophy => trophy.mark === 'earned' && trophy.harvestReceipt).map(trophy =>
        <Button key={trophy.id} variant={trophy.id === trophyId ? 'secondary' : 'quiet'}
          label={<CurrencyText>{`${trophy.speciesId ? displayName(speciesArtId(trophy.speciesId, trophy.rarity ?? speciesRarity(trophy.speciesId))) : 'Specimen'} · ✦ ${trophy.appraisal.toLocaleString()}`}</CurrencyText>}
          onPress={() => setTrophyId(trophy.id)} />)}
      <Field accessibilityLabel="Trophy ID" placeholder="Trophy ID" maxLength={128} value={trophyId} onChangeText={setTrophyId} />
      <Field accessibilityLabel="Reserve Suncoins" placeholder="Reserve Suncoins" keyboardType="number-pad" maxLength={16} value={reserve} onChangeText={setReserve} />
      <View style={styles.panes}>{[AUCTION.minHours, AUCTION.maxHours].map(hours =>
        <Button key={hours} label={`${hours} hours`} variant={duration === hours ? 'secondary' : 'quiet'} onPress={() => setDuration(hours)} />)}</View>
      {fee !== undefined && <Body>Non-refundable listing fee · <CurrencyGlyph kind="suncoins" /> {fee.toLocaleString()}</Body>}
      <Button label="Post auction" disabled={!auctionEnabled || busy || !trophyId.trim() || numericReserve === undefined || fee === undefined || fee > wallet}
        onPress={() => withHandle(async () => {
          await auctionAction('/v1/auction/list', { trophyId: trophyId.trim(), reserve: numericReserve, durationMs: duration * hourMs });
          setListingOpen(false);
          setMessage('Listing published.');
          await Promise.all([auctions.refetch(), gardenStore.getState().sync()]);
        })} />
    </Sheet>
    <Sheet visible={!!auctionId && !moderating && !handlePrompt} title="Auction details" onClose={() => setAuctionId(undefined)}>
      {message !== '' && <Notice>{message}</Notice>}
      {listing.isError && <Notice>{listing.error.message}</Notice>}
      {currentAuction && <>
        <Body>{displayName(speciesArtId(currentAuction.trophy.speciesId, speciesRarity(currentAuction.trophy.speciesId)))} · <CurrencyGlyph kind="appraisal" /> {currentAuction.trophy.appraisal.toLocaleString()}</Body>
        <Body>Status · {displayName(currentAuction.status)}</Body>
        {currentAuction.sellerHandle && playerHandle(currentAuction.sellerHandle)}
        <OddsRow label="Reserve" value={`${suncoin} ${currentAuction.reserve.toLocaleString()}`} />
        <OddsRow label="Current bid" value={`${suncoin} ${currentAuction.price.toLocaleString()}`} />
        <Countdown endsAtMs={currentAuction.endAt} nowMs={now} label="Auction closes in" />
        <Body muted>Your private maximum is held in escrow. The clearing price can be lower.</Body>
        <Field accessibilityLabel="Maximum bid Suncoins" placeholder="Maximum bid" keyboardType="number-pad" maxLength={16} value={maxBid} onChangeText={setMaxBid} />
        <Button label="Place proxy bid" disabled={busy || !auctionEnabled || numericBid === undefined || numericBid < currentAuction.price ||
          currentAuction.status !== 'open' || currentAuction.endAt <= now} onPress={() => withHandle(async () => {
            await auctionAction('/v1/auction/bid', { auctionId: currentAuction.id, maxBid: numericBid });
            setMessage('Proxy bid accepted. Escrow is recorded by the server.');
            await Promise.all([listing.refetch(), auctions.refetch(), gardenStore.getState().sync()]);
          })} />
      </>}
    </Sheet>
  </>;
}

const styles = StyleSheet.create({
  group: { gap: 12 },
  headingRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 6 },
  headerActions: { flexDirection: 'row', gap: 4, flexShrink: 1 },
  dome: { flex: 1, backgroundColor: colors.obsidian },
  domeContent: { padding: 16, gap: 12, paddingBottom: 48 },
  panes: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  columns: { gap: 6, borderBottomWidth: 3, borderColor: colors.trace },
  fill: { flex: 1 },
  ledger: { paddingBottom: 12, gap: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.trace },
  inline: { flexDirection: 'row', gap: 8, alignItems: 'center', flexWrap: 'wrap' },
  inlineNpc: { color: colors.muted, backgroundColor: colors.raised, fontFamily: fonts.label, fontSize: 12, letterSpacing: 0.7 },
  featuredSpecimen: { flex: 0, alignSelf: 'stretch', borderColor: colors.brass },
  plaque: { color: colors.gold, borderColor: colors.brass, borderWidth: 1, borderRadius: 4, paddingHorizontal: 16, paddingVertical: 4 },
  pedestalHint: { textAlign: 'center', fontSize: 15 },
  specimen: { flex: 1, minWidth: 0, paddingHorizontal: 4, alignItems: 'center', gap: 4, paddingBottom: 8, borderBottomWidth: 3, borderColor: colors.trace },
  input: { minHeight: 48, backgroundColor: colors.panel, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace,
    color: colors.text, fontFamily: fonts.body, fontSize: 18, fontVariant: ['tabular-nums'], padding: 10 },
});
