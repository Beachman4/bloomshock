import { RAID, WEATHER, utcDay, type BottleState, type Wind } from '@bloomshock/engine';
import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import Animated from 'react-native-reanimated';
import { useRewardedAd } from '../ads/useRewardedAd';
import type { GardenAction } from '../game/local-garden';
import type { GardenPrompt, GardenStore } from '../game/store';
import type { localForecast } from '../game/weather';
import { artReactions, displayName, speciesAbility, speciesArtId } from '../renderer/species';
import { windTravelIcon } from '../renderer/storm-geometry';
import { SpecimenImage } from '../renderer/SpecimenImage';
import { useGainEntrance } from '../renderer/AppraisalPop';
import { Badge, Body, Button, Countdown, CurrencyGlyph, CurrencyText, Icon, Label, Notice, OddsRow, Sheet, Surface, Title } from '../ui';
import { colors } from '../theme';
import { amount, compass, eligibleGraftPartners, inspectValues, occupiedBeds, rangeLabel, sunGlyph, type PlantView } from './view';
import { HarvestHold } from './HarvestHold';
import { reactionsFromStrikes } from './occupants';
import { actualShatterPercent } from './risk';
import { useReducedMotion } from './preferences';
import { revealedBucket } from '../renderer/breakage';
import { GeneBadge } from '../ui/GeneBadge';
import { SwipeToHarvest } from './SwipeToHarvest';

export const inspectSpecimenSize = 140;

export function inspectSpecimenArt(plant: PlantView) {
  const { kind, speciesId, rarity, strikes, weightGrams } = plant;
  // Genes are flora-only and hidden until the sprout unfurls; the server sends them only once revealed.
  const gene = kind === 'flora' ? plant.gene ?? null : null;
  return {
    artId: kind === 'titan' ? 'starfruit_titan' : speciesArtId(speciesId, rarity),
    reactions: artReactions(reactionsFromStrikes(strikes)),
    weightBucket: revealedBucket(strikes.length, weightGrams),
    gene,
    genePattern: gene === 'half_moon' ? plant.genePattern ?? 0 : null,
  };
}

/** Ghost fragility is already inside every shatter number shown; this line says so out loud. */
export const ghostFragilityNote = 'Ghost · fragile +10% shatter (included)';
export const ghostSterileNote = 'Ghost specimens are sterile and can’t be grafted.';

