import type { Weather, Wind } from '@bloomshock/engine';
import { BlurMask, Circle, Group, Path, Picture, RadialGradient, Rect, Skia, vec } from '@shopify/react-native-skia';
import { Component, useEffect, useMemo, type PropsWithChildren } from 'react';
import { cancelAnimation, Easing, useDerivedValue, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import { heartbeatMs } from '../conservatory/risk';
import { recordPicture } from './artwork';
import { drawFrostRime } from './frost-rime';
import type { BoardScene } from './scene';
import { arcInk, arcPath, auroraInk, auroraRibbon, elapsedImpactMs, fractureStar, impactStar, incomingEdge, lightningEnergy, noise,
  particleTravel, shardPath, shatterOrigin, strikePoint, tabletopSplashes, weatherParticles, type Point, type ShatterOrigin } from './storm-geometry';
import type { CanvasStrike } from './types';

export function ElectricArc({ from, to, clock, reducedMotion, energy, bridge }: {
  from: Point; to: Point; clock: SharedValue<number>; reducedMotion: boolean; energy?: SharedValue<number>;
  bridge?: { lift: number; trayFrom: Point | undefined; trayTo: Point | undefined } | undefined;
}) {
  const { x: fromX, y: fromY } = from;
  const { x: toX, y: toY } = to;
  const lift = bridge?.lift;
  const { x: trayFromX, y: trayFromY } = bridge?.trayFrom ?? {};
  const { x: trayToX, y: trayToY } = bridge?.trayTo ?? {};
  const frames = useMemo(() => Array.from({ length: 29 }, (_, frame) => {
    const { main, branches } = arcPath({ x: fromX, y: fromY }, { x: toX, y: toY }, frame, lift);
    return { main: Skia.Path.MakeFromSVGString(main) ?? Skia.Path.Make(),
      branches: Skia.Path.MakeFromSVGString(branches) ?? Skia.Path.Make() };
  }), [fromX, fromY, toX, toY, lift]);
  const lowerFrames = useMemo(() => {
    if (trayFromX === undefined || trayFromY === undefined || trayToX === undefined || trayToY === undefined) return [];
    return Array.from({ length: 17 }, (_, frame) => Skia.Path.MakeFromSVGString(
      arcPath({ x: trayFromX, y: trayFromY }, { x: trayToX, y: trayToY }, frame, 4).main));
  }, [trayFromX, trayFromY, trayToX, trayToY]);
  const frame = useDerivedValue(() => reducedMotion ? 2 : Math.floor(clock.value * 15) % frames.length);
  const main = useDerivedValue(() => frames[frame.value]!.main);
  const branches = useDerivedValue(() => frames[frame.value]!.branches);
  const lower = useDerivedValue(() => lowerFrames[reducedMotion ? 5 : Math.floor(clock.value * 9) % 17] ?? '');
  const opacity = useDerivedValue(() => reducedMotion ? 0.85 : energy ? energy.value :
    0.48 + noise(Math.floor(clock.value * 23)) * 0.25);
  return <Group opacity={opacity} blendMode="plus" style="stroke" strokeCap="round" strokeJoin="round">
    {bridge && <Group opacity={0.46}>
      <Path path={lower} color="#78b6ff" strokeWidth={6}><BlurMask blur={5} style="normal" /></Path>
      <Path path={lower} color="#b0dbff" strokeWidth={1.45} />
    </Group>}
    {arcInk.map(([part, color, strokeWidth, blur]) =>
      <Path key={color} path={part === 'main' ? main : branches} color={color} strokeWidth={strokeWidth}>
        {blur > 0 && <BlurMask blur={blur} style="normal" />}
      </Path>)}
    {!energy && [from, to].map((point, index) => <Group key={index} style="fill">
      <Circle cx={point.x} cy={point.y} r={19}>
        <RadialGradient c={vec(point.x, point.y)} r={19} colors={['#79cffa', '#79cffa70', '#79cffa00']} />
      </Circle>
      <Path path={impactStar(point)} color="#effcff" />
    </Group>)}
  </Group>;
}

const weatherInk: Record<Weather, string> = {
  clear: '#b1ced5', rain: '#8bd0ef', frost: '#d3ebff', lightning: '#a4baff', blood_moon: '#ff8473', aurora: '#68dbb4',
};

export function Impact({ to, progress, weather, width }: {
  to: Point; progress: SharedValue<number>; weather: Weather; width: number;
}) {
  const color = weatherInk[weather];
  const flare = useDerivedValue(() => (1 - progress.value) ** 3);
  const radius = useDerivedValue(() => 6 + 23 * progress.value);
  const sparks = useDerivedValue(() => {
    let path = '';
    for (let i = 0; i < 12; i++) {
      const angle = i * 2.4;
      const d = (8 + progress.value * 38) * (0.48 + noise(i));
      path += 'M' + (to.x + Math.cos(angle) * d) + ' ' + (to.y + Math.sin(angle) * d) +
        'l' + Math.cos(angle) * 4 + ' ' + Math.sin(angle) * 4;
    }
    return path;
  });
  return <Group opacity={flare} blendMode="plus">
    <Circle cx={to.x} cy={to.y} r={Math.min(38, width * 0.12)}>
      <RadialGradient c={vec(to.x, to.y)} r={Math.min(38, width * 0.12)} colors={[color, color + '60', color + '00']} />
    </Circle>
    <Circle cx={to.x} cy={to.y} r={radius} color={color} style="stroke" strokeWidth={1.2} />
    <Path path={sparks} color="#fff3d9" style="stroke" strokeWidth={1.4} />
  </Group>;
}

export function LightningContact({ at, radius, elapsed }: { at: Point; radius: number; elapsed: SharedValue<number> }) {
  const light = useDerivedValue(() => 0.76 * Math.max(0, 1 - elapsed.value / 120));
  return <Group opacity={light} blendMode="plus">
    <Circle cx={at.x} cy={at.y} r={radius}>
      <RadialGradient c={vec(at.x, at.y)} r={radius} colors={['#e5faff', '#76ddff7a', '#76ddff00']} />
    </Circle>
    <Path path={impactStar(at)} color="#f4fbff" />
  </Group>;
}

export function FailedBolt({ at, elapsed, outcome, reducedMotion = false }: {
  at: Point; elapsed: SharedValue<number>; outcome: 'absorbed' | 'fizzle'; reducedMotion?: boolean;
}) {
  const absorbed = outcome === 'absorbed';
  const opacity = useDerivedValue(() => reducedMotion ? 0.45 : 0.65 * Math.max(0, 1 - elapsed.value / (absorbed ? 160 : 85)));
  return absorbed
    ? <Circle cx={at.x} cy={at.y} r={11} opacity={opacity} color="#92bbc5" style="stroke" strokeWidth={1.2} />
    : <Path path={`M${at.x - 3} ${at.y - 9}l4 5-3 2 4 4`} opacity={opacity} color="#a3bcc8"
      style="stroke" strokeWidth={1.4} strokeCap="round" />;
}

function ShardBurst({ at, seed, elapsed, crystal }: {
  at: ShatterOrigin; seed: number; elapsed: SharedValue<number>; crystal: boolean;
}) {
  const radius = Math.min(at.radius, 38) * 1.4;
  const travel = useDerivedValue(() => {
    const ms = elapsed.value;
    return ms <= 83 ? 0.8 * (1 - (1 - ms / 83) ** 2) : 0.8 + 0.2 * Math.min(1, (ms - 83) / 117);
  });
  const fall = useDerivedValue(() => Math.min(1, elapsed.value / 200));
  const shards = useDerivedValue(() => shardPath(at, radius, seed, travel.value, fall.value));
  const accent = useDerivedValue(() => crystal ? '' : shardPath(at, radius * 0.68, seed + 59, travel.value, fall.value, true));
  const opacity = useDerivedValue(() => Math.min(1, (1 - fall.value) / 0.58));
  const ring = useDerivedValue(() => radius * (0.3 + travel.value));
  return <Group opacity={opacity}>
    <Path path={shards} color={crystal ? '#c9f3ff' : '#111A21'} />
    <Path path={shards} color={crystal ? '#ffffff' : '#B4D3DC'} style="stroke" strokeWidth={0.8} />
    {crystal ? <Circle cx={at.x} cy={at.y} r={ring} color="#9fe6ff" style="stroke" strokeWidth={2.2} blendMode="plus" />
      : <Path path={accent} color="#b53953" />}
  </Group>;
}

function Ring({ at, radius, progress, color }: { at: Point; radius: number; progress: SharedValue<number>; color: string }) {
  const r = useDerivedValue(() => radius * (0.55 + progress.value * 0.45));
  const opacity = useDerivedValue(() => 1 - progress.value);
  return <Circle cx={at.x} cy={at.y} r={r} color={color} opacity={opacity} style="stroke" strokeWidth={2} blendMode="plus" />;
}

/** Draws every beat of one cascade moment at once. Reduced motion shows the results only. */
export function CascadeFlash({ strike, layout, width, height, clock, reducedMotion, origins }: {
  strike: CanvasStrike; layout: BoardScene; width: number; height: number; clock: SharedValue<number>; reducedMotion: boolean;
  origins: ReadonlyMap<number, ShatterOrigin>;
}) {
  const progress = useSharedValue(0);
  useEffect(() => {
    progress.value = 0;
    if (!reducedMotion) progress.value = withTiming(1, { duration: 620, easing: Easing.out(Easing.quad) });
    return () => cancelAnimation(progress);
  }, [strike, reducedMotion, progress]);
  const elapsed = useDerivedValue(() => elapsedImpactMs(progress.value, 620));
  const energy = useDerivedValue(() => lightningEnergy(elapsed.value));
  if (reducedMotion) return null;
  const arc = { clock, energy, reducedMotion };
  let lit = false;
  const contactOnce = (at: Point, cell: number) => {
    if (lit) return null;
    lit = true;
    return <LightningContact at={at} radius={Math.min(42, (layout.trays[cell]?.width ?? width) * 0.65)} elapsed={elapsed} />;
  };
  return <>{strike.beats?.map((beat, index) => {
    const at = strikePoint(layout, beat.cell);
    if (!at) return null;
    const radius = Math.min(38, (layout.trays[beat.cell]?.width ?? width) * 0.46);
    const source = 'from' in beat && beat.from !== undefined ? strikePoint(layout, beat.from) : undefined;
    switch (beat.kind) {
      case 'shield': return <Ring key={index} at={at} radius={radius} progress={progress} color="#8cbac1" />;
      case 'reaction': return <Ring key={index} at={at} radius={radius} progress={progress}
        color={beat.reaction ? '#e5bc74' : weatherInk[beat.weather]} />;
      case 'fern': return <Impact key={index} to={at} progress={progress} weather="rain" width={width} />;
      case 'bolt': {
        if (beat.outcome !== 'hit') return <FailedBolt key={index} at={at} elapsed={elapsed} outcome={beat.outcome} />;
        const redirected = beat.redirect === undefined ? undefined : strikePoint(layout, beat.redirect);
        return <Group key={index}>
          <ElectricArc from={{ x: Math.max(3, Math.min(width - 3, at.x - 15)), y: Math.min(at.y - 24, height * 0.06) }} to={at} {...arc} />
          {redirected && <ElectricArc from={at} to={redirected} {...arc} />}
          {contactOnce(redirected ?? at, beat.redirect ?? beat.cell)}
        </Group>;
      }
      case 'strike': return <Group key={index}>
        {source && beat.weather === 'lightning' && <ElectricArc from={source} to={at} {...arc} />}
        {beat.weather === 'lightning' ? contactOnce(at, beat.cell)
          : <Impact to={at} progress={progress} weather={beat.weather} width={width} />}
      </Group>;
      case 'resolution': return beat.outcome === 'accepted' ? null
        : <ShardBurst key={index} at={origins.get(beat.cell) ?? { ...at, radius }} seed={beat.cell * 41} elapsed={elapsed}
          crystal={beat.outcome === 'intercepted'} />;
      default: return null;
    }
  })}</>;
}

/** Held still until the outcome. A saved plant and a lost one crack the same way. */
export function FrozenCracks({ layout, cell }: { layout: BoardScene; cell: number }) {
  const at = shatterOrigin(layout, cell);
  const path = at && fractureStar(at, at.radius, cell * 41);
  return path && <Group style="stroke" strokeJoin="round">
    <Path path={path} color="#0a0d10d0" strokeWidth={4} />
    <Path path={path} color="#f5fbff" strokeWidth={1.6} />
  </Group>;
}

/** Two beats, then a hold, while every plant that could really shatter glows. */
export function Heartbeat({ layout, cells, width, height }: {
  layout: BoardScene; cells: readonly number[]; width: number; height: number;
}) {
  const time = useSharedValue(0);
  useEffect(() => {
    time.value = withTiming(heartbeatMs, { duration: heartbeatMs, easing: Easing.linear });
    return () => cancelAnimation(time);
  }, [time]);
  const pulse = useDerivedValue(() => {
    const thump = (at: number) => time.value < at ? 0 : Math.exp(-(time.value - at) / 110);
    return Math.min(1, thump(0) * 0.7 + thump(250)) * 0.7 + time.value / heartbeatMs * 0.3;
  });
  const glow = useDerivedValue(() => 0.35 + pulse.value * 0.65);
  return <>
    <Rect x={0} y={0} width={width} height={height} opacity={pulse}>
      <RadialGradient c={vec(width / 2, height / 2)} r={Math.max(width, height) * 0.62} colors={['#8f142400', '#8f142400', '#8f142499']} />
    </Rect>
    <Group opacity={glow}>{cells.map(cell => {
      const at = strikePoint(layout, cell);
      const radius = (layout.trays[cell]?.width ?? 0) * 0.5;
      return at && <Circle key={cell} cx={at.x} cy={at.y} r={radius}>
        <RadialGradient c={vec(at.x, at.y)} r={radius} colors={['#f47b8780', '#f47b8728', '#f47b8700']} />
      </Circle>;
    })}</Group>
  </>;
}

/** Rain through a roof that a giant has burst. Path geometry only, so it stays off the live shader budget. */
export function RoofRain({ column, wind, width, height, clock, reducedMotion }: {
  column: string; wind: Wind; width: number; height: number; clock: SharedValue<number>; reducedMotion: boolean;
}) {
  const clip = useMemo(() => Skia.Path.MakeFromSVGString(column), [column]);
  return clip && <Group clip={clip} blendMode="plus">
    <ParticleTile weather="rain" near {...{ wind, width, height, clock, reducedMotion }} />
    <ParticleTile weather="rain" near={false} {...{ wind, width, height, clock, reducedMotion }} />
  </Group>;
}

export function LightningGlass({ width, height, clock, reducedMotion }: {
  width: number; height: number; clock: SharedValue<number>; reducedMotion: boolean;
}) {
  const flash = useDerivedValue(() => reducedMotion ? 0.08 :
    0.038 + 0.23 * Math.max(0, Math.sin(clock.value * 1.14)) ** 42);
  return <Rect x={0} y={0} width={width} height={height * 0.66} opacity={flash} blendMode="plus">
    <RadialGradient c={vec(width * 0.5, 0)} r={height * 0.65} colors={['#afc4ff', '#a0b4ff80', '#90a4ff00']} />
  </Rect>;
}

export function StormAtmosphere({ layout, weather, wind, width, height, clock, reducedMotion, showRime = true }: {
  layout: BoardScene; weather: Weather; wind: Wind; width: number; height: number; clock: SharedValue<number>;
  reducedMotion: boolean;
  showRime?: boolean;
}) {
  const rain = weather === 'rain' || weather === 'lightning';
  if (weather === 'clear') return null;
  if (weather === 'aurora') return <AuroraVeil {...{ width, height, clock, reducedMotion }} />;
  return <Group blendMode="plus">
    {weather === 'blood_moon' && <Rect x={0} y={0} width={width} height={height}>
      <RadialGradient c={vec(width * 0.22, height * 0.27)} r={width * 0.68}
        colors={['#fe634849', '#df2a391b', '#df2a3900']} />
    </Rect>}
    {weather === 'frost' && showRime && <FrostRime {...{ layout, width, height }} />}
    <ParticleTile {...{ weather, wind, width, height, clock, reducedMotion }} near={false} />
    {rain && <>
      <ParticleTile {...{ weather, wind, width, height, clock, reducedMotion }} near />
      <TabletopSpray layout={layout} clock={clock} reducedMotion={reducedMotion} />
    </>}
  </Group>;
}

export class AtmosphereBoundary extends Component<PropsWithChildren, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.warn('Storm atmosphere could not be drawn.', error);
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export function FrostRime({ layout, width, height }: { layout: BoardScene; width: number; height: number }) {
  const picture = useMemo(() => recordPicture(width, height, canvas => drawFrostRime(canvas, layout, width, height)),
    [height, layout, width]);
  return <Picture picture={picture} />;
}

function ParticleTile({ weather, wind, width, height, clock, reducedMotion, near }: {
  weather: Weather; wind: Wind; width: number; height: number; clock: SharedValue<number>;
  reducedMotion: boolean; near: boolean;
}) {
  const rain = weather === 'rain' || weather === 'lightning';
  const geometry = useMemo(() => Skia.Path.MakeFromSVGString(weatherParticles(weather, wind, width, height, near)),
    [weather, wind, width, height, near]);
  const { x, y } = particleTravel(weather, wind, near);
  const transform = useDerivedValue(() => {
    const time = reducedMotion ? 0 : clock.value;
    return [{ translateX: ((time * x % width) + width) % width },
      { translateY: ((time * y % height) + height) % height }];
  });
  return geometry && <Path path={geometry} color={weatherInk[weather]} opacity={rain ? (near ? 0.65 : 0.33) : 0.42}
    transform={transform} />;
}

function TabletopSpray({ layout, clock, reducedMotion }: {
  layout: BoardScene; clock: SharedValue<number>; reducedMotion: boolean;
}) {
  const frames = useMemo(() => Array.from({ length: 15 }, (_, i) =>
    Skia.Path.MakeFromSVGString(tabletopSplashes(layout, i / 30)) ?? Skia.Path.Make()), [layout]);
  const current = useDerivedValue(() => frames[reducedMotion ? 0 : Math.floor(clock.value * 30) % frames.length]!);
  return <Path path={current} color="#cae9f9" style="stroke" strokeCap="round" opacity={0.52} strokeWidth={0.85} />;
}

function AuroraVeil({ width, height, clock, reducedMotion }: {
  width: number; height: number; clock: SharedValue<number>; reducedMotion: boolean;
}) {
  const path = useMemo(() => Skia.Path.MakeFromSVGString(auroraRibbon(width, height)), [width, height]);
  const transform = useDerivedValue(() => [{ translateY: reducedMotion ? 0 : Math.sin(clock.value * 0.9) * height * 0.045 }]);
  return path && <Group transform={transform} style="stroke" strokeCap="round" blendMode="plus">
    {auroraInk.map(([color, width, offset, blur]) => <Path key={color} path={path} color={color}
      strokeWidth={width} transform={[{ translateY: offset }]}>
      <BlurMask blur={blur} style="normal" />
    </Path>)}
  </Group>;
}

export function ThreatEdge({ layout, weather, wind }: { layout: BoardScene; weather: Weather; wind: Wind }) {
  const edge = useMemo(() => Skia.Path.MakeFromSVGString(incomingEdge(layout, wind)), [layout, wind]);
  const color = weatherInk[weather];
  return edge && <Group blendMode="plus" strokeCap="round" style="stroke">
    <Path path={edge} color={color} strokeWidth={8} opacity={0.30}><BlurMask blur={5} style="normal" /></Path>
    <Path path={edge} color={color} strokeWidth={1.15} opacity={0.82} />
  </Group>;
}

/**
 * Living Weather Circuit: one unmistakable continuous ricocheting bolt bed-to-bed through every conducted arc and
 * Copper Reed redirect, with a sequential impact burst at each bed it passes. Presentation only.
 */
export function WeatherCircuit({ layout, cells, clock, reducedMotion }: {
  layout: BoardScene; cells: readonly number[]; clock: SharedValue<number>; reducedMotion: boolean;
}) {
  const points = useMemo(() => cells.flatMap(cell => strikePoint(layout, cell) ?? []), [layout, cells]);
  const key = points.map(point => point.x.toFixed(1) + ',' + point.y.toFixed(1)).join(';');
  const frames = useMemo(() => Array.from({ length: 23 }, (_, frame) => {
    let main = '';
    let branches = '';
    for (let index = 1; index < points.length; index++) {
      const segment = arcPath(points[index - 1]!, points[index]!, frame * 7 + index * 13, 6);
      main += index === 1 ? segment.main : segment.main.replace(/^M[^L]*/, '');
      branches += segment.branches;
    }
    return { main: Skia.Path.MakeFromSVGString(main) ?? Skia.Path.Make(), branches: Skia.Path.MakeFromSVGString(branches) ?? Skia.Path.Make() };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [key]);
  const travel = useSharedValue(reducedMotion ? 1 : 0);
  useEffect(() => {
    if (reducedMotion) return;
    travel.value = 0;
    travel.value = withTiming(1, { duration: 260 + 140 * points.length, easing: Easing.out(Easing.cubic) });
    return () => cancelAnimation(travel);
  }, [key, reducedMotion, travel, points.length]);
  const frame = useDerivedValue(() => reducedMotion ? 3 : Math.floor(clock.value * 17) % frames.length);
  const main = useDerivedValue(() => frames[frame.value]!.main);
  const branches = useDerivedValue(() => frames[frame.value]!.branches);
  const flicker = useDerivedValue(() => reducedMotion ? 0.9 : 0.72 + noise(Math.floor(clock.value * 29)) * 0.28);
  if (points.length < 2) return null;
  return <Group blendMode="plus">
    <Group opacity={flicker} style="stroke" strokeCap="round" strokeJoin="round">
      {arcInk.map(([part, color, strokeWidth, blur]) =>
        <Path key={part + color} path={part === 'main' ? main : branches} color={color} strokeWidth={strokeWidth * 1.15}
          start={0} end={travel}>
          {blur > 0 && <BlurMask blur={blur} style="normal" />}
        </Path>)}
    </Group>
    {points.map((point, index) => <CircuitBurst key={index} at={point} index={index} count={points.length} travel={travel} />)}
  </Group>;
}

function CircuitBurst({ at, index, count, travel }: { at: Point; index: number; count: number; travel: SharedValue<number> }) {
  // Each bed lights as the bolt reaches it, then rings outward.
  const threshold = count <= 1 ? 0 : index / (count - 1);
  const ring = useDerivedValue(() => Math.max(0, Math.min(1, (travel.value - threshold) * 4 + (travel.value >= 1 ? 1 : 0))));
  const radius = useDerivedValue(() => 8 + ring.value * 22);
  const opacity = useDerivedValue(() => travel.value + 0.001 >= threshold ? 0.95 - ring.value * 0.35 : 0);
  return <Group opacity={opacity}>
    <Circle cx={at.x} cy={at.y} r={radius} style="fill">
      <RadialGradient c={vec(at.x, at.y)} r={30} colors={['#effcff', '#79cffa99', '#565fff00']} />
    </Circle>
    <Path path={impactStar(at)} color="#effcff" />
  </Group>;
}
