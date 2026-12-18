import { RAID, WEATHER, utcDay, type BottleState, type Wind } from '@bloomshock/engine';
import { useMemo, useState } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import Animated from 'react-native-reanimated';
import { useRewardedAd } from '../ads/useRewardedAd';
import type { GardenAction } from '../game/local-garden';
import type { GardenPrompt, GardenStore } from '../game/store';
import type { localForecast } from '../game/weather';
import { artReactions, displayName, speciesAbility, speciesArtId } from '../renderer/species';
import { SpecimenImage } from '../renderer/SpecimenImage';
import { useGainEntrance } from '../renderer/AppraisalPop';
import { Badge, Body, Button, Countdown, CurrencyText, Label, Notice, OddsRow, Sheet, Surface, Title } from '../ui';
import { colors } from '../theme';
import { amount, compass, inspectValues, occupiedBeds, rangeLabel, sunGlyph, type PlantView } from './view';
import { HarvestHold } from './HarvestHold';
import { reactionsFromStrikes } from './occupants';
import { actualShatterPercent } from './risk';
import { useReducedMotion } from './preferences';
import { revealedBucket } from '../renderer/breakage';

export const inspectSpecimenSize = 140;

export function inspectSpecimenArt({ kind, speciesId, rarity, strikes, weightGrams }: PlantView) {
  return {
    artId: kind === 'titan' ? 'starfruit_titan' : speciesArtId(speciesId, rarity),
    reactions: artReactions(reactionsFromStrikes(strikes)),
    weightBucket: revealedBucket(strikes.length, weightGrams),
  };
}

