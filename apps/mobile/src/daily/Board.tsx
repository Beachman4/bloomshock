import { isFlora, pieceCell, type Board, type ReactionId, type StormEvent, type Weather, type Wind } from '@bloomshock/engine';
import { Asset } from 'expo-asset';
import { useMemo } from 'react';
import { Image, Pressable, StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { strikeFeedback } from '../conservatory/view';
import { useReducedMotion } from '../conservatory/preferences';
import { ConservatoryCanvas, useWarmAtlas, type CanvasDropPoint, type ConservatoryOccupant } from '../renderer/ConservatoryCanvas';
import { useArchitectureImage } from '../renderer/board-image';
import { conservatoryFallback, dailyBedImage, dailySpecimenImages } from '../renderer/daily-art';
import type { AtlasFrame } from '../renderer/types';
import { boardScene, spriteKey } from '../renderer/scene';
import { colors, space } from '../theme';
import { Body, Label, SurfaceBackdrop } from '../ui';
import { windNames } from '../ui/weather';
import { pieceInfo, tray, trayStacks, type TrayStack } from './controller';

export { weatherNames, windNames } from '../ui/weather';
const windArrows: Record<Wind, string> = { N: '↑', E: '→', S: '↓', W: '←' };

const art = { flora: 'brinewick', titan: 'starfruit_titan', copper_reed: 'copper_reed', mist_fern: 'mist_fern', canopy: 'canopy' };
const floraArt = ['brinewick', 'pearlstorm', 'red_maw', 'stormvein_orchid', 'ferric_lantern', 'undertow_bell', 'night_sail', 'blackglass_thistle'];
export const pieceArt = (kind: keyof typeof art, id: string) => kind === 'flora'
  ? floraArt[Number(id.split('-').at(-1)) - 1] ?? art.flora : art[kind];

export function StormBoard({ board, width, height, selected, onCell, onDrop, dropPoint, weather, wind, events, harvested, resolutionId, risks, decisions, warmAtlas, onBoardPaint, placing }: {
  warmAtlas?: AtlasFrame | undefined; onBoardPaint?: (() => void) | undefined;
  placing: boolean;
  board: Board; width: number; height: number; selected?: number | undefined; onCell?: (cell: number) => void;
  onDrop?: (cell: number) => void;
  dropPoint?: CanvasDropPoint | undefined; weather?: Weather | undefined;
  wind?: Wind | undefined; events?: readonly StormEvent[] | undefined;
  resolutionId?: string | undefined;
  harvested?: readonly number[] | undefined;
  risks?: readonly {
    cell: number; shatterPercent: number; interceptPercent: number;
    reaction?: { id: ReactionId | null; class: 'good' | 'neutral' | 'bad' };
  }[] | undefined;
  decisions?: Readonly<Partial<Record<number, string>>> | undefined;
}) {
  const reducedMotion = useReducedMotion();
  const occupants = useMemo((): ConservatoryOccupant[] => board.pieces.flatMap((piece): ConservatoryOccupant[] => {
    const cellId = pieceCell(piece);
    if (!isFlora(piece)) return [{ id: piece.kind + cellId, cellId, rarity: 'common',
      speciesId: art[piece.kind], kind: piece.kind, supportKind: piece.kind }];
    if (piece.plant.terminal) return [];
    const reactions = events?.flatMap(event =>
      event.kind === 'resolution' && event.candidate.cell === cellId && event.result.outcome === 'accepted' &&
      event.candidate.plan.reaction.id ? [event.candidate.plan.reaction.id] : []);
    return [{ id: piece.plant.id, cellId, rarity: piece.plant.rarity, speciesId: pieceArt(piece.kind, piece.plant.id),
      kind: piece.kind, strikes: piece.plant.strikes, ...(reactions ? { reactions } : {}), footprint: piece.kind === 'titan' ? 2 : 1 }];
  }), [board, events]);
  const layout = useMemo(() => boardScene('3x4', width, height, occupants), [height, width, occupants]);
  const atMs = useMemo(() => resolutionId ? Date.now() : undefined, [resolutionId]);
  const sceneEvents = useMemo(() => atMs !== undefined && events?.length
    ? [{ atMs, weather, events }] : undefined, [atMs, weather, events]);
  const feedback = useMemo(() => {
    if (!resolutionId) return undefined;
    const id = resolutionId;
    const { pops, arc } = strikeFeedback(events ?? [], id, true);
    const harvestedCells = new Set(harvested);
    return { arc, pops: [...pops.filter(pop => !harvestedCells.has(pop.cell)),
      ...[...harvestedCells].map(cell => ({ id: id + ':harvest:' + cell, cell, text: 'Harvested', tone: 'gold' as const }))] };
  }, [resolutionId, events, harvested]);
  const marks = useMemo(() => {
    if (!risks) return [];
    const odds = new Map(risks.map(risk => [risk.cell, risk]));
    return occupants.filter(piece => !piece.supportKind).map(({ cellId }) => {
      const entry = odds.get(cellId);
      return {
        cell: cellId,
        percent: entry?.shatterPercent ?? 0,
        intercept: entry?.interceptPercent ?? 0,
        reactionClass: entry?.reaction?.class ?? 'neutral',
        decision: decisions?.[cellId],
      };
    });
  }, [risks, decisions, occupants]);
  const cellLabels = useMemo(() => Object.fromEntries(marks.map(({ cell, percent, intercept, reactionClass, decision }) =>
    [cell, `Bed ${cell + 1}, ${percent}% shatter risk${reactionClass === 'good' ? ', good reaction' : reactionClass === 'bad' ? ', bad reaction' : ''}${intercept ? `, ${intercept}% chance your shell takes the hit` : ''}${decision ? ', ' + decision : ''}`])), [marks]);
  return <View style={styles.board}>
    <View style={{ width, height }}>
      <ConservatoryCanvas boardSize="3x4" width={width} height={height} occupants={occupants}
        cellLabels={cellLabels} warmAtlas={warmAtlas} onBoardPaint={onBoardPaint} bundledBoardArt staticSpecimens={placing}
        reducedMotion={reducedMotion} {...(selected === undefined ? {} : { selectedCell: selected })}
        wind={wind} threat={weather && wind ? { weather, wind } : undefined}
        arc={feedback?.arc} pops={feedback?.pops} {...(dropPoint ? { dropPoint } : {})}
        {...(onCell ? { onCellPress: onCell } : {})} {...(onDrop ? { onCellDrop: onDrop } : {})}
        {...(sceneEvents ? { strikeEvents: sceneEvents } : {})} />
      <View style={StyleSheet.absoluteFill} pointerEvents="none" importantForAccessibility="no-hide-descendants">
        {marks.map(({ cell, percent, intercept, reactionClass, decision }) => {
          const rect = layout.hitRects[cell];
          if (!rect) return null;
          if (percent === 0 && intercept === 0 && reactionClass === 'neutral' && !decision) return null;
          const parts: string[] = [];
          if (reactionClass === 'good') parts.push('×1.5');
          else if (reactionClass === 'bad') parts.push('!');
          if (percent > 0) parts.push(`${percent}%`);
          else if (intercept > 0) parts.push('Shell');
          if (decision) parts.push(decision === 'hold' ? 'H' : '✓');
          const toneStyle = percent > 35 || reactionClass === 'bad' ? styles.riskDanger
            : percent > 0 ? styles.riskWarn
            : reactionClass === 'good' ? styles.riskGood
            : decision === 'harvest' ? styles.riskHarvest
            : styles.riskSafe;
          return <Label key={cell} style={[styles.risk, toneStyle, { top: rect.y + rect.height - 23, left: rect.x + 4 }]}>
            {parts.join(' · ')}
          </Label>;
        })}
        {board.pieces.flatMap(piece => {
          if (piece.kind !== 'copper_reed') return [];
          const position = layout.hitRects[piece.cell];
          return position ? [<Label key={piece.cell} accessibilityLabel={'Reed points ' + windNames[piece.redirect]}
            style={[styles.reedDirection, { top: position.y + 3, left: position.x + 4 }]}>
            {windArrows[piece.redirect]} {piece.redirect}
          </Label>] : [];
        })}
      </View>
    </View>
  </View>;
}

function TrayStackCard({ stack, selected, onSelect, onDrop }: {
  stack: TrayStack; selected: boolean; onSelect: () => void;
  onDrop: (id: string, point: CanvasDropPoint) => void;
}) {
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const artId = pieceArt(stack.kind, stack.sampleId);
  const info = pieceInfo[stack.kind];
  const empty = stack.remaining === 0;
  const pan = Gesture.Pan().enabled(!empty).activeOffsetY([-8, 8])
    .onChange(event => { x.value = event.translationX; y.value = event.translationY; })
    .onEnd(event => { if (stack.nextId) runOnJS(onDrop)(stack.nextId, { x: event.absoluteX, y: event.absoluteY }); })
    .onFinalize(() => { x.value = withTiming(0); y.value = withTiming(0); });
  const motion = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }] }));
  return <GestureDetector gesture={pan}>
    <Animated.View style={[motion, styles.stackFlex]}>
      <Pressable accessibilityRole="button" accessibilityState={{ selected, disabled: empty }}
        accessibilityLabel={`${info.label}, ${stack.remaining} left. ${info.hint}`}
        disabled={empty}
        onPress={onSelect} style={[styles.piece, selected && styles.selected, empty && styles.placed]}>
        <SurfaceBackdrop rule={false} />
        <Label style={styles.countBadge}>×{stack.remaining}</Label>
        <Image source={dailySpecimenImages[artId]} resizeMode="contain" fadeDuration={0}
          style={styles.thumbnail} accessible={false} />
        <Label numberOfLines={1} adjustsFontSizeToFit style={styles.pieceLabel}>{info.label}</Label>
      </Pressable>
    </Animated.View>
  </GestureDetector>;
}

