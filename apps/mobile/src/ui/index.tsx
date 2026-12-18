import { CURRENCIES, type Currency as CurrencyKind } from '@bloomshock/engine';
import { createContext, memo, useContext, useEffect, useMemo, useRef, type PropsWithChildren, type ReactElement, type ReactNode } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewProps, type TextProps } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import { scheduleOnRN } from 'react-native-worklets';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { playCue } from '../audio/manager';
import type { CueId } from '../audio/cues';
import { useGarden } from '../game/native-store';
import { selectOffline } from '../game/store';
import { showFirstFrame } from '../platform/first-frame';
import { colors, fonts, space, useGlyphFont } from '../theme';

import { Icon, type IconName } from './icons';
import { Surface, SurfaceBackdrop, surfaceFills } from './surface';
import { ScrollFade, useScrollEdges } from './scroll-fade';

export { Icon, type IconName } from './icons';
export { Surface, SurfaceBackdrop } from './surface';
export { ScrollFade, useScrollEdges } from './scroll-fade';

export const TabSceneContext = createContext(false);

// Keep the Android gesture area clear when the reported bottom inset is zero.
export function navigationBottomInset(bottom: number) {
  return Platform.OS === 'android' ? Math.max(bottom, 32) : bottom;
}

export const Screen = memo(function Screen({ children, scroll = true, gutter = space.lg, compact = false, onBack, onClose,
  pinnedHeader, scrollFade = false, statusBarScrim = false, scrollProps }: PropsWithChildren<{
  scroll?: boolean; gutter?: number; compact?: boolean; onBack?: () => void; onClose?: () => void;
  pinnedHeader?: ReactNode; scrollFade?: boolean; statusBarScrim?: boolean; scrollProps?: Pick<ScrollViewProps, 'onLayout' | 'onScroll'>;
}>) {
  const glyphsReady = useGlyphFont();
  const { top, bottom } = useSafeAreaInsets();
  const inTabs = useContext(TabSceneContext);
  if (!glyphsReady) return null;
  const padding = compact ? space.sm : space.lg;
  // The in-flow tab navigator already subtracts the tab bar and its safe inset.
  const contentStyle = [{
    paddingHorizontal: gutter, paddingTop: padding,
    paddingBottom: padding + (scrollFade ? space.lg : 0) + (inTabs || pinnedHeader ? 0 : navigationBottomInset(bottom)),
    gap: compact ? space.sm : space.md,
  }];
  const content = <>
    <ScreenHeader compact={compact} onBack={onBack} onClose={onClose} />
    {children}
  </>;
  return (
    <SafeAreaView style={styles.screen} edges={inTabs ? ['left', 'right'] : ['top', 'left', 'right']} onLayout={showFirstFrame}>
      <SurfaceBackdrop tone="screen" />
      {pinnedHeader != null && <View style={[styles.pinnedHeader, { paddingHorizontal: gutter }]}>{pinnedHeader}</View>}
      {scroll
        ? scrollFade || pinnedHeader != null || scrollProps
          ? <ScreenScroll fade={scrollFade} statusBarInset={statusBarScrim && pinnedHeader == null ? top : 0}
              contentContainerStyle={contentStyle} {...scrollProps}>{content}</ScreenScroll>
          : <ScrollView contentContainerStyle={contentStyle} keyboardShouldPersistTaps="handled">{content}</ScrollView>
        : <View style={[contentStyle, styles.fixedContent]}>{content}</View>}
      {pinnedHeader != null && <View pointerEvents="none" style={[styles.navigationScrim, { height: navigationBottomInset(bottom) }]} />}
    </SafeAreaView>
  );
});

function ScreenScroll({ children, fade, statusBarInset, contentContainerStyle, onScroll, onLayout }: PropsWithChildren<
  Pick<ScrollViewProps, 'onLayout' | 'onScroll' | 'contentContainerStyle'> & { fade: boolean; statusBarInset: number }
>) {
  const { edges, scrollProps } = useScrollEdges();
  return <View style={styles.fixedContent}>
    <ScrollView {...scrollProps} contentContainerStyle={contentContainerStyle} keyboardShouldPersistTaps="handled"
      onLayout={event => { scrollProps.onLayout?.(event); onLayout?.(event); }}
      onScroll={event => { if (fade) scrollProps.onScroll?.(event); onScroll?.(event); }}>
      {children}
    </ScrollView>
    {fade && <ScrollFade {...edges} statusBarInset={statusBarInset} />}
  </View>;
}

