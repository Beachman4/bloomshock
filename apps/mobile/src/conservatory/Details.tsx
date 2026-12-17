import { RAID, WEATHER, utcDay, type BottleState, type Wind } from '@bloomshock/engine';
import { useMemo, useState } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { useRewardedAd } from '../ads/useRewardedAd';
import type { GardenAction } from '../game/local-garden';
import type { GardenPrompt, GardenStore } from '../game/store';
import type { localForecast } from '../game/weather';
import { artReactions, displayName, speciesArtId } from '../renderer/species';
import { SpecimenImage } from '../renderer/SpecimenImage';
import { Badge, Body, Button, Countdown, CurrencyText, Label, Notice, OddsRow, Sheet, Surface, Title } from '../ui';
import { colors } from '../theme';
import { amount, compass, inspectValues, occupiedBeds, rangeLabel, sunGlyph, type PlantView } from './view';
import { HarvestHold } from './HarvestHold';
import { reactionsFromStrikes } from './occupants';

export const inspectSpecimenSize = 140;

export function inspectSpecimenArt({ kind, speciesId, rarity, strikes }: PlantView) {
  return {
    artId: kind === 'titan' ? 'starfruit_titan' : speciesArtId(speciesId, rarity),
    reactions: artReactions(reactionsFromStrikes(strikes)),
  };
}