export function StormTray({ selected, placed, onSelect, onDrop }: {
  selected: string | undefined; placed: ReadonlySet<string>; onSelect: (id: string) => void;
  onDrop: (id: string, point: CanvasDropPoint) => void;
}) {
  const stacks = useMemo(() => trayStacks(placed), [placed]);
  const selectedKind = selected ? tray.find(item => item.id === selected)?.kind : undefined;
  const hint = selectedKind ? `${pieceInfo[selectedKind].label}: ${pieceInfo[selectedKind].hint}` : 'Pick a piece below, then tap or drag onto a bed.';
  return <View style={styles.trayWrap}>
    <Body numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} muted={!selectedKind} style={styles.hint}>
      {hint}
    </Body>
    <View accessibilityLabel="Daily Storm tray" style={styles.tray}>
      {stacks.map(stack => {
        const isSelected = Boolean(selectedKind === stack.kind && selected && !placed.has(selected));
        return <TrayStackCard key={stack.kind} stack={stack} selected={isSelected}
          onSelect={() => { if (stack.nextId) onSelect(stack.nextId); }} onDrop={onDrop} />;
      })}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  board: { alignItems: 'center', borderColor: colors.trace, borderBottomWidth: StyleSheet.hairlineWidth },
  trayWrap: { gap: 4, flexShrink: 0 },
  hint: { fontSize: 13, lineHeight: 17 },
  tray: { flexDirection: 'row', gap: space.xs, height: 68 },
  stackFlex: { flex: 1, height: 68 },
  piece: { width: '100%', height: 68, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.panel,
    borderColor: colors.trace, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 4, overflow: 'hidden', borderRadius: 4 },
  selected: { borderColor: colors.gold, borderWidth: 1.5 },
  placed: { opacity: 0.42 },
  countBadge: { position: 'absolute', top: 2, right: 4, fontSize: 11, color: colors.gold, letterSpacing: 0 },
  thumbnail: { width: 40, height: 40 },
  pieceLabel: { fontSize: 12, letterSpacing: 0.3 },
  risk: { position: 'absolute', color: colors.text, backgroundColor: colors.obsidian, fontSize: 12, paddingHorizontal: 4,
    paddingVertical: 1, letterSpacing: 0, borderRadius: 3, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace, overflow: 'hidden' },
  riskGood: { color: colors.rarity.epic, borderColor: colors.rarity.epic },
  riskWarn: { color: colors.gold, borderColor: colors.gold },
  riskDanger: { color: colors.crimson, borderColor: colors.crimson },
  riskHarvest: { color: colors.gold, borderColor: colors.gold },
  riskSafe: { color: colors.emerald, borderColor: colors.emerald },
  reedDirection: { position: 'absolute', color: colors.gold, backgroundColor: colors.obsidian, fontSize: 12, paddingHorizontal: 3 },
});

const trayArt = [...new Set(tray.map(item => pieceArt(item.kind, item.id)))].map(artId => {
  const key = spriteKey(artId, []);
  return { id: key, key, artId, reactions: [] };
});

const noSprites: typeof trayArt = [];

export function useStormArtWarmup(width: number, height: number, overview: boolean, warmPlants: boolean) {
  const layout = useMemo(() => boardScene('3x4', width, height, []), [width, height]);
  const { image } = useArchitectureImage('3x4', width, height, layout, overview);
  const atlas = useWarmAtlas(warmPlants ? trayArt : noSprites);
  return { image, atlas };
}

export async function prepareStormImages(architecture?: string) {
  if (architecture) {
    await Promise.allSettled([Image.prefetch(architecture)]);
    return;
  }
  const sources = [conservatoryFallback, dailyBedImage, ...Object.values(dailySpecimenImages)];
  await Promise.allSettled(sources.map(source => Asset.fromModule(source).downloadAsync()));
}