type Forecast = ReturnType<typeof localForecast>;
export type Perform = (action: GardenAction, success?: () => void) => void;
const localDate = (time: number) => new Date(time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const oddsBand = (min: number, max: number) => min === max ? min + '%' : min + '–' + max + '%';

export function ForecastDetails({ forecast, now, bottle, jar, pending, perform, close }: {
  readonly forecast: Forecast | null; readonly now: number;
  readonly bottle?: BottleState | undefined;
  readonly jar?: NonNullable<BottleState['jar']> | null;
  readonly pending?: boolean;
  readonly perform?: Perform;
  readonly close?: () => void;
}) {
  const [showOdds, setShowOdds] = useState(false);
  const [wind, setWind] = useState<Wind>('N');
  if (!forecast) return <Notice>Loading the forecast…</Notice>;
  const usedToday = (bottle?.lastBottledDay ?? -1) >= utcDay(now);
  const timeline = [forecast.current, ...forecast.exact];
  return <>
    <View style={styles.destination}>
      <Label>Upcoming Storms</Label>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.timeline}>
        {timeline.map((epoch, idx) => <Surface key={epoch.epochId} tone={idx === 0 ? 'raised' : 'panel'}
          style={[styles.timelineCard, idx === 0 && styles.timelineActive]}>
          <Label style={styles.timelineTime}>{idx === 0 ? 'NOW' : localDate(epoch.startsAtMs)}</Label>
          <Icon name={epoch.weather} size={24} color={idx === 0 ? colors.gold : colors.text} />
          <Body numberOfLines={1} style={styles.timelineName}>{displayName(epoch.weather)}</Body>
          <View style={styles.windChip}>
            <Icon name={windTravelIcon(epoch.wind)} size={12} color={colors.brass} />
            <Label style={styles.timelineWind}>{epoch.wind}</Label>
          </View>
        </Surface>)}
      </ScrollView>
    </View>

    {perform && <Surface tone="raised" style={styles.bottleCard}>
      <View style={styles.bottleHead}>
        <Icon name="jar" size={18} color={colors.gold} />
        <Label style={{ color: colors.gold }}>Storm Bottling (1/day)</Label>
      </View>
      {jar ? <>
        <View style={styles.bottleRow}>
          <Body>{displayName(jar.weather)} bottled</Body>
          <Countdown label="Fades in" endsAtMs={jar.expiresAtMs} nowMs={now} />
        </View>
        <View style={styles.twoButtons}>
          {WEATHER.winds.map(direction => <Button key={direction} compact label={direction}
            variant={wind === direction ? 'primary' : 'quiet'} onPress={() => setWind(direction)} />)}
        </View>
        <Button compact variant="secondary" label={`Unleash ${displayName(jar.weather)} from ${compass[wind]}`}
          disabled={Boolean(pending)} cue={false} onPress={() => perform({ type: 'unleashBottle', wind }, close)} />
      </> : <>
        <Button compact label={forecast.current.weather === 'clear' ? 'Clear skies — wait for a storm' : `Bottle Current Storm (${displayName(forecast.current.weather)})`}
          icon="jar" disabled={Boolean(pending) || forecast.current.weather === 'clear' || usedToday}
          cue={false} onPress={() => perform({ type: 'captureBottle' })} />
        {usedToday && <Body muted style={styles.band}>Already bottled today’s storm. Resets at UTC midnight.</Body>}
      </>}
    </Surface>}

    <View style={styles.destination}>
      <Label>Guaranteed Prime Storms</Label>
      <View style={styles.twoButtons}>
        {forecast.primeWindows.map(window => <Surface key={window.startsAtMs} style={styles.primePill}>
          <Label style={styles.timelineTime}>
            {new Date(window.startsAtMs).toDateString() === new Date(now).toDateString() ? 'Today' :
              new Date(window.startsAtMs).toLocaleDateString([], { weekday: 'short' })}
          </Label>
          <Body style={styles.band}>{localDate(window.startsAtMs)}–{localDate(window.endsAtMs)}</Body>
        </Surface>)}
      </View>
    </View>

    <Button compact variant="quiet" icon="chevron" label={showOdds ? 'Hide later odds ⓘ' : 'ⓘ Later storm odds'}
      onPress={() => setShowOdds(v => !v)} />
    {showOdds && <View>
      {forecast.bands.map(epoch => <View key={epoch.epochId} style={styles.section}>
        <Body style={styles.band}>{localDate(epoch.startsAtMs)}</Body>
        <View style={styles.bands}>{Object.entries(epoch.odds).map(([weather, band]) =>
          <Body key={weather} muted style={styles.band}>{displayName(weather)} {oddsBand(band.minPercent, band.maxPercent)}</Body>)}</View>
      </View>)}
    </View>}
  </>;
}

export function LoginDecision({ prompt, gene }: { readonly prompt: GardenPrompt; readonly gene?: PlantView['gene'] | null }) {
  return <>
    <Body>{displayName(prompt.weather)} · {prompt.reaction ? displayName(prompt.reaction) : 'No reaction'}</Body>
    <OddsRow label="Shatter chance" value={prompt.shatterPercent + '%'} />
    {gene === 'ghost' && <OddsRow label="Ghost fragility" value="+10% (included)" />}
    {!!prompt.interceptPercent && <OddsRow label="Chance your Glass Shell breaks" value={prompt.interceptPercent + '%'} />}
  </>;
}

