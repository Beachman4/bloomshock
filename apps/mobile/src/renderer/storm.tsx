import type { Weather, Wind } from '@bloomshock/engine';
import { BlurMask, Circle, Fill, Group, Path, Picture, RadialGradient, Rect, Skia, vec } from '@shopify/react-native-skia';
import { Component, useMemo, type PropsWithChildren } from 'react';
import { useDerivedValue, type SharedValue } from 'react-native-reanimated';
import { recordPicture } from './artwork';
import { drawFrostRime } from './frost-rime';
import type { BoardScene } from './scene';
import { arcInk, arcPath, auroraInk, auroraRibbon, impactStar, incomingEdge, noise, particleTravel,
  tabletopSplashes, weatherParticles, type Point } from './storm-geometry';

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