const ScreenHeader = memo(function ScreenHeader({ compact, onBack, onClose }: {
  compact: boolean; onBack: (() => void) | undefined; onClose: (() => void) | undefined;
}) {
  const offline = useGarden(selectOffline);
  const inTabs = useContext(TabSceneContext);
  if (!onBack && !onClose) return offline && !inTabs ? <OfflineLabel compact={compact} /> : null;
  return <View style={styles.screenHeader}>
    {onBack && <IconButton name="back" label="Back" onPress={onBack} />}
    {offline && <View style={styles.screenStatus}><OfflineLabel compact={compact} /></View>}
    {onClose && <View style={styles.screenClose}><IconButton name="close" label="Close" onPress={onClose} /></View>}
  </View>;
});

const IconButton = memo(function IconButton({ name, label, onPress, sound = true }: {
  name: IconName; label: string; onPress: () => void; sound?: boolean;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label}
    onPress={() => { if (sound) playCue('ui_tap'); onPress(); }}
    style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}>
    <Icon name={name} />
  </Pressable>;
});

export function Title({ style, ...props }: TextProps) {
  return <Text accessibilityRole="header" {...props} style={[styles.title, style]} />;
}

export function Body({ style, muted = false, ...props }: TextProps & { muted?: boolean }) {
  return <Text {...props} style={[styles.body, muted && styles.muted, style]} />;
}

export function Footnote({ style, ...props }: TextProps) {
  return <Body muted {...props} style={[styles.footnote, style]} />;
}

export function Label({ style, ...props }: TextProps) {
  return <Text {...props} style={[styles.label, style]} />;
}

export const Button = memo(function Button({ label, onPress, disabled = false, variant = 'primary', accessibilityHint, accessibilityLabel,
  compact, icon, fill, stacked, cue = 'ui_tap' }: {
  label: ReactNode; onPress: () => void; disabled?: boolean; compact?: boolean; accessibilityLabel?: string;
  variant?: 'primary' | 'secondary' | 'danger' | 'quiet' | 'risk' | 'emerald'; accessibilityHint?: string | undefined;
  icon?: IconName | ReactElement; fill?: boolean; stacked?: boolean; cue?: CueId | false;
}) {
  const disabledPrimary = disabled && variant === 'primary';
  const tone = disabledPrimary ? 'disabledPrimary' : variant === 'secondary' ? 'raised' : variant;
  const color = disabledPrimary ? colors.disabledBrassText
    : variant === 'risk' ? colors.amber
    : variant === 'primary' || variant === 'danger' || variant === 'emerald' ? colors.obsidian : colors.text;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} accessibilityHint={accessibilityHint}
      accessibilityLabel={accessibilityLabel} onPress={() => { if (cue) playCue(cue); onPress(); }} disabled={disabled}
      style={({ pressed }) => [styles.button, styles[variant], tone !== 'quiet' && surfaceFills[tone],
        compact && styles.compactButton, fill && styles.fill, stacked && styles.stackedButton,
        disabledPrimary ? styles.disabledPrimary : disabled && styles.disabled, pressed && styles.pressed]}>
      {typeof icon === 'string' ? <Icon name={icon} size={18} color={color} /> : icon}
      <Text numberOfLines={2} adjustsFontSizeToFit={!stacked} minimumFontScale={0.85}
        style={[styles.buttonLabel, compact && styles.compactLabel, stacked && styles.stackedLabel, { color }]}>
        {label}
      </Text>
    </Pressable>
  );
});

export const Panel = memo(function Panel({ children, heading }: PropsWithChildren<{ heading?: string }>) {
  return <Surface style={styles.panel}>{heading ? <Label>{heading}</Label> : null}{children}</Surface>;
});

type BadgeTone = keyof typeof colors.rarity | 'neutral' | 'brass' | 'gold' | 'emerald' | 'success' | 'danger' | 'amber' | 'risk';
const badgeColors: Record<BadgeTone, string> = {
  ...colors.rarity, neutral: colors.muted, brass: colors.brass, gold: colors.gold, emerald: colors.success,
  success: colors.success, danger: colors.crimson, amber: colors.amber, risk: colors.amber,
};