export function BottleDetails({ bottle, jar, forecast, now, pending, perform, close }: {
  readonly bottle: BottleState | undefined; readonly jar: NonNullable<BottleState['jar']> | null; readonly forecast: Forecast | null; readonly now: number;
  readonly pending: boolean; readonly perform: Perform; readonly close: () => void;
}) {
  const [wind, setWind] = useState<Wind>('N');
  const usedToday = (bottle?.lastBottledDay ?? -1) >= utcDay(now);
  return <>
    <Body muted>Save {WEATHER.bottle.dailyLimit} live storm a day for {WEATHER.bottle.expiryHours} hours, then unleash it later from any wind direction to set up a reaction.</Body>
    {jar ? <>
      <Label>{displayName(jar.weather)} in your jar</Label>
      <Countdown label="Storm fades in" endsAtMs={jar.expiresAtMs} nowMs={now} />
    </> : <Button label="Bottle this storm" disabled={pending || !forecast?.current || forecast.current.weather === 'clear' || usedToday}
      cue={false} onPress={() => perform({ type: 'captureBottle' })} />}
    {usedToday && !jar && <Body muted>You already bottled a storm today.</Body>}
    {!jar && forecast?.current.weather === 'clear' && <Body muted>Clear skies. Wait for a storm.</Body>}
    <Label>Wind from</Label>
    <View style={styles.twoButtons}>
      {WEATHER.winds.map(direction => <Button key={direction} label={compass[direction]}
        variant={wind === direction ? 'primary' : 'quiet'} onPress={() => setWind(direction)} />)}
    </View>
    {bottle === undefined && <Body muted>Checking your jar…</Body>}
    <Button label="Release storm" variant="secondary" disabled={pending || (!jar && bottle !== undefined)}
      cue={false} onPress={() => perform({ type: 'unleashBottle', wind }, close)} />
  </>;
}

const rewardLabels = {
  incubator_boost: 'Watch ad to boost growth', harvest_bonus: 'Watch ad for harvest bonus',
  shatter_seed: 'Watch ad for a replacement seed', restock_peek: 'Watch ad to see the next restock',
} as const;

export function RewardedButton({ placement, plantId }: { placement: keyof typeof rewardLabels; plantId?: string }) {
  const ad = useRewardedAd(placement, plantId);
  if (!ad.available) return null;
  return <>
    <Button icon="gift" variant="secondary" label={rewardLabels[placement]}
      disabled={ad.status === 'loading' || ad.status === 'showing'} onPress={() => { void ad.show(); }} />
    {ad.error && <Notice tone="danger">{ad.error}</Notice>}
    {ad.status === 'pending' && !ad.error && <Body muted>Checking your reward…</Body>}
  </>;
}