type Forecast = ReturnType<typeof localForecast>;
export type Perform = (action: GardenAction, success?: () => void) => void;
const localDate = (time: number) => new Date(time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const oddsBand = (min: number, max: number) => min === max ? min + '%' : min + '–' + max + '%';

export function ForecastDetails({ forecast, now }: { readonly forecast: Forecast | null; readonly now: number }) {
  if (!forecast) return <Notice>Loading the forecast…</Notice>;
  return <>
    <View>
      <Label>Next {WEATHER.exactEpochs} forecasts</Label>
      {forecast.exact.map(epoch => <OddsRow key={epoch.epochId}
        label={displayName(epoch.weather) + ' · ' + compass[epoch.wind]} value={localDate(epoch.startsAtMs)} />)}
    </View>
    <View>
      <Label>Later odds</Label>
      {forecast.bands.map(epoch => <View key={epoch.epochId} style={styles.section}>
        <Body>{localDate(epoch.startsAtMs)}</Body>
        <View style={styles.bands}>{Object.entries(epoch.odds).map(([weather, band]) =>
          <Body key={weather} muted style={styles.band}>{displayName(weather)} {oddsBand(band.minPercent, band.maxPercent)}</Body>)}</View>
      </View>)}
    </View>
    <View>
      <Label>Guaranteed storms</Label>
      {forecast.primeWindows.map(window => <OddsRow key={window.startsAtMs}
        label={new Date(window.startsAtMs).toDateString() === new Date(now).toDateString() ? 'Today' :
          new Date(window.startsAtMs).toLocaleDateString([], { weekday: 'long' })}
        value={localDate(window.startsAtMs) + '–' + localDate(window.endsAtMs)} />)}
      <Body muted>A storm always hits at these times.</Body>
    </View>
  </>;
}

export function LoginDecision({ prompt }: { readonly prompt: GardenPrompt }) {
  return <>
    <Body>{displayName(prompt.weather)} · {prompt.reaction ? displayName(prompt.reaction) : 'No reaction'}</Body>
    <OddsRow label="Shatter chance" value={prompt.shatterPercent + '%'} />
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
    <Body muted>Bottle {WEATHER.bottle.dailyLimit} storm a day. It keeps for {WEATHER.bottle.expiryHours} hours.</Body>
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
  const { artId, reactions, weightBucket } = useMemo(() => inspectSpecimenArt(plant), [plant]);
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
  const live = state.mode === 'server';
  const lantern = garden.lanternBedId === plant.bedId;
  const model = useMemo(() => isPlant ? inspectValues(state, plant, forecast) : null, [state, plant, forecast, isPlant]);
  const eventOptions = model?.values ?? [];
  const ratios = (value: number) => value.toFixed(2) + '×';
  const sun = ' ' + sunGlyph;
  const star = ' ✦';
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
      <Surface tone="raised" style={[styles.specimenHero, { borderColor: colors.rarity[rarity] }]}>
        <View style={[styles.halo, { backgroundColor: colors.rarity[rarity] }]} />
        <SpecimenImage artId={artId} reactions={reactions} weightBucket={weightBucket} size={inspectSpecimenSize} placeholder />
      </Surface>
      <View style={styles.identity}>
        <Badge label={displayName(rarity)} tone={rarity} />
        {ability && <Body>{ability}</Body>}
        <Label>Bed {bed?.number ?? '—'}</Label>
        {warming ? <Countdown label="Growth ready in" endsAtMs={readyAtMs} nowMs={now} /> :
          <Body>{committed ? 'Raid in progress' : plant.state === 'LOCKED' ? 'Raid inbound' : 'Fully grown'}</Body>}
        {isPlant && <Body muted>{strikes.length}/{WEATHER.maxStrikes} strikes · {plant.checksUsed}/{WEATHER.maxChecks} storms faced</Body>}
      </View>
    </View>
    {isPlant ? <>
      {model && <>
        <View style={[styles.comparison, stackComparison && styles.stackedComparison]}>
          <Surface style={[styles.value, stackComparison && styles.stackedValue]}>
            <Label>BANK</Label>
            <Animated.View style={trophyMotion}>
              <Title style={styles.heroValue}><CurrencyText>{rangeLabel(model.nowAppraisal, star)}</CurrencyText></Title>
            </Animated.View>
            <Body muted><CurrencyText>{rangeLabel(model.nowSuncoins, sun)}</CurrencyText>
              {model.estimateBeforeDeductions && !model.authoritativeHarvest ? ' before raiders take their cut' : ' on harvest'}</Body>
          </Surface>
          <Surface style={[styles.value, stackComparison && styles.stackedValue]}>
            <Label>RISK</Label>
            {model.plan && model.next ? <>
              <Title style={styles.holdValue}><CurrencyText>{rangeLabel(eventOptions.map(item => item.expectedAppraisal), star)}</CurrencyText></Title>
              <Body muted>{displayName(model.next.weather)} · {localDate(model.next.atMs)} · Average value</Body>
              <Body>{amount(shatterRisk)}% shatter chance</Body>
              <View style={styles.meter} importantForAccessibility="no-hide-descendants">
                <View style={[styles.meterFill, { width: `${shatterRisk}%` }]} />
              </View>
            </> : <Body muted>No storms headed for this plant yet.</Body>}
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
      {warming && !committed && <RewardedButton placement="incubator_boost" plantId={plantId} />}
      {live && <View style={styles.twoButtons}>
        <Button label={preserve ? 'Preserve now' : 'Preserve'} variant="quiet" disabled={locked || preserve && model?.repayment === undefined}
          onPress={() => preserve ? perform({ type: 'preserve', plantId }, close) : setPreserve(true)} />
        <Button label="Graft" variant="quiet" disabled={locked} onPress={() => setGraft(value => !value)} />
      </View>}
      {preserve && <Body muted>{model?.repayment === undefined ? 'You can’t preserve this yet. Check back soon.'
        : `You’ll pay back ${model.repayment.toLocaleString()} ${sunGlyph} that raiders took.`}</Body>}
      {graft && <>
        <Label>Pick a plant to graft with</Label>
        <Body muted>Grafting uses up both plants. You also pay back what raiders took.</Body>
        {garden.plants.filter(other => other.plantId !== plantId && (other.kind === 'titan' || other.kind === 'flora') &&
          other.state !== 'COMMITTED' && other.readyAtMs <= now).map(other =>
          <View key={other.plantId}>
            <Button label={displayName(speciesArtId(other.speciesId, other.rarity))} variant="secondary"
              disabled={state.pending} onPress={() => setGraftPartner(other.plantId)} />
            {graftPartner === other.plantId && (model?.repayment === undefined || other.releasedTransfers === undefined
              ? <Body muted>You can’t graft these yet. Check back soon.</Body>
              : <Button label={`Graft · Pay back ${amount(model.repayment + other.releasedTransfers)} ${sunGlyph}`}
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
  heroValue: { color: colors.gold, fontSize: 27 },
  holdValue: { color: colors.text, fontSize: 25 },
  meter: { height: 6, borderRadius: 3, backgroundColor: colors.deep, overflow: 'hidden' },
  meterFill: { height: 6, backgroundColor: colors.crimson },
  destination: { gap: 8 },
  inspection: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  identity: { flex: 1, gap: 3 },
  twoButtons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