export function Badge({ label, tone = 'brass' }: { label: string; tone?: BadgeTone }) {
  const color = badgeColors[tone];
  return <Label style={[styles.badge, { color, borderColor: color }]}>{label}</Label>;
}

export function NpcBadge() {
  return <Badge label="NPC" tone="neutral" />;
}

export function NpcName({ name, style }: { name: string; style?: TextProps['style'] }) {
  return <View style={styles.npcName}>
    <Body style={[styles.npcText, style]}>{name.replace(/^\[NPC\]\s*/i, '').replace(/\s*\[NPC\]$/i, '')}</Body>
    <View style={styles.npcPill}><NpcBadge /></View>
  </View>;
}

export function SegmentedTabs<Key extends string>({ items, value, onChange }: {
  items: readonly { key: Key; label: string; icon: IconName }[];
  value: NoInfer<Key> | undefined; onChange: (key: NoInfer<Key>) => void;
}) {
  return <Surface tone="raised" style={styles.segments}>
    {items.map(({ key, label, icon }) => {
      const selected = key === value;
      const color = selected ? colors.gold : colors.muted;
      return <Pressable key={key} accessibilityRole="tab" accessibilityState={{ selected }} accessibilityLabel={label}
        onPress={() => { if (!selected) playCue('ui_tap'); onChange(key); }}
        style={({ pressed }) => [styles.segment, selected && styles.selectedSegment, pressed && styles.pressed]}>
        <Icon name={icon} size={22} color={color} />
        <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.segmentLabel, { color }]}>{label}</Text>
      </Pressable>;
    })}
  </Surface>;
}