export function SpecimenDetails({ title, state, plant, garden, forecast, perform, close, error }: {
  readonly title: string; readonly error: string;
  readonly state: GardenStore; readonly plant: PlantView; readonly garden: NonNullable<ReturnType<typeof import('../game/store').selectGarden>>;
  readonly forecast: Forecast | null; readonly perform: Perform; readonly close: () => void;
}) {
  const { kind, strikes, rarity, readyAtMs, plantId } = plant;
  const { width, fontScale } = useWindowDimensions();
  const stackComparison = width / fontScale < 300;
  const { artId, reactions, weightBucket, gene, genePattern } = useMemo(() => inspectSpecimenArt(plant), [plant]);
  const ability = speciesAbility(artId);
  const [graft, setGraft] = useState(false);
  const [graftPartner, setGraftPartner] = useState<string>();
  const [preserve, setPreserve] = useState(false);
  const [move, setMove] = useState(false);
  const [details, setDetails] = useState(false);
  const [presented, setPresented] = useState(false);
  const reducedMotion = useReducedMotion();
  const trophyMotion = useGainEntrance(reducedMotion || !presented);
  const now = state.nowMs;
  const bed = garden.beds.find(item => item.bedId === plant.bedId);
  const isPlant = kind === 'flora' || kind === 'titan';
  const warming = readyAtMs > now;
  const committed = plant.state === 'COMMITTED';
  const locked = state.pending || warming || committed;
  const sterileGhost = gene === 'ghost';
  const live = state.mode === 'server';
  const lantern = garden.lanternBedId === plant.bedId;
  const fertilizerCount = live
    ? (state.server?.snapshot.items.filter(i => i.itemId === 'speed_grow_fertilizer').reduce((s, i) => s + i.quantity, 0) ?? 0)
    : 1;
  const growthTotal = plant.plantedAtMs != null && readyAtMs > plant.plantedAtMs ? readyAtMs - plant.plantedAtMs : 1;
  const growthPct = warming ? Math.min(98, Math.max(4, Math.round(((now - (plant.plantedAtMs ?? now)) / growthTotal) * 100))) : 100;
  const model = useMemo(() => isPlant ? inspectValues(state, plant, forecast) : null, [state, plant, forecast, isPlant]);
  const eventOptions = model?.values ?? [];
  const ratios = (value: number) => value.toFixed(2) + '×';
  const sun = ' ' + sunGlyph;
  const star = ' ✦';
  const readableBankAppraisal = useMemo(() => {
    if (!model) return '';
    const min = Math.min(...model.nowAppraisal);
    const max = Math.max(...model.nowAppraisal);
    if (min === max) return `${amount(min)}${star}`;
    const typicalHigh = Math.min(max, Math.round(min * 3));
    return `Est. ${amount(min)}–${amount(typicalHigh)}${star}`;
  }, [model]);
  const hasGiantUpside = !!model && Math.max(...model.nowAppraisal) > Math.min(...model.nowAppraisal) * 3;
  const readableRiskAppraisal = useMemo(() => {
    const vals = eventOptions.map(item => item.expectedAppraisal);
    if (!vals.length) return '';
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    if (min === max) return `${amount(min)}${star}`;
    return `Est. ${amount(min)}–${amount(Math.min(max, Math.round(min * 3)))}${star}`;
  }, [eventOptions]);
  const shatterRisk = actualShatterPercent((model?.plan?.shatterProbability ?? 0) * 100, plant.glassShell);
  const occupied = occupiedBeds(garden.beds, garden.plants);
  const otherOccupied = occupiedBeds(garden.beds, garden.plants.filter(item => item.plantId !== plantId));
  const unlocked = new Set(garden.beds.map(target => target.cell));
  const destinations = garden.beds.filter(target => {
    if (occupied.has(target.cell)) return false;
    if (kind !== 'titan') return true;
    if (target.cell % garden.columns === garden.columns - 1) return false;
    return [target.cell + 1, target.cell + garden.columns, target.cell + garden.columns + 1]
      .every(cell => unlocked.has(cell) && !otherOccupied.has(cell));
  });
  return <Sheet visible title={title} onClose={close} onShow={() => setPresented(true)} scrollCue={isPlant} footer={isPlant ? <HarvestHold bed={bed?.number} shatterPercent={shatterRisk}
    {...(live ? { holdLabel: 'Riding it out' } : {})}
    harvestDisabled={locked} holdDisabled={state.pending || committed}
    onHarvest={() => perform({ type: 'harvest', plantId }, close)}
    onHold={() => live ? close() : perform({ type: 'hold', plantId }, close)} /> : undefined}>
    {error ? <Notice tone="danger">{error}</Notice> : null}
    <View style={styles.inspection}>
      <SwipeToHarvest enabled={isPlant && !locked} reducedMotion={reducedMotion}
        onHarvest={() => perform({ type: 'harvest', plantId }, close)}>
        <Surface tone="raised" style={[styles.specimenHero, { borderColor: colors.rarity[rarity] }]}>
          <View style={[styles.halo, { backgroundColor: colors.rarity[rarity] }]} />
          <SpecimenImage artId={artId} reactions={reactions} weightBucket={weightBucket} size={inspectSpecimenSize} placeholder
            gene={gene} genePattern={genePattern} />
        </Surface>
      </SwipeToHarvest>
      <View style={styles.identity}>
        <Badge label={displayName(rarity)} tone={rarity} />
        <GeneBadge gene={gene} latin />
        {ability && <Body>{ability}</Body>}
        <Label>Bed {bed?.number ?? '—'}</Label>
        {warming ? <Countdown label="Growth ready in" endsAtMs={readyAtMs} nowMs={now} /> :
          <Body>{committed ? 'Raid in progress' : plant.state === 'LOCKED' ? 'Raid inbound' : 'Fully grown'}</Body>}
        {isPlant && <Body muted>{strikes.length}/{WEATHER.maxStrikes} strikes · {plant.checksUsed}/{WEATHER.maxChecks} storms faced</Body>}
      </View>
    </View>
    {isPlant && !locked && <Body muted style={styles.swipeHint}>Swipe the specimen → to harvest</Body>}
    {isPlant && warming && <Surface tone="raised" style={styles.growthCard}>
      <View style={styles.bottleRow}>
        <Label style={{ color: colors.gold }}>Growing ({growthPct}%)</Label>
        <Countdown label="Ready in" endsAtMs={readyAtMs} nowMs={now} />
      </View>
      <View style={styles.growthTrack}><View style={[styles.growthFill, { width: `${growthPct}%` }]} /></View>
      <View style={styles.twoButtons}>
        <Button compact fill variant="secondary" icon="bolt"
          label={fertilizerCount > 0 ? `Speed Up −15m (×${fertilizerCount})` : 'Speed Up −15m (0)'}
          disabled={state.pending || committed || fertilizerCount <= 0}
          onPress={() => perform({ type: 'speedUp', plantId })} />
      </View>
      {!committed && <RewardedButton placement="incubator_boost" plantId={plantId} />}
    </Surface>}
    {isPlant && !warming && strikes.length >= RAID.beaconStacks && <Notice>
      Raid exposure ({strikes.length} storms) — rivals can raid up to {RAID.reservePercent}% of this plant’s <CurrencyGlyph kind="suncoins" /> Suncoins until you Harvest.
    </Notice>}
    {isPlant ? <>
      {model && <>
        <Body muted><CurrencyText>{`Harvest now to bank ${sunGlyph} Suncoins and a ✦ Trophy, or hold for the next storm’s multiplier.`}</CurrencyText></Body>
        <View style={[styles.comparison, stackComparison && styles.stackedComparison]}>
          <Surface style={[styles.value, stackComparison && styles.stackedValue]}>
            <Label>BANK</Label>
            <Animated.View style={trophyMotion}>
              <Title numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.72} style={styles.heroValue}>
                <CurrencyText>{readableBankAppraisal}</CurrencyText>
              </Title>
            </Animated.View>
            {hasGiantUpside && <Body muted style={styles.caption}>Giant roll possible</Body>}
            <Body muted style={styles.caption}><CurrencyText>{rangeLabel(model.nowSuncoins, sun)}</CurrencyText>
              {model.estimateBeforeDeductions && !model.authoritativeHarvest ? ' before raid cut' : ' on harvest'}</Body>
          </Surface>
          <Surface style={[styles.value, stackComparison && styles.stackedValue]}>
            <Label>RISK</Label>
            {model.plan && model.next ? <>
              <Title numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.72} style={styles.holdValue}>
                <CurrencyText>{readableRiskAppraisal}</CurrencyText>
              </Title>
              <Body muted style={styles.caption}>{displayName(model.next.weather)} · {localDate(model.next.atMs)}</Body>
              <Body style={styles.caption}>{amount(shatterRisk)}% shatter chance</Body>
              {gene === 'ghost' && <Body muted style={styles.caption}>{ghostFragilityNote}</Body>}
              <View style={styles.meter} importantForAccessibility="no-hide-descendants">
                <View style={[styles.meterFill, { width: `${shatterRisk}%` }]} />
              </View>
            </> : <Body muted style={styles.caption}>No storms headed for this plant yet.</Body>}
          </Surface>
        </View>
        <Button label={details ? 'Hide details' : 'Show details'} icon="chevron" variant="quiet" compact
          onPress={() => setDetails(value => !value)} />
        {details && <>
          <OddsRow label="Weight" value={rangeLabel(model.weights.map(weight => weight / 1000), ' kg', n =>
            n.toLocaleString([], { maximumFractionDigits: 3 }))} />
          {!!strikes.length && <Body>{strikes.map(displayName).join(' → ')}</Body>}
          {!!reactions.length && <Body>{reactions.map(displayName).join(' · ')}</Body>}
          {plant.glassShell && <Body>Glass Shell ready</Body>}
          {model.plan && <>
            <Body>{model.plan.reaction.id ? displayName(model.plan.reaction.id) : 'No reaction'}</Body>
            {plant.glassShell && <OddsRow label="Chance your Glass Shell breaks"
              value={amount(model.plan.shatterProbability * 100) + '%'} />}
            {model.overload && <Body muted>Overload weighs your plant twice and keeps the heavier one.</Body>}
            <OddsRow label="Average value change"
              value={rangeLabel(eventOptions.flatMap(item => item.appraisalRatio === null ? [] : [item.appraisalRatio]), '', ratios)} />
            <OddsRow label="Average Suncoins after the storm" value={rangeLabel(eventOptions.map(item => item.expectedSuncoins), sun)}
              detail={rangeLabel(eventOptions.flatMap(item => item.suncoinRatio === null ? [] : [item.suncoinRatio]), '', ratios)} />
            <Body muted>{model.estimateBeforeDeductions ? 'You’ll get less if raiders already took a cut.' : 'Assumes nobody raids you first.'}</Body>
          </>}
        </>}
      </>}
      {bed && <View style={styles.destination}>
        <Label>Overnight hold</Label>
        <Body muted>While you’re away, storms strike this bed without asking. It can also be raided during Quiet Hours.</Body>
        <Button label={bed.overnightRiskHold ? 'Stop overnight hold' : 'Hold overnight'}
          disabled={state.pending} variant="quiet" onPress={() => perform({ type: 'setOvernight', bed: bed.number, enabled: !bed.overnightRiskHold })} />
      </View>}
      {live && <View style={styles.destination}>
        <Body muted>Preserve displays this plant forever in your Trophy Dome (no <CurrencyGlyph kind="suncoins" /> payout). Graft fuses two grown plants into one.</Body>
        <View style={styles.twoButtons}>
          <Button label={preserve ? 'Preserve now' : 'Preserve'} variant="quiet" disabled={locked || preserve && model?.repayment === undefined}
            onPress={() => preserve ? perform({ type: 'preserve', plantId }, close) : setPreserve(true)} />
          <Button label="Graft" variant="quiet" disabled={locked || sterileGhost} onPress={() => setGraft(value => !value)} />
        </View>
        {sterileGhost && <Body muted>{ghostSterileNote}</Body>}
      </View>}
      {preserve && <Body muted>{model?.repayment === undefined ? 'You can’t preserve this yet. Check back soon.'
        : <>You’ll pay back {model.repayment.toLocaleString()} <CurrencyGlyph kind="suncoins" /> that raiders took.</>}</Body>}
      {graft && !sterileGhost && <>
        <Label>Pick a plant to graft with</Label>
        <Body muted>Grafting uses up both plants. You also pay back what raiders took.</Body>
        {eligibleGraftPartners(garden.plants, plantId, now).map(other =>
          <View key={other.plantId}>
            <Button label={displayName(speciesArtId(other.speciesId, other.rarity))} variant="secondary"
              disabled={state.pending} onPress={() => setGraftPartner(other.plantId)} />
            {graftPartner === other.plantId && (model?.repayment === undefined || other.releasedTransfers === undefined
              ? <Body muted>You can’t graft these yet. Check back soon.</Body>
              : <Button label={<>Graft · Pay back {amount(model.repayment + other.releasedTransfers)} <CurrencyGlyph kind="suncoins" /></>}
                disabled={locked} onPress={() => perform({ type: 'graft', plantId, partnerPlantId: other.plantId }, close)} />)}
          </View>)}
      </>}
      {bed && <>
        <Label>Black Lantern</Label>
        <Body muted>Light one bed for an exclusive frame. Rivals can raid it at {RAID.lantern.beaconStacks} strikes.
          They can take {RAID.reservePercent}% right away, up to {RAID.lantern.totalReservePercent}% once you harvest.
          If it shatters, or you preserve or graft it, they lose the extra.</Body>
        <Button label={lantern ? 'Extinguish Black Lantern' : 'Light Black Lantern'} disabled={state.pending} variant="quiet"
          onPress={() => perform({ type: 'setLantern', bed: bed.number, enabled: !lantern })} />
      </>}
    </> : <Body muted>{kind === 'copper_reed' ? 'Sends lightning ' + (plant.redirect ? compass[plant.redirect] : 'to the bed you picked') :
      kind === 'mist_fern' ? 'Makes nearby plants Wet if they haven’t been struck.' : 'Shelters the bed downwind from storms.'}</Body>}
    {bed && <View style={styles.destination}>
      <Button label="Move" onPress={() => setMove(value => !value)} variant="quiet"
        disabled={state.pending || committed || (live && state.connection !== 'online')} />
      {move && (destinations.length ? <View style={styles.twoButtons}>{destinations.map(target =>
        <Button key={target.bedId} label={'Bed ' + target.number} variant="secondary" disabled={state.pending}
          cue={false} onPress={() => perform({ type: 'move', fromBed: bed.number, toBed: target.number }, close)} />)}
      </View> : <Body muted>No open bed fits this.</Body>)}
    </View>}
  </Sheet>;
}

