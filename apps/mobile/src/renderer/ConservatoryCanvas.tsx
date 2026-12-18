import { GPU_TIER_CONFIGS, BIOLUM_PULSE_SKSL, WEATHER_COMPOSITE_SKSL, WeatherType } from '@bloomshock/art-pipeline';
import { Atlas, Canvas, ColorMatrix, Fill, FilterMode, Group, Image as SkiaImage, MipmapMode, Paint, Picture, RoundedRect,
  RuntimeShader, Skia, type SkImage, type SkPicture, type SkRuntimeEffect } from '@shopify/react-native-skia';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Image, Pressable, StyleSheet, View } from 'react-native';
import { cancelAnimation, Easing, makeMutable, useAnimatedReaction, useDerivedValue, useFrameCallback, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import { AppraisalPop, CascadeTotal } from './AppraisalPop';
import { appraisalPopLayout } from './appraisal-layout';
import { ResolveBurst, ResolveStamp } from './ResolveFeedback';
import { resolveMarks, stampPositions } from './resolve-feedback';
import { roofRain, type Breakage } from './breakage';
import { AtmosphereBoundary, CascadeFlash, ElectricArc, FailedBolt, FrostRime, FrozenCracks, Heartbeat, Impact, LightningContact,
  LightningGlass, RoofRain, StormAtmosphere, ThreatEdge, WeatherCircuit } from './storm';
import { bedPoint, captureShatterOrigins, conduction, elapsedImpactMs, lightningEnergy, occupiedShatterOrigins, strikeCoordinates,
  strikePoint, type ShatterOrigin } from './storm-geometry';
import { rasterBoard, STAGE_ART_TIMEOUT_MS, useArchitectureImage, useSkiaArchitecture, useStageArchitecture } from './board-image';
import { conservatoryFallback, dailyBedImage, dailySpecimenImages } from './daily-art';
import { useBoardEffects } from './board-effects';
import { ArtCache, drawSpecimen, recordPicture, useCachedPicture } from './artwork';
import { cachedArtPaths, loadArtPaths } from '../platform/art';
import { startupCheckpoint } from '../platform/first-frame';
import { AtlasBaker } from './atlas-baker';
import { useCanvasFit } from './canvas-fit';
import { CompanionPerch } from './CompanionPerch';
import { bakeComposite, copyAtlas } from './bake-native';
import { useBenchmarkCanvas, useGpuBenchmark } from './gpu';
import { boardCellAt, boardScene, displayBatch, spriteSources, spriteSway, spriteTransform, type SpriteSource } from './scene';
import { useAppForeground, useCanvasFocused } from './useCanvasActive';
import type { AtlasFrame, CanvasStrike, ConservatoryCanvasProps } from './types';
import { glassWeatherMask } from './glass-mask';

export type { CanvasDropPoint, CanvasPop, CanvasStrike, ConservatoryCanvasProps, ConservatoryOccupant } from './types';
export { TrophyCloche } from './TrophyCloche';
export { speciesArtId } from './species';

const shaderWeather = { clear: WeatherType.Clear, rain: WeatherType.Rain, frost: WeatherType.Frost,
  lightning: WeatherType.Lightning, blood_moon: WeatherType.BloodMoon, aurora: WeatherType.Aurora };
const bakedTint = { clear: 'transparent', rain: '#2689ab16', frost: '#94c5f423', lightning: '#6b86fc19',
  blood_moon: '#ff406320', aurora: '#32efa310' };
const sampling = { filter: FilterMode.Linear, mipmap: MipmapMode.None };

const plantRasters = new ArtCache<SkPicture>(3);
const intact: readonly Breakage[] = [];

type EffectSet = { readonly weather: SkRuntimeEffect; readonly pulse: SkRuntimeEffect };
let effects: EffectSet | null | undefined;
function liveEffects(): EffectSet | null {
  if (effects !== undefined) return effects;
  try {
    const weather = Skia.RuntimeEffect.Make(WEATHER_COMPOSITE_SKSL);
    const pulse = Skia.RuntimeEffect.Make(BIOLUM_PULSE_SKSL);
    effects = weather && pulse ? { weather, pulse } : null;
  } catch { effects = null; }
  return effects;
}

function SpriteAtlas({ image, batch, wind, clock, reducedMotion }: {
  readonly image: SkImage; readonly batch: ReturnType<typeof displayBatch>; readonly wind: string;
  readonly clock: SharedValue<number>; readonly reducedMotion: boolean;
}) {
  const direction = wind === 'W' || wind === 'N' ? 1 : -1;
  const sprites = useMemo(() => batch.map(sprite => Skia.XYWHRect(sprite.x, sprite.y, sprite.width, sprite.height)), [batch]);
  // Each batch owns a fully initialized buffer before Skia receives its sprite rectangles.
  const transforms = useMemo(() => makeMutable(batch.map(sprite => Skia.RSXform(...spriteTransform(sprite, 0)))), [batch]);
  useAnimatedReaction(
    () => reducedMotion ? null : clock.value,
    time => {
      transforms.modify(buffer => {
        buffer.forEach((transform, index) => {
          const sprite = batch[index]!;
          const angle = time === null || !sprite.sways ? 0 : spriteSway(time, sprite.cellId, sprite.depth, direction);
          transform.set(...spriteTransform(sprite, angle));
        });
        return buffer;
      }, true);
    },
  );
  const depth = batch[0]?.depth ?? 0;
  return <Atlas image={image} sprites={sprites} transforms={transforms} sampling={sampling} opacity={1 - depth * 0.105}>
    {depth > 0 && <ColorMatrix matrix={[
      1 - 0.075 * depth, 0, 0, 0, 0,
      0, 1 - 0.025 * depth, 0, 0, 0,
      0, 0, 1, 0, 0,
      0, 0, 0, 1, 0,
    ]} />}
  </Atlas>;
}

function StrikeFlash({ strike, layout, wind, width, height, reducedMotion, clock, persistent }: {
  strike: CanvasStrike; layout: ReturnType<typeof boardScene>; wind: NonNullable<ConservatoryCanvasProps['wind']>;
  width: number; height: number; reducedMotion: boolean; clock: SharedValue<number>; persistent: boolean;
}) {
  const progress = useSharedValue(0);
  const coordinates = useMemo(() => strikeCoordinates(layout, strike, wind, width, height), [layout, strike, wind, width, height]);
  const lightning = strike.weather === 'lightning' || strike.events.some(event => event.kind === 'bolt' && event.outcome === 'hit') || !!conduction(strike);
  const failures = strike.events.flatMap(event => event.kind === 'bolt' && event.outcome !== 'hit' ? [event] : []);
  useEffect(() => {
    progress.value = 0;
    if (!reducedMotion) progress.value = withTiming(1, { duration: 690, easing: Easing.out(Easing.quad) });
    return () => cancelAnimation(progress);
  }, [strike, reducedMotion, progress]);
  const elapsed = useDerivedValue(() => elapsedImpactMs(progress.value, 690));
  const energy = useDerivedValue(() => lightningEnergy(elapsed.value));
  return <>
    {failures.map((bolt, index) => {
      const at = strikePoint(layout, bolt.cell);
      return at && bolt.outcome !== 'hit' && <FailedBolt key={index} at={at} elapsed={elapsed} outcome={bolt.outcome} reducedMotion={reducedMotion} />;
    })}
    {coordinates && <>
      {reducedMotion && !lightning && <RoundedRect x={coordinates.to.x - 14} y={coordinates.to.y - 14}
        width={28} height={28} r={14} color="#d7e5df" style="stroke" strokeWidth={1.4} />}
      {!reducedMotion && (lightning
        ? <LightningContact at={coordinates.to} elapsed={elapsed} radius={Math.min(42, (layout.trays[coordinates.cell]?.width ?? width) * 0.65)} />
        : <Impact to={coordinates.to} progress={progress} weather={strike.weather ?? 'clear'} width={width} />)}
      {lightning && (!persistent || !reducedMotion) &&
        <ElectricArc from={coordinates.from} to={coordinates.to} clock={clock} energy={energy} reducedMotion={reducedMotion} />}
    </>}
  </>;
}

type RenderedFlash = { strike: CanvasStrike; sequence: number; origins: ReadonlyMap<number, ShatterOrigin> };
type BoardCascade = NonNullable<ConservatoryCanvasProps['cascade']> & { readonly run?: object; readonly playing?: boolean };

export const ConservatoryCanvas = memo(function ConservatoryCanvas({
  boardSize, occupants, warmAtlas, onBoardPaint, weather = 'clear', wind = 'N', strikeEvents, selectedCell, unlockedCells, cellLabels, threat, arc, pops,
  onCellPress, onCellDrop, dropPoint, width, height, reducedMotion = false, bundledBoardArt = false, staticSpecimens = false,
  memoryArchitecture = false, foregroundFrost = false, paused = false,
  cascade, onCascadeSkip, breakage = intact, companion, wing,
}: ConservatoryCanvasProps & { readonly cascade?: BoardCascade | undefined }) {
  if (process.env.EXPO_PUBLIC_PROFILE_CANVAS === '1') console.info('Bloomshock canvas render ' + boardSize);
  const focused = useCanvasFocused();
  const foreground = useAppForeground();
  const active = foreground && focused && !paused;
  const tier = useGpuBenchmark(value => value.tier);
  const clock = useSharedValue(0);
  const lastFrame = useSharedValue(0);
  const [frame, setFrame] = useState<AtlasFrame>();
  const [flash, setFlash] = useState<RenderedFlash>();
  const feedbackTime = useSharedValue(0);
  const sequence = useRef(0);
  const committed = useRef<{ board: string; layout: ReturnType<typeof boardScene>; run: BoardCascade['run'];
    strike: CanvasStrike | undefined; origins: ReadonlyMap<number, ShatterOrigin> }>(undefined);
  const view = useRef<View>(null);
  const handledDrop = useRef<ConservatoryCanvasProps['dropPoint']>(undefined);
  const sources = useMemo(() => spriteSources(occupants), [occupants]);
  const layout = useMemo(() => boardScene(boardSize, width, height, occupants, sources, unlockedCells), [boardSize, width, height, occupants, sources, unlockedCells]);
  const architectureLayout = useMemo(() => boardScene(boardSize, width, height, [], [], unlockedCells, breakage, wing),
    [boardSize, width, height, unlockedCells, breakage, wing]);
  const openRoof = useMemo(() => roofRain(breakage, architectureLayout, width, height), [breakage, architectureLayout, width, height]);
  const [artPaths, setArtPaths] = useState<Awaited<ReturnType<typeof loadArtPaths>>>();
  const baker = useMemo(() => new AtlasBaker<SkImage>({ bake: bakeComposite, copy: copyAtlas,
    publish: (image, slots) => {
      if (image) startupCheckpoint('first specimen atlas published');
      setFrame({ image, slots });
    },
    onError: error => console.warn('Garden artwork could not be refreshed.', error),
  }), []);

  const [backdropLoaded, setBackdropLoaded] = useState(false);
  const [paintedArchitecture, setPaintedArchitecture] = useState<string>();
  const [stageArtTimedOut, setStageArtTimedOut] = useState(false);
  const { image: architecture, cacheHit, rejectImage } = useArchitectureImage(boardSize, width, height, architectureLayout,
    active && !memoryArchitecture);
  const stageArchitecture = useStageArchitecture(width, height, architectureLayout, active && memoryArchitecture);
  const hasBundledPlants = bundledBoardArt && sources.every(source => dailySpecimenImages[source.artId] && !source.reactions.length && !source.gene);
  const warmSlots = useMemo(() => {
    if (!warmAtlas?.image) return undefined;
    const slots = new Map(sources.map(source => [source.id, warmAtlas.slots.get(source.key)]));
    return [...slots.values()].every(slot => slot?.hasBaked) ? slots : undefined;
  }, [sources, warmAtlas]);
  const image = warmSlots ? warmAtlas?.image : frame?.image;
  const slots = warmSlots ?? frame?.slots;
  const batch = useMemo(() => slots ? displayBatch(layout, slots) : [], [slots, layout]);
  const immediatePlants = useMemo(() => {
    if (hasBundledPlants || !layout.occupants.length || batch.length === layout.occupants.length || width <= 0 || height <= 0) {
      return undefined;
    }
    const paths = artPaths ?? cachedArtPaths();
    if (!paths) return undefined;
    const byId = new Map(sources.map(source => [source.id, source]));
    return recordPicture(width, height, canvas => {
      for (const plant of [...layout.occupants].reverse()) {
        const source = byId.get(plant.id);
        if (!source) continue;
        const rect = plant.spriteRect;
        canvas.save();
        canvas.translate(rect.x, rect.y);
        canvas.scale(rect.width, rect.height);
        drawSpecimen(canvas, source, paths);
        canvas.restore();
      }
    });
  }, [artPaths, batch.length, hasBundledPlants, height, layout, sources, width]);
  const needsVectorFallback = sources.length > 0 && !hasBundledPlants && !immediatePlants && batch.length < layout.occupants.length;
  const plantKey = needsVectorFallback ? 'board:' + JSON.stringify([width, height,
    layout.occupants.map(plant => [plant.id, plant.spriteRect, plant.depth]), sources.map(source => source.key)]) : '';
  const requestPlants = useCallback(async () => {
    const paths = await loadArtPaths();
    const byId = new Map(sources.map(source => [source.id, source]));
    const raster = rasterBoard(width, height, canvas => {
      for (const plant of [...layout.occupants].reverse()) {
        const rect = plant.spriteRect;
        canvas.save();
        canvas.translate(rect.x, rect.y);
        canvas.scale(rect.width, rect.height);
        drawSpecimen(canvas, byId.get(plant.id)!, paths);
        canvas.restore();
      }
    });
    try {
      return recordPicture(width, height, canvas => {
        const paint = Skia.Paint();
        try {
          canvas.drawImageRect(raster, Skia.XYWHRect(0, 0, raster.width(), raster.height()),
            Skia.XYWHRect(0, 0, width, height), paint);
        } finally { paint.dispose(); }
      });
    } finally { raster.dispose(); }
  }, [width, height, layout, sources]);
  const vectorPlants = useCachedPicture(plantKey, requestPlants, plantRasters);
  const fallbackPlants = immediatePlants ?? vectorPlants;
  const plantsReady = hasBundledPlants || !layout.occupants.length || !!fallbackPlants ||
    (!!image && batch.length === layout.occupants.length);
  const stageArtReady = stageArchitecture.current && plantsReady;
  const useStaticBoard = memoryArchitecture && !stageArtReady && (stageArchitecture.failed || stageArtTimedOut);
  useEffect(() => {
    if (!memoryArchitecture || stageArtReady || useStaticBoard || width <= 0 || height <= 0) return;
    const timer = setTimeout(() => setStageArtTimedOut(true), STAGE_ART_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [height, memoryArchitecture, stageArtReady, useStaticBoard, width]);
  const { stage, ambient, glow, shaders } = useBoardEffects(active && backdropLoaded && plantsReady, reducedMotion);
  const live = stage >= 3 && tier === 1 && !reducedMotion ? liveEffects() : null;
  // Additive weather and strikes need the backdrop inside the same canvas.
  const diskBackdrop = useSkiaArchitecture(stage >= 1 ? architecture : undefined);
  const skiaBackdrop = stageArchitecture.image ?? diskBackdrop;
  const ambientWeather = threat?.weather ?? weather;
  const hasWeather = ambientWeather !== 'clear' || weather !== 'clear';
  const needsArtPaths = !artPaths && ((hasWeather && stage > 0) || (!hasBundledPlants && sources.length > 0 && !cachedArtPaths()));
  useEffect(() => {
    if (!needsArtPaths) return;
    let mounted = true;
    void loadArtPaths().then(paths => { if (mounted) setArtPaths(paths); }).catch(() => undefined);
    return () => { mounted = false; };
  }, [needsArtPaths]);
  const glass = useMemo(() => {
    if (!hasWeather || !artPaths || width <= 0 || height <= 0) return undefined;
    try {
      return glassWeatherMask(architectureLayout, width, height, artPaths);
    } catch (error) {
      console.warn('Storm glass mask could not be drawn.', error);
      return undefined;
    }
  }, [architectureLayout, artPaths, hasWeather, height, width]);
  useEffect(() => () => frame?.image?.dispose(), [frame?.image]);
  useEffect(() => () => baker.suspend(), [baker]);
  useEffect(() => {
    if (foreground && !paused) baker.resume();
    else baker.suspend();
  }, [baker, foreground, paused]);
  useEffect(() => {
    if (paused || (memoryArchitecture && !stageArchitecture.current) || (stage < 1 && plantsReady)) return;
    const start = requestAnimationFrame(() => baker.update(warmSlots || (hasBundledPlants && staticSpecimens) ? [] : sources));
    return () => cancelAnimationFrame(start);
  }, [baker, sources, warmSlots, stage > 0, plantsReady, hasBundledPlants, staticSpecimens, memoryArchitecture, stageArchitecture.current, paused]);

  const latestStrike = strikeEvents?.at(-1);
  const board = `${boardSize}:${width}:${height}:${wing ?? ''}`;
  const run = cascade?.run;
  const playing = cascade?.playing;
  useLayoutEffect(() => {
    const before = committed.current;
    const sameBoard = before?.board === board;
    const sameRun = sameBoard && before.run === run;
    const freshStrike = active && latestStrike && (!sameRun || before.strike !== latestStrike) &&
      Date.now() - latestStrike.atMs <= 1800 &&
      (latestStrike.events.length > 0 || !!latestStrike.beats?.length || latestStrike.targetCell !== undefined);
    if (freshStrike) {
      const origins = captureShatterOrigins(layout, latestStrike, sameBoard ? before.origins : undefined);
      setFlash({ strike: latestStrike, sequence: ++sequence.current, origins });
    } else if (!active || !latestStrike || !sameRun) {
      // The last break can finish through the zero-beat end moment of the same cascade.
      setFlash(previous => active && sameRun && playing === false && previous?.origins.size ? previous : undefined);
    }
    committed.current = {
      board, layout, run, strike: latestStrike,
      origins: sameBoard && before.layout === layout ? before.origins : occupiedShatterOrigins(layout),
    };
  }, [active, board, latestStrike, layout, playing, run]);
  useLayoutEffect(() => {
    if (!flash) return;
    const duration = reducedMotion ? 1500 : 880;
    feedbackTime.value = 0;
    if (!reducedMotion) feedbackTime.value = withTiming(1, { duration, easing: Easing.linear });
    const end = setTimeout(() => setFlash(current => current === flash ? undefined : current), duration);
    return () => { clearTimeout(end); cancelAnimation(feedbackTime); };
  }, [flash, feedbackTime, reducedMotion]);

  const motion = useFrameCallback(({ timestamp, timeSincePreviousFrame }) => {
    if (timeSincePreviousFrame === null) {
      lastFrame.value = timestamp;
      return;
    }
    const delta = timestamp - lastFrame.value;
    lastFrame.value = timestamp;
    clock.value = (clock.value + delta / 1000) % 480;
  }, false);
  // Stopping the clock holds the rain, the arcs and the sway mid-air.
  const frozen = !!cascade?.frozen.length;
  useEffect(() => {
    motion.setActive(active && stage >= 1 && !reducedMotion && !frozen);
    if (reducedMotion) clock.value = 0;
    return () => motion.setActive(false);
  }, [active, stage >= 1, reducedMotion, motion, clock, frozen]);
  useBenchmarkCanvas(active && boardSize !== '2x2' && stage >= 3);

  const pulse = useDerivedValue(() => ({
    u_resolution: [width, height], u_time: live ? clock.value : 0, u_glow_scale: shaders.value * GPU_TIER_CONFIGS[tier].glowScale,
  }));
  const weatherUniform = useDerivedValue(() => ({
    u_resolution: [width, height], u_time: live ? clock.value : 0, u_weather_type: shaderWeather[weather],
    u_intensity: shaders.value * 0.58, u_tier: tier,
  }));
  useEffect(() => {
    if (!dropPoint || !onCellDrop || handledDrop.current === dropPoint) return;
    handledDrop.current = dropPoint;
    view.current?.measureInWindow((left, top) => {
      const cell = boardCellAt(layout, dropPoint.x - left, dropPoint.y - top);
      if (cell !== undefined) onCellDrop(cell);
    });
  }, [dropPoint, layout, onCellDrop]);

  const showBundledPlants = hasBundledPlants && layout.occupants.length > 0 &&
    (staticSpecimens || batch.length < layout.occupants.length);
  const architectureReady = memoryArchitecture ? stageArchitecture.current : !!architecture && paintedArchitecture === architecture;
  const weatherReady = !useStaticBoard && (showBundledPlants ? architectureReady : !!skiaBackdrop && (!memoryArchitecture || architectureReady));
  // The other weather types use wind-aligned vector geometry and the same glass clip on every tier.
  const compositeWeather = live && skiaBackdrop && !showBundledPlants && !useStaticBoard && (weather === 'lightning' || weather === 'blood_moon')
    ? live.weather : undefined;
  const batchesByDepth = useMemo(() => Array.from({ length: layout.rows }, (_, depth) =>
    batch.filter(sprite => sprite.depth === depth)).reverse(), [batch, layout.rows]);
  const selected = selectedCell == null || !layout.active[selectedCell] ? null
    : layout.cells[selectedCell]?.footprintRect ?? layout.hitRects[selectedCell];
  const conducted = arc ?? conduction(latestStrike);
  const from = conducted && strikePoint(layout, conducted.fromCell);
  const to = conducted && strikePoint(layout, conducted.toCell);
  const trayPoint = (cell: number) => {
    const tray = layout.trays[cell];
    return tray && { x: tray.x + tray.width / 2, y: tray.y + tray.height * 0.7 };
  };
  const bridge = conducted && from && to && {
    lift: Math.max(0, Math.min((from.y + to.y) / 2 - 20, (from.y + to.y) / 2 -
      Math.min(layout.cells[conducted.fromCell]?.crownTop ?? from.y, layout.cells[conducted.toCell]?.crownTop ?? to.y) + 35)),
    trayFrom: trayPoint(conducted.fromCell), trayTo: trayPoint(conducted.toCell),
  };
  const popByCell = new Map(pops?.map(pop => [pop.cell, pop]));
  const preview = !!pops?.length && pops.every(pop => pop.id.startsWith('odds:'));
  const showTotal = Boolean(cascade?.total && (popByCell.size > 1 || preview));
  const rawPops = [...popByCell.values()].flatMap(pop => {
    const bed = bedPoint(layout, pop.cell);
    if (!bed) return [];
    const plant = layout.cells[pop.cell];
    const bridgeOffset = layout.columns === 2 && conducted && (pop.cell === conducted.fromCell || pop.cell === conducted.toCell)
      ? (pop.cell === conducted.fromCell ? -1 : 1) * Math.sign((to?.x ?? 1) - (from?.x ?? 0)) * 54 : 0;
    const anchor = { x: (plant?.heart?.x ?? bed.x) + bridgeOffset, y: plant?.crownTop ?? bed.y };
    const column = layout.columns === 4 ? layout.trays[pop.cell] : undefined;
    return [{ pop, anchor, column }];
  });
  // De-overlap appraisal pills against CascadeTotal and each other on compact replay/2x2 boards.
  const placedRects: { left: number; top: number; width: number; height: number }[] = showTotal
    ? [{ left: Math.max(0, width / 2 - 90), top: 4, width: 180, height: 42 }] : [];
  const positionedPops = rawPops.map(({ pop, anchor, column }) => {
    const pill = appraisalPopLayout(pop.text, anchor, width, height, column);
    let top = pill.top;
    for (let attempt = 0; attempt < 4; attempt++) {
      const hit = placedRects.find(rect =>
        pill.left < rect.left + rect.width + 4 && pill.left + pill.width + 4 > rect.left &&
        top < rect.top + rect.height + 4 && top + pill.height + 4 > rect.top);
      if (!hit) break;
      const below = hit.top + hit.height + 6;
      const above = hit.top - pill.height - 6;
      top = below + pill.height <= height - 4 ? below : Math.max(4, above);
    }
    const adjustedAnchor = { x: anchor.x, y: anchor.y + (top - pill.top) };
    placedRects.push({ left: pill.left, top, width: pill.width, height: pill.height });
    return { pop, anchor: adjustedAnchor, column };
  });
  const obstacles = positionedPops.map(({ pop, anchor, column }) => {
    const pill = appraisalPopLayout(pop.text, anchor, width, height, column);
    const scalePad = column ? 0 : pill.width * 0.085;
    return { left: pill.left - scalePad, top: pill.top - 4, width: pill.width + scalePad * 2, height: pill.height + 14 };
  });
  const canvasFit = useCanvasFit(width, height);
  const marks = flash && !preview ? resolveMarks(flash.strike, layout, [...popByCell.values()]) : [];
  const featured = layout.close && conducted && marks.length > 1
    ? marks.find(mark => mark.cell === conducted.fromCell && mark.reaction) ?? marks.find(mark => mark.reaction) ?? marks[0]
    : undefined;
  const stamps = stampPositions(featured ? [featured] : marks, layout, width, height, obstacles);
  const imageStyle = [StyleSheet.absoluteFill, { width, height }];
  const boardPainted = useStaticBoard || (bundledBoardArt ? backdropLoaded : architectureReady && plantsReady);
  useEffect(() => {
    if (!boardPainted || !onBoardPaint) return;
    const frame = requestAnimationFrame(() => {
      if (memoryArchitecture) startupCheckpoint('tutorial board ready');
      onBoardPaint();
    });
    return () => cancelAnimationFrame(frame);
  }, [boardPainted, memoryArchitecture, onBoardPaint]);
  return (
    <View ref={view} collapsable={false} style={{ width, height, backgroundColor: '#0a1012' }}>
      <Image source={conservatoryFallback} style={imageStyle} resizeMode="stretch" fadeDuration={0}
        onLoad={() => setBackdropLoaded(true)} accessible={false} />
      {(bundledBoardArt || useStaticBoard) && architectureLayout.trays.map((tray, cell) => architectureLayout.active[cell] &&
        <Image key={cell} source={dailyBedImage} resizeMode="stretch" fadeDuration={0} accessible={false}
          style={{ position: 'absolute', left: tray.x, top: tray.y - tray.height * 0.13 * 0.69,
            width: tray.width, height: tray.height * 1.13 }} />)}
      {[...new Set([paintedArchitecture, architecture])].map(uri => uri && <Image key={uri} source={{ uri }} style={imageStyle}
        resizeMode="stretch" fadeDuration={0} onError={uri === architecture ? rejectImage : undefined} accessible={false}
        onLoad={uri === architecture ? () => {
          setPaintedArchitecture(uri);
          startupCheckpoint(cacheHit ? 'cached architecture loaded' : 'fresh architecture loaded');
        } : undefined} />)}
      {(showBundledPlants || useStaticBoard) && [...layout.occupants].reverse().map(plant => {
        const { x, y, width, height } = plant.spriteRect;
        const source = sources.find(item => item.id === plant.id);
        return source && <Image key={plant.id} source={dailySpecimenImages[source.artId] ?? dailySpecimenImages.brinewick} resizeMode="stretch" fadeDuration={0}
          accessible={false} style={{ position: 'absolute', left: x, top: y, width, height, opacity: 1 - plant.depth * 0.105 }} />;
      })}
      <Canvas style={StyleSheet.absoluteFill} pointerEvents="none" colorSpace="srgb">
        <Group transform={canvasFit.transform}>
        <Group>
          {skiaBackdrop && !showBundledPlants && !useStaticBoard && <SkiaImage image={skiaBackdrop}
            x={0} y={0} width={width} height={height} fit="fill" sampling={sampling} />}
          {glass && compositeWeather && skiaBackdrop && <AtmosphereBoundary key={weather}>
            <Group clip={glass}>
              <Group layer={<Paint><RuntimeShader source={compositeWeather} uniforms={weatherUniform} /></Paint>}>
                <SkiaImage image={skiaBackdrop} x={0} y={0} width={width} height={height} fit="fill" sampling={sampling} />
              </Group>
            </Group>
          </AtmosphereBoundary>}
          {glass && weatherReady && stage >= 1 && ambientWeather === 'lightning' && <AtmosphereBoundary>
            <Group clip={glass} opacity={ambient}>
              <LightningGlass width={width} height={height} clock={clock} reducedMotion={reducedMotion} />
            </Group>
          </AtmosphereBoundary>}
          {fallbackPlants && !useStaticBoard && batch.length < layout.occupants.length && <Picture picture={fallbackPlants} />}
          {!!batch.length && !showBundledPlants && !useStaticBoard && (!fallbackPlants || batch.length === layout.occupants.length) && image && <Group layer={live ? <Paint>
            <RuntimeShader source={live.pulse} uniforms={pulse} />
          </Paint> : undefined}>
            {batchesByDepth.map((sprites, index) => sprites.length > 0 &&
              <SpriteAtlas key={`${index}:${sprites.map(sprite => sprite.id).join(',')}`} image={image} batch={sprites} wind={wind} clock={clock} reducedMotion={reducedMotion} />)}
          </Group>}
        </Group>
        {foregroundFrost && <AtmosphereBoundary><FrostRime layout={architectureLayout} width={width} height={height} /></AtmosphereBoundary>}
        {glass && weatherReady && stage >= 1 && <>
          {!compositeWeather && weather !== 'clear' && <Group clip={glass} opacity={ambient}>
            <Fill color={bakedTint[weather]} />
          </Group>}
          <AtmosphereBoundary key={ambientWeather}>
            <Group opacity={ambient} clip={glass}>
              <StormAtmosphere layout={architectureLayout} weather={ambientWeather} wind={threat?.wind ?? wind}
                width={width} height={height} clock={clock} reducedMotion={reducedMotion} showRime={!foregroundFrost} />
            </Group>
          </AtmosphereBoundary>
        </>}
        {selected && <RoundedRect rect={Skia.RRectXY(Skia.XYWHRect(selected.x + 2, selected.y + 2,
          Math.max(1, selected.width - 4), Math.max(1, selected.height - 4)), 5, 5)} color="#f4ce8e" style="stroke" strokeWidth={1.5} />}
        {stage >= 2 && <Group opacity={glow}>
          {threat && <AtmosphereBoundary key={threat.weather}>
            <ThreatEdge layout={architectureLayout} weather={threat.weather} wind={threat.wind} />
          </AtmosphereBoundary>}
          {flash?.strike.beats && <CascadeFlash key={flash.sequence} strike={flash.strike} origins={flash.origins} layout={layout}
            width={width} height={height} clock={clock} reducedMotion={reducedMotion} />}
          {flash && !flash.strike.beats && <StrikeFlash key={flash.sequence} strike={flash.strike} layout={layout} wind={wind} width={width} height={height}
            clock={clock} reducedMotion={reducedMotion} persistent={!!from && !!to} />}
          {from && to && <ElectricArc from={from} to={to} clock={clock} reducedMotion={reducedMotion} bridge={bridge || undefined} />}
        </Group>}
        {openRoof !== '' && stage >= 1 && <AtmosphereBoundary>
          <RoofRain column={openRoof} wind={wind} width={width} height={height} clock={clock} reducedMotion={reducedMotion} />
        </AtmosphereBoundary>}
        {(cascade?.circuit?.length ?? 0) >= 2 && <WeatherCircuit layout={layout} cells={cascade!.circuit!} clock={clock}
          reducedMotion={reducedMotion} />}
        {!reducedMotion && !!cascade?.heartbeat.length && <Heartbeat layout={layout} cells={cascade.heartbeat} width={width} height={height} />}
        {!reducedMotion && cascade?.frozen.map(cell => <FrozenCracks key={cell} layout={layout} cell={cell} />)}
        {!reducedMotion && stamps.length <= 4 && stamps.map(stamp => <ResolveBurst key={stamp.cell} stamp={stamp} time={feedbackTime}
          width={width} height={height} />)}
        </Group>
      </Canvas>
      {companion && <CompanionPerch artId={companion.artId} mood={companion.mood}
        {...(companion.perkLabel ? { perkLabel: companion.perkLabel } : {})}
        width={width} height={height} archScale={layout.archScale}
        active={active} reducedMotion={reducedMotion} />}
      {positionedPops.map(({ pop, anchor, column }) => <AppraisalPop key={pop.id} pop={pop} anchor={anchor}
        width={width} height={height} column={column} reducedMotion={reducedMotion} preview={preview} />)}
      {stamps.map(stamp => <ResolveStamp key={stamp.cell} stamp={stamp} time={feedbackTime} reducedMotion={reducedMotion} />)}
      {showTotal && cascade?.total && <CascadeTotal total={cascade.total} reducedMotion={reducedMotion || preview} />}
      {onCellPress && Array.from({ length: layout.rows * layout.columns }, (_, cell) => {
        if (!layout.active[cell]) return null;
        const occupant = layout.cells[cell];
        const { x: left, y: top, width: hitWidth, height: hitHeight } = layout.hitRects[cell]!;
        const hitSlopX = Math.max(0, (44 - hitWidth) / 2);
        const hitSlopY = Math.max(0, (44 - hitHeight) / 2);
        const slop = { top: hitSlopY, bottom: hitSlopY, left: hitSlopX, right: hitSlopX };
        const covered = occupant !== undefined && occupant.cellId !== cell;
        return <Pressable key={cell} accessible={!covered} importantForAccessibility={covered ? 'no' : 'auto'}
          accessibilityRole="button" accessibilityLabel={cellLabels?.[cell] ?? (occupant ? 'Look at plant in bed ' + (cell + 1) : 'Empty bed ' + (cell + 1))}
          accessibilityState={{ selected: selectedCell === cell }} onPress={() => {
            const hit = boardCellAt(layout, left + hitWidth / 2, top + hitHeight / 2);
            if (hit !== undefined) onCellPress(hit);
          }} hitSlop={slop} style={{ position: 'absolute', left, top, width: hitWidth, height: hitHeight }} />;
      })}
      {onCascadeSkip && <Pressable accessibilityRole="button" accessibilityLabel="Skip storm animation" onPress={onCascadeSkip}
        style={StyleSheet.absoluteFill} />}
    </View>
  );
});

export function useWarmAtlas(sources: readonly SpriteSource[]) {
  const active = useAppForeground();
  const [frame, setFrame] = useState<AtlasFrame>();
  const baker = useMemo(() => new AtlasBaker<SkImage>({
    bake: bakeComposite, copy: copyAtlas, publish: (image, slots) => setFrame({ image, slots }),
  }), []);
  useEffect(() => {
    if (!active) return;
    baker.resume();
    baker.update(sources);
    return () => baker.suspend();
  }, [active, baker, sources]);
  useEffect(() => () => frame?.image?.dispose(), [frame?.image]);
  return frame;
}
