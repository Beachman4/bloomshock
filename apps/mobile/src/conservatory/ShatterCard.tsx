import { STRIKE_MATH } from '@bloomshock/engine';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { BackHandler, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { api } from '../game/native-store';
import { SpecimenImage } from '../renderer/SpecimenImage';
import { displayName } from '../renderer/species';
import { shatterMessage, type SharedImage } from '../share/message';
import { shareWithImage } from '../share/share';
import { colors, fonts, space } from '../theme';
import { Body, Button, CurrencyGlyph, Label, Notice, SurfaceBackdrop, Title } from '../ui';
import { RewardedButton } from './Details';
import { reactionsFromStrikes } from './occupants';
import { dareFeedback, decodeSentDares, type ShatterLoss } from './shatter';
import { amount } from './view';

export const sentDaresKey = (accountId: string | undefined) => ['sent-dares', accountId] as const;

/** Without a signed-in account there is no dare, no feedback and no ad. */
export function ShatterCard({ losses, accountId, replant, onReplant, onClose }: {
  readonly losses: readonly ShatterLoss[]; readonly accountId: string | undefined;
  /** The seed Plant again would use. */
  readonly replant: string | undefined; readonly onReplant: () => void; readonly onClose: () => void;
}) {
  const loss = losses[0]!;
  const { width, height } = useWindowDimensions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const image = useRef<Promise<SharedImage | undefined>>(undefined);
  const { plantId, artId, name, shatterPercent, appraisal, dareCode, strikes } = loss;
  useEffect(() => {
    let current = true;
    // Draw ahead of the tap. The card opens on a quiet screen, so this costs no visible frames.
    const timer = setTimeout(() => {
      image.current = import('../share/shatter-image').then(({ shatterImage }) => current
        ? shatterImage(plantId, { artId, name, shatterPercent, appraisal, dare: dareCode !== undefined, link: shatterMessage({ name, shatterPercent, dareCode })
          .split('\n').at(-1)!.replace(/^https:\/\//, '') }) : undefined)
        .catch(() => undefined);
    }, 120);
    return () => { current = false; clearTimeout(timer); };
  }, [plantId, artId, name, shatterPercent, appraisal, dareCode]);
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => { onClose(); return true; });
    return () => back.remove();
  }, [onClose]);
  const sent = useQuery({ queryKey: sentDaresKey(accountId), enabled: accountId !== undefined, staleTime: 15_000,
    queryFn: ({ signal }) => api.request('/v1/garden/dares', decodeSentDares, { signal }) });
  const answered = sent.data?.find(dare => dare.code === dareCode && dareFeedback(dare)) ?? sent.data?.find(dare => dareFeedback(dare));
  const share = () => {
    if (busy) return;
    setBusy(true);
    setError('');
    void (async () => {
      await shareWithImage(shatterMessage(loss), await image.current, dareCode === undefined ? 'Share the wreck' : 'Dare a friend');
    })().catch(() => setError('Couldn’t open sharing. Try again.')).finally(() => setBusy(false));
  };
  const art = Math.min(220, width * 0.56, height * 0.28);
  return <View style={styles.overlay} accessibilityViewIsModal>
    <SurfaceBackdrop tone="risk" />
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.content}>
        <Label style={styles.cause}>{displayName(loss.weather)} · {shatterPercent}% shatter</Label>
        <View style={styles.specimen}>
          <SpecimenImage artId={artId} reactions={reactionsFromStrikes(strikes)} size={art} placeholder />
        </View>
        <Title accessibilityLiveRegion="assertive" style={styles.gone}>GONE</Title>
        <Body style={styles.name}>{name}</Body>
        {appraisal !== undefined && <Body style={styles.lost} accessibilityLabel={`${amount(appraisal)} Trophy Appraisal lost`}>
          <CurrencyGlyph kind="appraisal" /> {amount(appraisal)}</Body>}
        {losses.length > 1 && <Body muted>And {losses.length - 1} more in the same storm.</Body>}
        {loss.salvage !== undefined && <View style={styles.salvage}>
          <Label>{STRIKE_MATH.shatterPayoutPercent}% salvaged</Label>
          <Body style={styles.saved}><CurrencyGlyph kind="suncoins" /> +{amount(loss.salvage)}</Body>
          {loss.bankSuncoins !== undefined && <Body muted>Banking first paid <CurrencyGlyph kind="suncoins" /> {amount(loss.bankSuncoins)}</Body>}
        </View>}
        {error !== '' && <Notice tone="danger">{error}</Notice>}
        <View style={styles.actions}>
          <Button label={replant ? 'Plant again' : 'Back to the garden'} icon="leaf" onPress={replant ? onReplant : onClose} cue={false} />
          {replant && <Body muted style={styles.note}>Free. Plants the {replant} from your tray.</Body>}
          <Button label={dareCode === undefined ? 'Share the wreck' : 'Dare a Friend'} icon="invite" variant="secondary" disabled={busy} onPress={share} />
          {answered && <Body style={styles.note} accessibilityLiveRegion="polite">
            {answered.code === dareCode ? '' : `Your ${answered.plantName} dare: `}{dareFeedback(answered)}
          </Body>}
          {accountId !== undefined && loss.seedAd && <RewardedButton placement="shatter_seed" plantId={plantId} />}
          {replant && <Button label="Not now" variant="quiet" compact onPress={onClose} />}
        </View>
      </ScrollView>
    </SafeAreaView>
  </View>;
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFillObject, zIndex: 4, backgroundColor: colors.obsidian },
  safe: { flex: 1 },
  content: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: space.lg, gap: space.sm },
  cause: { color: colors.amber, textAlign: 'center' },
  specimen: { opacity: 0.42 },
  gone: { fontSize: 84, lineHeight: 92, color: colors.crimson, textAlign: 'center' },
  name: { fontSize: 24, textAlign: 'center' },
  lost: { fontFamily: fonts.label, fontSize: 34, color: colors.text, textDecorationLine: 'line-through', textDecorationColor: colors.crimson },
  salvage: { alignItems: 'center', gap: 2, marginTop: space.sm },
  saved: { fontFamily: fonts.label, fontSize: 24, color: colors.gold },
  actions: { alignSelf: 'stretch', gap: space.sm, marginTop: space.md },
  note: { textAlign: 'center', fontSize: 16 },
});
