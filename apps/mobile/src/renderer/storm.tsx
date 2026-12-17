import type { Weather, Wind } from '@bloomshock/engine';
import { BlurMask, Circle, Fill, Group, Path, Picture, RadialGradient, Rect, Skia, vec } from '@shopify/react-native-skia';
import { Component, useEffect, useMemo, type PropsWithChildren } from 'react';
import { cancelAnimation, Easing, useDerivedValue, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import { heartbeatMs } from '../conservatory/risk';
import { recordPicture } from './artwork';
import { drawFrostRime } from './frost-rime';
import type { BoardScene } from './scene';
import { arcInk, arcPath, auroraInk, auroraRibbon, bedPoint, fractureStar, impactStar, incomingEdge, noise, particleTravel,
  shardPath, strikePoint, tabletopSplashes, weatherParticles, type Point } from './storm-geometry';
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
    0.63 + noise(Math.floor(clock.value * 23)) * 0.34);
  return <Group opacity={opacity} blendMode="plus" style="stroke" strokeCap="round" strokeJoin="round">
    {bridge && <Group opacity={0.46}>
      <Path path={lower} color="#78b6ff" strokeWidth={6}><BlurMask blur={5} style="normal" /></Path>
      <Path path={lower} color="#b0dbff" strokeWidth={1.45} />
    </Group>}
    {arcInk.map(([part, color, strokeWidth, blur]) =>
      <Path key={color} path={part === 'main' ? main : branches} color={color} strokeWidth={strokeWidth}>
        {blur > 0 && <BlurMask blur={blur} style="normal" />}
      </Path>)}
    {[from, to].map((point, index) => <Group key={index} style="fill">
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

export function Impact({ to, progress, weather, lightning, width }: {
  to: Point; progress: SharedValue<number>; weather: Weather; lightning: boolean; width: number;
}) {
  const color = weatherInk[weather];
  const flare = useDerivedValue(() => (1 - progress.value) ** 3);
  const flash = useDerivedValue(() => lightning ? 0.16 * (1 - progress.value) ** 9 : 0);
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
  return <>
    <Fill color={color} opacity={flash} blendMode="plus" />
    <Group opacity={flare} blendMode="plus">
      <Circle cx={to.x} cy={to.y} r={Math.min(38, width * 0.12)}>
        <RadialGradient c={vec(to.x, to.y)} r={Math.min(38, width * 0.12)} colors={[color, color + '60', color + '00']} />
      </Circle>
      <Circle cx={to.x} cy={to.y} r={radius} color={color} style="stroke" strokeWidth={1.2} />
      <Path path={sparks} color="#fff3d9" style="stroke" strokeWidth={1.4} />
    </Group>
  </>;
}

function ShardBurst({ at, radius, seed, progress, crystal }: {
  at: Point; radius: number; seed: number; progress: SharedValue<number>; crystal: boolean;
}) {
  const shards = useDerivedValue(() => shardPath(at, radius, seed, progress.value));
  const opacity = useDerivedValue(() => (1 - progress.value) ** 1.3);
  const ring = useDerivedValue(() => radius * (0.3 + progress.value));
  return <Group opacity={opacity}>
    <Path path={shards} color={crystal ? '#c9f3ff' : '#d9505f'} />
    <Path path={shards} color={crystal ? '#ffffff' : '#ffc3b4'} style="stroke" strokeWidth={0.8} />
    {crystal && <Circle cx={at.x} cy={at.y} r={ring} color="#9fe6ff" style="stroke" strokeWidth={2.2} blendMode="plus" />}
  </Group>;
}

function Ring({ at, radius, progress, color }: { at: Point; radius: number; progress: SharedValue<number>; color: string }) {
  const r = useDerivedValue(() => radius * (0.55 + progress.value * 0.45));
  const opacity = useDerivedValue(() => 1 - progress.value);
  return <Circle cx={at.x} cy={at.y} r={r} color={color} opacity={opacity} style="stroke" strokeWidth={2} blendMode="plus" />;
}

/** Draws every beat of one cascade moment at once. Reduced motion shows the results only. */
export function CascadeFlash({ strike, layout, width, height, clock, reducedMotion }: {
  strike: CanvasStrike; layout: BoardScene; width: number; height: number; clock: SharedValue<number>; reducedMotion: boolean;
}) {
  const progress = useSharedValue(0);
  useEffect(() => {
    progress.value = 0;
    if (!reducedMotion) progress.value = withTiming(1, { duration: 620, easing: Easing.out(Easing.quad) });
    return () => cancelAnimation(progress);
  }, [strike, reducedMotion, progress]);
  const energy = useDerivedValue(() => (1 - progress.value) * (0.76 + Math.sin(clock.value * 81) * 0.23));
  if (reducedMotion) return null;
  const arc = { clock, energy, reducedMotion };
  // The whole-board flash belongs to one impact. Several at once would white out the glass.
  let flashed = false;
  const flashOnce = (lightning: boolean) => {
    const first = lightning && !flashed;
    flashed ||= lightning;
    return first;
  };
  return <>{strike.beats?.map((beat, index) => {
    const at = strikePoint(layout, beat.cell) ?? bedPoint(layout, beat.cell);
    if (!at) return null;
    const radius = Math.min(38, (layout.trays[beat.cell]?.width ?? width) * 0.46);
    const source = 'from' in beat && beat.from !== undefined ? strikePoint(layout, beat.from) : undefined;
    switch (beat.kind) {
      case 'shield': return <Ring key={index} at={at} radius={radius} progress={progress} color="#8cbac1" />;
      case 'reaction': return <Ring key={index} at={at} radius={radius} progress={progress}
        color={beat.reaction ? '#e5bc74' : weatherInk[beat.weather]} />;
      case 'fern': return <Impact key={index} to={at} progress={progress} weather="rain" lightning={false} width={width} />;
      case 'bolt': {
        const redirected = beat.redirect === undefined ? undefined : strikePoint(layout, beat.redirect);
        return <Group key={index}>
          <ElectricArc from={{ x: Math.max(3, Math.min(width - 3, at.x - 15)), y: Math.min(at.y - 24, height * 0.06) }} to={at} {...arc} />
          {redirected && <ElectricArc from={at} to={redirected} {...arc} />}
          <Impact to={redirected ?? at} progress={progress} weather="lightning" lightning={flashOnce(true)} width={width} />
        </Group>;
      }
      case 'strike': return <Group key={index}>
        {source && beat.weather === 'lightning' && <ElectricArc from={source} to={at} {...arc} />}
        <Impact to={at} progress={progress} weather={beat.weather} lightning={flashOnce(beat.weather === 'lightning')} width={width} />
      </Group>;
      case 'resolution': return beat.outcome === 'accepted' ? null
        : <ShardBurst key={index} at={at} radius={radius * 1.5} seed={beat.cell * 41} progress={progress}
          crystal={beat.outcome === 'intercepted'} />;
      default: return null;
    }
  })}</>;
}

/** Held still until the outcome. A saved plant and a lost one crack the same way. */
export function FrozenCracks({ layout, cell }: { layout: BoardScene; cell: number }) {
  const at = strikePoint(layout, cell);
  const radius = (layout.trays[cell]?.width ?? 0) * 0.5;
  const path = at && fractureStar(at, radius, cell * 41);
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