export function formatCountdown(endsAtMs: number, nowMs: number): string {
  const seconds = Math.max(0, Math.ceil((endsAtMs - nowMs) / 1_000));
  const hours = Math.floor(seconds / 3_600);
  const minutes = Math.floor(seconds / 60) % 60;
  const rest = String(seconds % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

export function Countdown({ endsAtMs, nowMs, label = 'Time remaining' }: { endsAtMs: number; nowMs: number; label?: string }) {
  const display = formatCountdown(endsAtMs, nowMs);
  return <Body accessibilityLabel={`${label}, ${display}`} style={styles.timer}>{display}</Body>;
}

export const OddsRow = memo(function OddsRow({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <View style={styles.odds} accessibilityLabel={[label, value, detail].filter(Boolean).join(', ')} accessible>
      <SurfaceBackdrop />
      <View style={styles.oddsLabel}>
        <Body><CurrencyText>{label}</CurrencyText></Body>
        {detail ? <Body muted><CurrencyText>{detail}</CurrencyText></Body> : null}
      </View>
      <Body style={styles.oddsValue}><CurrencyText>{value}</CurrencyText></Body>
    </View>
  );
});

export function Sheet({ visible, title, onClose, onShow, onDismiss, children, footer, scrollCue = false, sound = true }: PropsWithChildren<{
  visible: boolean; title: string; onClose: () => void; onShow?: () => void; onDismiss?: (() => void) | undefined; footer?: ReactNode; scrollCue?: boolean; sound?: boolean;
}>) {
  const { edges, scrollProps } = useScrollEdges(scrollCue);
  const { bottom, left, right } = useSafeAreaInsets();
  const shown = useRef(false);
  const close = useMemo(() => () => {
    if (shown.current) {
      shown.current = false;
      if (sound) playCue('ui_close');
    }
    onClose();
  }, [onClose, sound]);
  useEffect(() => {
    if (visible || !shown.current) return;
    shown.current = false;
    if (sound) playCue('ui_close');
  }, [visible, sound]);
  // RNGH, not PanResponder: JS move-responders never claim inside an Android Modal. Same thresholds as before
  // (56 px, or 24 px at 650 px/s).
  const swipe = useMemo(() => Gesture.Pan().activeOffsetY(8).failOffsetX([-20, 20])
    .onEnd(({ translationY: dy, velocityY: vy }) => {
      if (dy >= 56 || (dy >= 24 && vy > 650)) scheduleOnRN(close);
    }), [close]);
  return (
    <Modal visible={visible} transparent onRequestClose={close} onDismiss={onDismiss} onShow={() => {
      if (!shown.current) {
        shown.current = true;
        if (sound) playCue('ui_open');
      }
      onShow?.();
    }} animationType="none">
      {/* Gesture handlers inside a Modal need their own root view on Android. */}
      <GestureHandlerRootView style={styles.gestureRoot}><View style={styles.scrim}>
        <View style={[styles.sheet, { paddingBottom: navigationBottomInset(bottom), paddingLeft: left, paddingRight: right }]}
          accessibilityViewIsModal>
          <SurfaceBackdrop tone="raised" />
          <GestureDetector gesture={swipe}><View style={styles.sheetHeader} collapsable={false}>
            <View style={styles.handle} />
            <View style={styles.sheetHeading}>
              <Title style={styles.sheetTitle}>{title}</Title>
              <IconButton name="close" label="Close" onPress={close} sound={false} />
            </View>
          </View></GestureDetector>
          <View style={styles.sheetScroll}>
            <ScrollView {...scrollProps} style={styles.sheetScroll} keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.sheetContent}>
              {children}
            </ScrollView>
            <ScrollFade {...edges} color={colors.panel} />
          </View>
          {scrollCue && <View style={styles.sheetScrollCue} pointerEvents="none"
            importantForAccessibility={edges.bottom ? 'auto' : 'no-hide-descendants'}>
            <Footnote style={!edges.bottom && styles.hiddenCue}>Scroll for more ↓</Footnote>
          </View>}
          {footer != null && <View style={styles.sheetFooter}>{footer}</View>}
        </View>
      </View></GestureHandlerRootView>
    </Modal>
  );
}

export function Notice({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'danger' }) {
  return <View accessibilityLiveRegion="polite" style={styles.notice}>
    <SurfaceBackdrop tone={tone === 'danger' ? 'risk' : 'raised'} />
    <Body>{children}</Body>
  </View>;
}

export function CurrencyGlyph({ kind }: { kind: CurrencyKind }) {
  const { glyph, name } = CURRENCIES[kind];
  return <Text accessibilityLabel={name} style={kind === 'dewdrops' ? styles.dropGlyph : undefined}>
    {kind === 'dewdrops' ? '\uE000' : glyph + '\uFE0E'}
  </Text>;
}

const currencyGlyphs = new Map<string, CurrencyKind>(
  (Object.keys(CURRENCIES) as CurrencyKind[]).map(kind => [CURRENCIES[kind].glyph, kind]),
);
const glyphPattern = new RegExp('(' + [...currencyGlyphs.keys()].join('|') + ')[\\uFE0E\\uFE0F]?', 'gu');

export function CurrencyText({ children }: { children: string }) {
  return <>{children.split(glyphPattern).map((fragment, index) => {
    const kind = currencyGlyphs.get(fragment);
    return kind ? <CurrencyGlyph key={index} kind={kind} /> : fragment;
  })}</>;
}

export function Currency({ kind, amount }: { kind: CurrencyKind; amount: number }) {
  const { name } = CURRENCIES[kind];
  const formatted = amount.toLocaleString();
  return <Body accessibilityLabel={`${formatted} ${name}`} style={styles.currency}><CurrencyGlyph kind={kind} /> {formatted}</Body>;
}

export const OfflineLabel = memo(function OfflineLabel({ compact = false }: { compact?: boolean }) {
  return <Label style={[styles.offline, compact && styles.compactOffline]}>Offline</Label>;
});

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.obsidian },
  fixedContent: { flex: 1 },
  screenHeader: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  pinnedHeader: { paddingVertical: space.sm, backgroundColor: colors.slate, borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.trace },
  navigationScrim: { backgroundColor: colors.obsidian,
    experimental_backgroundImage: `linear-gradient(180deg, ${colors.deep}, ${colors.obsidian})` },
  screenStatus: { flexShrink: 1 },
  screenClose: { marginLeft: 'auto' },
  iconButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center',
    backgroundColor: colors.deep, borderRadius: 5, borderColor: colors.trace, borderWidth: StyleSheet.hairlineWidth },
  title: { color: colors.text, fontFamily: fonts.title, fontSize: 41, fontVariant: ['tabular-nums'] },
  body: { color: colors.text, fontFamily: fonts.body, fontSize: 18, fontVariant: ['tabular-nums'] },
  muted: { color: colors.muted },
  footnote: { fontSize: 15 },
  label: { color: colors.brass, fontFamily: fonts.label, fontSize: 15, fontVariant: ['tabular-nums'],
    letterSpacing: 1.8, textTransform: 'uppercase' },
  button: { minHeight: 48, minWidth: 44, justifyContent: 'center', alignItems: 'center', flexDirection: 'row',
    gap: space.sm, paddingVertical: space.sm, paddingHorizontal: space.md, borderRadius: 6, borderWidth: 1 },
  primary: { backgroundColor: colors.gold, borderColor: colors.brass, borderTopColor: '#FFE7AF' },
  disabledPrimary: { borderColor: colors.trace, borderTopColor: '#665B49' },
  secondary: { backgroundColor: colors.panel, borderColor: colors.trace, borderTopColor: colors.brass },
  danger: { backgroundColor: colors.crimson, borderColor: colors.crimson },
  risk: { backgroundColor: colors.deep, borderColor: colors.crimson, borderTopColor: colors.amber },
  emerald: { backgroundColor: colors.emerald, borderColor: colors.emerald, borderTopColor: colors.success },
  quiet: { backgroundColor: 'transparent', borderColor: colors.trace },
  pressed: { opacity: 0.75 },
  disabled: { opacity: 0.5 },
  fill: { flex: 1 },
  buttonLabel: { flexShrink: 1, fontFamily: fonts.label, fontSize: 19, fontVariant: ['tabular-nums'], textAlign: 'center' },
  compactButton: { minHeight: 44, paddingVertical: space.xs, paddingHorizontal: space.sm },
  compactLabel: { fontSize: 16 },
  stackedButton: { flexDirection: 'column', gap: space.xs },
  stackedLabel: { flexShrink: 0 },
  panel: { padding: space.md, gap: space.sm },
  timer: { color: colors.gold, fontFamily: fonts.label, fontSize: 27 },
  odds: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 44,
    paddingHorizontal: space.sm, paddingVertical: space.xs, overflow: 'hidden', borderRadius: 4 },
  oddsLabel: { flex: 1 },
  oddsValue: { flexShrink: 1, color: colors.gold, fontFamily: fonts.label, textAlign: 'right' },
  gestureRoot: { flex: 1 },
  scrim: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.74)' },
  sheet: { backgroundColor: colors.panel, maxHeight: '85%', borderTopLeftRadius: 12, borderTopRightRadius: 12,
    overflow: 'hidden' },
  sheetHeader: { paddingHorizontal: space.md, paddingTop: space.sm, paddingBottom: space.xs },
  handle: { width: 36, height: 4, borderRadius: 2, alignSelf: 'center', backgroundColor: colors.brass },
  sheetHeading: { flexDirection: 'row', gap: space.md, alignItems: 'center', marginTop: space.xs },
  sheetTitle: { flex: 1, fontSize: 32 },
  sheetScroll: { flexGrow: 0, flexShrink: 1 },
  sheetContent: { gap: space.md, padding: space.md },
  sheetScrollCue: { alignItems: 'center', paddingVertical: 3 },
  hiddenCue: { opacity: 0 },
  sheetFooter: { padding: space.md, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.brass,
    backgroundColor: colors.deep },
  notice: { padding: space.md, borderRadius: 5, overflow: 'hidden' },
  currency: { color: colors.brass, fontFamily: fonts.label },
  dropGlyph: { color: colors.water, fontFamily: fonts.glyphs },
  offline: { color: colors.muted, alignSelf: 'flex-start', borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.trace, paddingBottom: space.xs },
  compactOffline: { fontSize: 12, letterSpacing: 1.1, paddingBottom: 2 },
  badge: { alignSelf: 'flex-start', overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderRadius: 4,
    backgroundColor: colors.deep, paddingHorizontal: 6, paddingVertical: 2, fontSize: 12, letterSpacing: 1 },
  npcName: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.xs },
  npcText: { flexShrink: 1, includeFontPadding: false },
  // The x-height of Barlow body and Fell title text sits below the line center.
  npcPill: { transform: [{ translateY: 3 }] },
  segments: { flexDirection: 'row', padding: space.xs, gap: 2 },
  segment: { flex: 1, minWidth: 0, minHeight: 52, justifyContent: 'center', alignItems: 'center',
    paddingVertical: space.xs, paddingHorizontal: 2, gap: 2, borderRadius: 4 },
  selectedSegment: { backgroundColor: colors.raised, borderBottomWidth: 1, borderBottomColor: colors.brass },
  segmentLabel: { width: '100%', textAlign: 'center', fontFamily: fonts.label, fontSize: 14, includeFontPadding: false },
});
