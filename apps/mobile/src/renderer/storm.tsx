import type { Weather, Wind } from '@bloomshock/engine';
import { BlendMode, BlurMask, BlurStyle, Circle, Fill, FilterMode, Group, Image, ImageShader, PaintStyle, Path, RadialGradient, Rect, Skia, StrokeCap, TileMode, vec } from '@shopify/react-native-skia';
import { useEffect, useMemo, useState } from 'react';
import { useDerivedValue, type SharedValue } from 'react-native-reanimated';
import { rasterBoard } from './board-image';
import type { SkImage } from '@shopify/react-native-skia';
import type { BoardScene } from './scene';
import { arcInk, arcPath, impactStar, incomingEdge, noise, particleTravel, tabletopSplashes, weatherParticles, type Point } from './storm-geometry';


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

export function StormAtmosphere({ layout, weather, wind, width, height, clock, reducedMotion }: {
  layout: BoardScene; weather: Weather; wind: Wind; width: number; height: number; clock: SharedValue<number>;
  reducedMotion: boolean;
}) {
  const rain = weather === 'rain' || weather === 'lightning';
  if (weather === 'clear' || weather === 'aurora') return null;
  return <Group blendMode="plus">
    {(weather === 'frost' || weather === 'blood_moon') && [0, width].map(x =>
      <Rect key={x} x={0} y={0} width={width} height={height}>
        <RadialGradient c={vec(x, weather === 'frost' ? height : height * 0.30)}
          r={width * (weather === 'frost' ? 0.36 : 0.52)}
          colors={weather === 'frost' ? ['#b2dbff9e', '#719bdb30', '#719bdb00'] : ['#fe63484d', '#df2a3921', '#df2a3900']} />
      </Rect>)}
    {weather === 'frost' && [0, width].map(x => <Group key={x} transform={[{ translateX: x }, { scaleX: x ? -1 : 1 }]}>
      <Path path={`M0 ${height - 114}l21 47 35 25 28 42m-63-67 38 15m-4 10-14 26m-20-51-9 37m43-11 46 7`}
        color="#bbdcff80" style="stroke" strokeWidth={1.1} />
    </Group>)}
    <ParticleTile {...{ weather, wind, width, height, clock, reducedMotion }} near={false} />
    {rain && <>
      <ParticleTile {...{ weather, wind, width, height, clock, reducedMotion }} near />
      <TabletopSpray benches={layout.benches} clock={clock} reducedMotion={reducedMotion} />
    </>}
  </Group>;
}

function ParticleTile({ weather, wind, width, height, clock, reducedMotion, near }: {
  weather: Weather; wind: Wind; width: number; height: number; clock: SharedValue<number>;
  reducedMotion: boolean; near: boolean;
}) {
  const rain = weather === 'rain' || weather === 'lightning';
  const color = weatherInk[weather];
  const opacity = rain ? (near ? 0.56 : 0.36) : 0.42;
  const strokeWidth = rain ? (near ? 1.65 : 1.15) : 1.35;
  const geometry = useMemo(() => weatherParticles(weather, wind, width, height, near), [weather, wind, width, height, near]);
  const [baked, setBaked] = useState<{ key: string; image: SkImage }>();
  const key = [weather, wind, width, height, near].join(':');
  useEffect(() => {
    if (width <= 0 || height <= 0) return;
    const path = Skia.Path.MakeFromSVGString(geometry);
    if (!path) return;
    try {
      const image = rasterBoard(width, height, canvas => {
        const paint = Skia.Paint();
        try {
          paint.setAntiAlias(true);
          paint.setColor(Skia.Color(color));
          paint.setStyle(PaintStyle.Stroke);
          paint.setStrokeCap(StrokeCap.Round);
          paint.setStrokeWidth(strokeWidth);
          // Copy the geometry across both tile edges so streaks wrap intact.
          for (const dx of [-width, 0, width]) {
            for (const dy of [-height, 0, height]) {
              canvas.save();
              canvas.translate(dx, dy);
              canvas.drawPath(path, paint);
              canvas.restore();
            }
          }
        } finally { paint.dispose(); }
      });
      setBaked({ key, image });
      return () => image.dispose();
    } catch { return; }
    finally { path.dispose(); }
  }, [color, geometry, height, key, strokeWidth, width]);
  const travel = particleTravel(weather, wind, near);
  // ImageShader applies its local transform before fitting image pixels to the rect.
  const pixelWidth = baked?.image.width() ?? width;
  const pixelHeight = baked?.image.height() ?? height;
  const transform = useDerivedValue(() => {
    const time = reducedMotion ? 0 : clock.value;
    return [{ translateX: (time * travel.x % width) * pixelWidth / width },
      { translateY: (time * travel.y % height) * pixelHeight / height }];
  });
  if (baked?.key !== key) return <Path path={geometry} color={color} style="stroke" strokeCap="round"
    strokeWidth={strokeWidth} opacity={opacity} />;
  return <Rect x={0} y={0} width={width} height={height} opacity={opacity}>
    <ImageShader image={baked.image} x={0} y={0} width={width} height={height}
      tx="repeat" ty="repeat" fit="fill" transform={transform} sampling={{ filter: FilterMode.Linear }} />
  </Rect>;
}