type Forecast = ReturnType<typeof localForecast>;
export type Perform = (action: GardenAction, success?: () => void) => void;
const localDate = (time: number) => new Date(time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const oddsBand = (min: number, max: number) => min === max ? min + '%' : min + '–' + max + '%';

export function ForecastDetails({ forecast, now }: { readonly forecast: Forecast | null; readonly now: number }) {
  if (!forecast) return <Notice>Forecast will appear after the weather feed syncs.</Notice>;
  return <>
    <View>
      <Label>Next {WEATHER.exactEpochs} epochs</Label>
      {forecast.exact.map(epoch => <OddsRow key={epoch.epochId}
        label={displayName(epoch.weather) + ' · ' + compass[epoch.wind]} value={localDate(epoch.startsAtMs)} />)}
    </View>
    <View>
      <Label>Probability bands</Label>
      {forecast.bands.map(epoch => <View key={epoch.epochId} style={styles.section}>
        <Body>{localDate(epoch.startsAtMs)}</Body>
        <View style={styles.bands}>{Object.entries(epoch.odds).map(([weather, band]) =>
          <Body key={weather} muted style={styles.band}>{displayName(weather)} {oddsBand(band.minPercent, band.maxPercent)}</Body>)}</View>
      </View>)}
    </View>
    <View>
      <Label>Prime Storm Windows</Label>
      {forecast.primeWindows.map(window => <OddsRow key={window.startsAtMs}
        label={new Date(window.startsAtMs).toDateString() === new Date(now).toDateString() ? 'Today' :
          new Date(window.startsAtMs).toLocaleDateString([], { weekday: 'long' })}
        value={localDate(window.startsAtMs) + '–' + localDate(window.endsAtMs)} />)}
      <Body muted>Storms are guaranteed in these windows.</Body>
    </View>
  </>;
}

export function LoginDecision({ prompt }: { readonly prompt: GardenPrompt }) {
  return <>
    <Body>{displayName(prompt.weather)} · {prompt.reaction ? displayName(prompt.reaction) : 'Neutral reaction'}</Body>
    <OddsRow label="Shatter chance" value={prompt.shatterPercent + '%'} />
    {!!prompt.interceptPercent && <OddsRow label="Glass Shell break chance" value={prompt.interceptPercent + '%'} />}
  </>;
}

export function BottleDetails({ bottle, jar, forecast, now, pending, perform, close }: {
  readonly bottle: BottleState | undefined; readonly jar: NonNullable<BottleState['jar']> | null; readonly forecast: Forecast | null; readonly now: number;
  readonly pending: boolean; readonly perform: Perform; readonly close: () => void;
}) {
  const [wind, setWind] = useState<Wind>('N');
  const usedToday = (bottle?.lastBottledDay ?? -1) >= utcDay(now);
  return <>
    <Body muted>{WEATHER.bottle.dailyLimit} capture per UTC day. Bottled storms expire after {WEATHER.bottle.expiryHours} hours.</Body>
    {jar ? <>
      <Label>{displayName(jar.weather)} in storage</Label>
      <Countdown label="Bottle expires in" endsAtMs={jar.expiresAtMs} nowMs={now} />
    </> : <Button label="Capture current storm" disabled={pending || !forecast?.current || forecast.current.weather === 'clear' || usedToday}
      cue={false} onPress={() => perform({ type: 'captureBottle' })} />}
    {usedToday && !jar && <Body muted>Today's capture has been used.</Body>}
    {!jar && forecast?.current.weather === 'clear' && <Body muted>Wait for active storm weather to capture it.</Body>}
    <Label>Unleash from</Label>
    <View style={styles.twoButtons}>
      {WEATHER.winds.map(direction => <Button key={direction} label={compass[direction]}
        variant={wind === direction ? 'primary' : 'quiet'} onPress={() => setWind(direction)} />)}
    </View>
    {bottle === undefined && <Body muted>Jar status loads from your bottle activity.</Body>}
    <Button label="Unleash bottled storm" variant="secondary" disabled={pending || (!jar && bottle !== undefined)}
      cue={false} onPress={() => perform({ type: 'unleashBottle', wind }, close)} />
  </>;
}

export function RewardedButton({ placement, plantId }: { placement: 'incubator_boost' | 'harvest_bonus'; plantId?: string }) {
  const ad = useRewardedAd(placement, plantId);
  if (!ad.available) return null;
  return <>
    <Button icon="gift" variant="secondary" label={placement === 'incubator_boost' ? 'Watch ad to boost growth' : 'Watch ad for harvest bonus'}
      disabled={ad.status === 'loading' || ad.status === 'showing'} onPress={() => { void ad.show(); }} />
    {ad.error && <Notice tone="danger">{ad.error}</Notice>}
    {ad.status === 'pending' && !ad.error && <Body muted>Reward verification pending.</Body>}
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
  const { artId, reactions } = useMemo(() => inspectSpecimenArt(plant), [plant]);
  const [graft, setGraft] = useState(false);
  const [graftPartner, setGraftPartner] = useState<string>();
  const [preserve, setPreserve] = useState(false);
  const [move, setMove] = useState(false);
  const [details, setDetails] = useState(false);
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
  const shatterRisk = (plant.glassShell ? 0 : model?.plan?.shatterProbability ?? 0) * 100;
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
  return <Sheet visible title={title} onClose={close} scrollCue={isPlant} footer={isPlant ? <HarvestHold bed={bed?.number}
    harvestDisabled={locked} holdDisabled={state.pending || committed}
    onHarvest={() => perform({ type: 'harvest', plantId }, close)}
    onHold={() => live ? close() : perform({ type: 'hold', plantId }, close)} /> : undefined}>
    {error ? <Notice tone="danger">{error}</Notice> : null}
    <View style={styles.inspection}>
      <Surface tone="raised" style={[styles.specimenHero, { borderColor: colors.rarity[rarity] }]}>
        <View style={[styles.halo, { backgroundColor: colors.rarity[rarity] }]} />
        <SpecimenImage artId={artId} reactions={reactions} size={inspectSpecimenSize} placeholder />
      </Surface>
      <View style={styles.identity}>
        <Badge label={displayName(rarity)} tone={rarity} />
        <Label>Bed {bed?.number ?? '—'}</Label>
        {warming ? <Countdown label="Growth ready in" endsAtMs={readyAtMs} nowMs={now} /> :
          <Body>{committed ? 'Raid in progress' : plant.state === 'LOCKED' ? 'Raid inbound' : 'Mature'}</Body>}
        {isPlant && <Body muted>{strikes.length}/{WEATHER.maxStrikes} strikes · {plant.checksUsed}/{WEATHER.maxChecks} checks</Body>}
      </View>
    </View>
    {isPlant ? <>
      {model && <>
        <View style={[styles.comparison, stackComparison && styles.stackedComparison]}>
          <Surface style={[styles.value, stackComparison && styles.stackedValue]}>
            <Label>Harvest now</Label>
            <Title style={styles.heroValue}><CurrencyText>{rangeLabel(model.nowAppraisal, star)}</CurrencyText></Title>
            <Body muted><CurrencyText>{rangeLabel(model.nowSuncoins, sun)}</CurrencyText>
              {model.estimateBeforeDeductions && !model.authoritativeHarvest ? ' estimated before raid deductions' : ' on harvest'}</Body>
          </Surface>
          <Surface style={[styles.value, stackComparison && styles.stackedValue]}>
            <Label>If you hold</Label>
            {model.plan && model.next ? <>
              <Title style={styles.holdValue}><CurrencyText>{rangeLabel(eventOptions.map(item => item.expectedAppraisal), star)}</CurrencyText></Title>
              <Body muted>{displayName(model.next.weather)} · {localDate(model.next.atMs)} · Expected appraisal</Body>
              <Body>{amount(shatterRisk)}% shatter chance</Body>
              <View style={styles.meter} importantForAccessibility="no-hide-descendants">
                <View style={[styles.meterFill, { width: `${shatterRisk}%` }]} />
              </View>
            </> : <Body muted>No eligible strike in the exact forecast for this layout.</Body>}
          </Surface>
        </View>
        <Button label={details ? 'Hide appraisal details' : 'Appraisal details'} icon="chevron" variant="quiet" compact
          onPress={() => setDetails(value => !value)} />
        {details && <>
          <OddsRow label="Weight" value={rangeLabel(model.weights.map(weight => weight / 1000), ' kg', n =>
            n.toLocaleString([], { maximumFractionDigits: 3 }))} />
          {!!strikes.length && <Body>{strikes.map(displayName).join(' → ')}</Body>}
          {!!reactions.length && <Body>{reactions.map(displayName).join(' · ')}</Body>}
          {plant.glassShell && <Body>Glass Shell ready</Body>}
          {model.plan && <>
            <Body>{model.plan.reaction.id ? displayName(model.plan.reaction.id) : 'Neutral reaction'}</Body>
            {plant.glassShell && <OddsRow label="Glass Shell break chance"
              value={amount(model.plan.shatterProbability * 100) + '%'} />}
            {model.overload && <Body muted>Overload draws a second weight and keeps the heavier result.</Body>}
            <OddsRow label="Expected appraisal multiplier"
              value={rangeLabel(eventOptions.flatMap(item => item.appraisalRatio === null ? [] : [item.appraisalRatio]), '', ratios)} />
            <OddsRow label="Expected Suncoins after strike" value={rangeLabel(eventOptions.map(item => item.expectedSuncoins), sun)}
              detail={rangeLabel(eventOptions.flatMap(item => item.suncoinRatio === null ? [] : [item.suncoinRatio]), '', ratios)} />
            <Body muted>{model.estimateBeforeDeductions ? 'Forecast Suncoins are estimated before raid deductions.' : 'Forecast Suncoins assume no new raid.'}</Body>
          </>}
        </>}
      </>}
      {bed && <View style={styles.destination}>
        <Label>Overnight Risk Hold</Label>
        <Body muted>Arms automatic strike rolls for this bed while you’re away.</Body>
        <Button label={bed.overnightRiskHold ? 'Disarm overnight hold' : 'Arm overnight hold'}
          disabled={state.pending} variant="quiet" onPress={() => perform({ type: 'setOvernight', bed: bed.number, enabled: !bed.overnightRiskHold })} />
      </View>}
      {warming && !committed && <RewardedButton placement="incubator_boost" plantId={plantId} />}
      {live && <View style={styles.twoButtons}>
        <Button label={preserve ? 'Confirm preserve' : 'Preserve'} variant="quiet" disabled={locked || preserve && model?.repayment === undefined}
          onPress={() => preserve ? perform({ type: 'preserve', plantId }, close) : setPreserve(true)} />
        <Button label="Graft" variant="quiet" disabled={locked} onPress={() => setGraft(value => !value)} />
      </View>}
      {preserve && <Body muted>{model?.repayment === undefined ? 'Preserve is unavailable until the server provides the exact raid repayment.'
        : `Raid repayment for preserving ${model.repayment.toLocaleString()} ${sunGlyph}.`}</Body>}
      {graft && <>
        <Label>Choose a specimen to graft with</Label>
        <Body muted>Grafting consumes both specimens and repays any released raid transfers.</Body>
        {garden.plants.filter(other => other.plantId !== plantId && (other.kind === 'titan' || other.kind === 'flora') &&
          other.state !== 'COMMITTED' && other.readyAtMs <= now).map(other =>
          <View key={other.plantId}>
            <Button label={displayName(speciesArtId(other.speciesId, other.rarity))} variant="secondary"
              disabled={state.pending} onPress={() => setGraftPartner(other.plantId)} />
            {graftPartner === other.plantId && (model?.repayment === undefined || other.releasedTransfers === undefined
              ? <Body muted>Graft is unavailable until the server provides both exact raid repayments.</Body>
              : <Button label={`Confirm graft · ${amount(model.repayment + other.releasedTransfers)} ${sunGlyph} raid repayment`}
                disabled={locked} onPress={() => perform({ type: 'graft', plantId, partnerPlantId: other.plantId }, close)} />)}
          </View>)}
      </>}
      {bed && <>
        <Label>Black Lantern</Label>
        <Body muted>One bed. Beacons at {RAID.lantern.beaconStacks} strikes for an exclusive frame.
          A full raid can transfer {RAID.reservePercent}% immediately and claim the rest up to {RAID.lantern.totalReservePercent}% on harvest.
          Shatter, Preserve, and Graft void the extra claim.</Body>
        <Button label={lantern ? 'Extinguish Black Lantern' : 'Light Black Lantern'} disabled={state.pending} variant="quiet"
          onPress={() => perform({ type: 'setLantern', bed: bed.number, enabled: !lantern })} />
      </>}
    </> : <Body muted>{kind === 'copper_reed' ? 'Redirects Lightning toward ' + (plant.redirect ? compass[plant.redirect] : 'the chosen neighboring bed') :
      kind === 'mist_fern' ? 'Applies Wet to adjacent specimens with no strikes.' : 'Shields one leeward bed from weather.'}</Body>}
    {bed && <View style={styles.destination}>
      <Button label="Move specimen" onPress={() => setMove(value => !value)} variant="quiet"
        disabled={state.pending || committed || (live && state.connection !== 'online')} />
      {move && (destinations.length ? <View style={styles.twoButtons}>{destinations.map(target =>
        <Button key={target.bedId} label={'Bed ' + target.number} variant="secondary" disabled={state.pending}
          cue={false} onPress={() => perform({ type: 'move', fromBed: bed.number, toBed: target.number }, close)} />)}
      </View> : <Body muted>No open destination fits this specimen.</Body>)}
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