const styles = StyleSheet.create({
  section: { gap: 3, borderBottomColor: colors.trace, borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 6 },
  bands: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 10, rowGap: 2 },
  band: { fontSize: 15 },
  specimenHero: { width: 152, height: 144, justifyContent: 'center', alignItems: 'center', borderWidth: 1 },
  halo: { position: 'absolute', width: 116, height: 116, borderRadius: 58, opacity: 0.14 },
  comparison: { flexDirection: 'row', gap: 8 },
  stackedComparison: { flexDirection: 'column' },
  value: { flex: 1, minWidth: 0, padding: 8, gap: 4 },
  stackedValue: { flex: 0 },
  heroValue: { color: colors.gold, fontSize: 22 },
  holdValue: { color: colors.text, fontSize: 21 },
  caption: { fontSize: 13, lineHeight: 17 },
  meter: { height: 6, borderRadius: 3, backgroundColor: colors.deep, overflow: 'hidden' },
  meterFill: { height: 6, backgroundColor: colors.crimson },
  timeline: { flexDirection: 'row', gap: 8, paddingVertical: 2 },
  timelineCard: {
    width: 90, padding: 8, alignItems: 'center', gap: 4, borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace,
  },
  timelineActive: { borderColor: colors.gold, borderWidth: 1.5 },
  timelineTime: { fontSize: 11, letterSpacing: 0.6 },
  timelineName: { fontSize: 13, textAlign: 'center' },
  windChip: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  timelineWind: { fontSize: 11, letterSpacing: 0.4 },
  bottleCard: { padding: 10, gap: 8, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.brass },
  bottleHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  bottleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  primePill: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace, gap: 2 },
  growthCard: { padding: 10, gap: 8, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.brass },
  growthTrack: { height: 7, borderRadius: 4, backgroundColor: colors.deep, overflow: 'hidden' },
  growthFill: { height: '100%', backgroundColor: colors.emerald },
  destination: { gap: 8 },
  inspection: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  identity: { flex: 1, gap: 3 },
  twoButtons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  swipeHint: { fontSize: 12, letterSpacing: 0.4 },
});
