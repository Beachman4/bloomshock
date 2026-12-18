import { SKU_REGISTRY } from '@bloomshock/engine';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { playCue } from '../audio/manager';
import { haptic } from '../platform/haptics';
import { api, gardenStore, useGarden } from '../game/native-store';
import { selectEpicSelector } from '../game/store';
import { SpecimenImage } from '../renderer/SpecimenImage';
import { displayName } from '../renderer/species';
import { colors, space } from '../theme';
import { Badge, Body, Button, CurrencyGlyph, Notice, Sheet, Surface } from '../ui';
import { epicSelectorOptions, redeemEpicSelector } from './epic-selector';

const { duplicateDust } = SKU_REGISTRY.bs_starter_299.entitlements.epicSelector;

export function EpicSelector() {
  const inventoryId = useGarden(selectEpicSelector);
  const online = useGarden(state => state.mode === 'server' && state.connection === 'online');
  const seeds = useGarden(state => state.server?.snapshot.seeds);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const options = epicSelectorOptions(seeds ?? []);
  const choice = options.find(option => option.artId === picked);
  const redeem = () => {
    if (!inventoryId || !choice || busy) return;
    setBusy(true);
    setMessage('');
    void redeemEpicSelector(api, inventoryId, choice.speciesId).then(receipt => {
      playCue('shop_buy');
      haptic('success');
      setMessage(receipt.seedId ? `${displayName(choice.artId)} is in your seed tray.`
        : `You already had that seed, so you got ${receipt.duplicateDust} Dust.`);
      setOpen(false);
    }).catch(error => setMessage(error instanceof Error ? error.message : 'That didn’t work. Try again.'))
      // A lost reply can still have used the token. The refreshed inventory settles it either way.
      .finally(() => { void gardenStore.getState().sync().finally(() => setBusy(false)); });
  };
  if (!inventoryId && !message) return null;
  return <>
    {message !== '' && !open && <Notice>{message}</Notice>}
    {inventoryId && <Surface tone="raised" style={styles.card}>
      <Badge label="Epic" tone="epic" />
      <Body>You have an Epic pick waiting. Choose any launch Epic seed.</Body>
      <Button label="Choose your Epic" disabled={!online || busy} onPress={() => { setMessage(''); setOpen(true); }} />
    </Surface>}
    <Sheet visible={open && !!inventoryId} title="Choose your Epic" onClose={() => setOpen(false)}
      footer={<Button label={busy ? 'Claiming…' : choice ? `Claim ${displayName(choice.artId)}` : 'Pick a plant'} cue={false}
        disabled={!online || busy || !choice} onPress={redeem} />}>
      <Body muted>One pick, yours to plant. It can’t be undone.</Body>
      {message !== '' && <Notice tone="danger">{message}</Notice>}
      <View style={styles.options}>
        {options.map(({ artId, duplicate }) => {
          const selected = artId === picked;
          return <Pressable key={artId} accessibilityRole="radio" accessibilityState={{ selected }} accessibilityLabel={displayName(artId)}
            onPress={() => { playCue('ui_tap'); setPicked(artId); }} style={[styles.option, selected && styles.selected]}>
            <SpecimenImage artId={artId} size={104} placeholder />
            <Body style={styles.name}>{displayName(artId)}</Body>
            {duplicate && <Body muted style={styles.name}>You have every copy. You’d get {duplicateDust} <CurrencyGlyph kind="dust" /> instead.</Body>}
          </Pressable>;
        })}
      </View>
    </Sheet>
  </>;
}

const styles = StyleSheet.create({
  card: { padding: 14, gap: 10 },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  option: { flexGrow: 1, flexBasis: '45%', alignItems: 'center', gap: space.xs, padding: space.sm, borderRadius: 8,
    borderWidth: 1, borderColor: colors.trace, backgroundColor: colors.deep },
  selected: { borderColor: colors.gold },
  name: { textAlign: 'center' },
});