function TabletopSpray({ benches, clock, reducedMotion }: {
  benches: BoardScene['benches']; clock: SharedValue<number>; reducedMotion: boolean;
}) {
  const frames = useMemo(() => Array.from({ length: 15 }, (_, i) =>
    Skia.Path.MakeFromSVGString(tabletopSplashes(benches, i / 30)) ?? Skia.Path.Make()), [benches]);
  const current = useDerivedValue(() => frames[reducedMotion ? 0 : Math.floor(clock.value * 30) % frames.length]!);
  return <Path path={current} color="#cae9f9" style="stroke" strokeCap="round" opacity={0.62} strokeWidth={1.25} />;
}

export function AuroraVeil({ width, height, clock, reducedMotion }: {
  width: number; height: number; clock: SharedValue<number>; reducedMotion: boolean;
}) {
  const ribbonY = height * 0.22;
  const top = ribbonY - 124;
  const ribbonHeight = 248;
  const [baked, setBaked] = useState<{ width: number; image: SkImage }>();
  useEffect(() => {
    if (width <= 0) return;
    const y = 124;
    const path = Skia.Path.MakeFromSVGString(`M-20 ${y}Q${width * 0.30} ${y + 88} ${width * 0.60} ${y + 10}T${width + 25} ${y + 27}`);
    if (!path) return;
    try {
      const image = rasterBoard(width, ribbonHeight, canvas => {
        const paint = Skia.Paint();
        try {
          paint.setAntiAlias(true);
          paint.setStyle(PaintStyle.Stroke);
          paint.setStrokeCap(StrokeCap.Round);
          paint.setBlendMode(BlendMode.Plus);
          for (const [color, alpha, stroke, offset, sigma] of [
            ['#968de3', 0.32, 36, 0, 18], [weatherInk.aurora, 0.37, 13, 13, 7], ['#b1ebd0', 0.38, 2.4, 20, 0],
          ] as const) {
            const blur = sigma ? Skia.MaskFilter.MakeBlur(BlurStyle.Normal, sigma, true) : null;
            paint.setColor(Skia.Color(color));
            paint.setAlphaf(alpha);
            paint.setStrokeWidth(stroke);
            paint.setMaskFilter(blur);
            canvas.save();
            canvas.translate(0, offset);
            canvas.drawPath(path, paint);
            canvas.restore();
          }
        } finally { paint.dispose(); }
      });
      setBaked({ width, image });
      return () => image.dispose();
    } catch { return; }
    finally { path.dispose(); }
  }, [ribbonHeight, width]);
  const y = useDerivedValue(() => top + (reducedMotion ? 0 : Math.sin(clock.value * 0.9) * height * 0.045));
  if (baked?.width === width) return <Image image={baked.image} x={0} y={y} width={width} height={ribbonHeight}
    fit="fill" blendMode="plus" />;
  return <Path path={`M-20 ${ribbonY + 20}Q${width * 0.30} ${ribbonY + 108} ${width * 0.60} ${ribbonY + 30}T${width + 25} ${ribbonY + 47}`}
    color="#b1ebd0" opacity={0.38} strokeWidth={2.4} style="stroke" blendMode="plus" />;
}

export function ThreatEdge({ layout, weather, wind, width, height }: {
  layout: BoardScene; weather: Weather; wind: Wind; width: number; height: number;
}) {
  const edge = incomingEdge(layout, wind);
  const color = weatherInk[weather];
  const key = [edge, color, width, height].join(':');
  const [baked, setBaked] = useState<{ key: string; image: SkImage; x: number; y: number; width: number; height: number }>();
  useEffect(() => {
    const path = Skia.Path.MakeFromSVGString(edge);
    if (!path || width <= 0 || height <= 0) return;
    let image: SkImage;
    try {
      const bounds = path.getBounds();
      const padding = 62;
      const x = Math.max(0, bounds.x - padding);
      const y = Math.max(0, bounds.y - padding);
      const glowWidth = Math.min(width, bounds.x + bounds.width + padding) - x;
      const glowHeight = Math.min(height, bounds.y + bounds.height + padding) - y;
      if (glowWidth <= 0 || glowHeight <= 0) return;
      image = rasterBoard(glowWidth, glowHeight, canvas => {
        canvas.translate(-x, -y);
        const paint = Skia.Paint();
        try {
          paint.setAntiAlias(true);
          paint.setStyle(PaintStyle.Stroke);
          paint.setStrokeCap(StrokeCap.Round);
          paint.setBlendMode(BlendMode.Plus);
          paint.setColor(Skia.Color(color));
          for (const [stroke, opacity, sigma] of [[32, 0.23, 15], [7, 0.60, 5]] as const) {
            const blur = Skia.ImageFilter.MakeBlur(sigma, sigma, TileMode.Decal, null);
            paint.setStrokeWidth(stroke);
            paint.setAlphaf(opacity);
            paint.setImageFilter(blur);
            canvas.drawPath(path, paint);
          }
        } finally { paint.dispose(); }
      });
      setBaked({ key, image, x, y, width: glowWidth, height: glowHeight });
    } catch { return; }
    finally { path.dispose(); }
    return () => image.dispose();
  }, [color, edge, height, key, width]);
  return <Group blendMode="plus">
    {baked?.key === key && <Image image={baked.image} x={baked.x} y={baked.y}
      width={baked.width} height={baked.height} fit="fill" />}
    <Path path={edge} color={color} style="stroke" strokeCap="round" strokeWidth={1.9} opacity={0.93} />
  </Group>;
}
