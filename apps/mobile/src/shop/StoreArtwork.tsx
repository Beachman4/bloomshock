import { Circle, drawAsPicture, Group, ImageFormat, LinearGradient, Oval, Path, rect, vec, type SkPicture } from '@shopify/react-native-skia';
import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { Image, View } from 'react-native';
import { rasterSnapshot } from '../renderer/bake-native';
import { colors } from '../theme';

const vessels = [
  'M18 67Q51 31 114 43Q85 81 18 67Z',
  'M52 19H76V32L83 43V69Q82 76 75 76H53Q45 76 45 69V43L52 32Z',
  'M46 19H82V29Q98 35 98 51V65Q98 76 84 77H44Q30 76 30 65V51Q30 35 46 29Z',
  'M19 48Q20 29 42 25H86Q108 29 109 48V73H19Z',
  'M15 59H113Q107 74 81 74H47Q21 74 15 59Z M49 74H79L88 83H40Z',
] as const;
const details = [
  'M20 67Q56 61 109 45M52 60L61 49M68 57L83 63',
  'M50 19H78V27H50Z M51 46V64M77 47V66',
  'M43 18H85V25H43Z M38 49V63M90 47V66',
  'M19 49H109M23 68H105M34 29V73M94 29V73M58 49H70V61H58Z',
  'M15 59H113M26 66H102M50 81H78M29 55Q37 31 61 50M99 55Q91 31 67 50M64 48V12',
] as const;
const drops = [[55, 42], [73, 53], [64, 29], [43, 55], [87, 39], [33, 43], [96, 52]] as const;
const greenhouse = 'M19 75V48Q19 23 64 9Q109 23 109 48V75Z M8 75H120 M29 75V49Q29 30 64 15Q99 30 99 49V75 M64 16V75 M20 49H108 M47 75V32 M81 75V32';

const snapshots = new Map<string, Promise<string>>();
let snapshotQueue = Promise.resolve();

export function ArtworkSnapshot({ name, width, height, sourceWidth, sourceHeight, artwork, record }: {
  name: string; width: number; height: number; sourceWidth: number; sourceHeight: number;
} & ({ artwork: ReactElement; record?: never } | { artwork?: never; record: () => SkPicture | Promise<SkPicture> })) {
  const [image, setImage] = useState<{ name: string; uri: string }>();
  useEffect(() => {
    let active = true;
    let pending = snapshots.get(name);
    if (!pending) {
      // Spread first-time raster work across frames when several cards mount together.
      pending = snapshotQueue
        .then(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
        .then(() => record ? record() : drawAsPicture(artwork, rect(0, 0, sourceWidth, sourceHeight)))
        .then(picture => {
          try {
            const snapshot = rasterSnapshot(picture, Math.max(sourceWidth, sourceHeight) * 3, 3);
            try { return 'data:image/png;base64,' + snapshot.encodeToBase64(ImageFormat.PNG); }
            finally { snapshot.dispose(); }
          } finally { picture.dispose(); }
        });
      snapshots.set(name, pending);
      snapshotQueue = pending.then(() => undefined, () => { snapshots.delete(name); });
    }
    void pending.then(uri => { if (active) setImage({ name, uri }); }, () => undefined);
    return () => { active = false; };
  }, [name, sourceWidth, sourceHeight, artwork, record]);
  const side = Math.max(sourceWidth, sourceHeight);
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
    style={{ width, height, overflow: 'hidden', alignSelf: 'center' }}>
    {image?.name === name && <Image source={{ uri: image.uri }} resizeMode="stretch" fadeDuration={0}
      style={{ width: width * side / sourceWidth, height: height * side / sourceHeight }} />}
  </View>;
}

export function StoreArtwork({ tier, large = false }: { tier: number | 'greenhouse'; large?: boolean }) {
  const width = large ? 200 : 112;
  const artwork = useMemo(() => <StoreDrawing tier={tier} />, [tier]);
  return <ArtworkSnapshot name={`store-${tier}`} width={width} height={width * 90 / 128}
    sourceWidth={128} sourceHeight={90} artwork={artwork} />;
}

function StoreDrawing({ tier }: { tier: number | 'greenhouse' }) {
  const pass = tier === 'greenhouse';
  const vessel = pass ? 0 : Math.min(tier < 2 ? tier : tier - 1, 4);
  return <>
    <Oval x={11} y={69} width={106} height={13} color={colors.obsidian} />
    {pass ? <>
      <Path path={greenhouse} color={colors.brass} style="stroke" strokeWidth={1.5} />
      <Path path="M64 73V46M64 61Q49 61 48 49Q63 49 64 61M64 57Q64 44 79 43Q79 57 64 57" color={colors.emerald} strokeWidth={2} style="stroke" />
    </> : <>
      <Path path={vessels[vessel]!}>
        <LinearGradient start={vec(20, 27)} end={vec(102, 78)}
          colors={vessel >= 3 ? [colors.gold, colors.trace, colors.brass] : [colors.raised, colors.emerald, colors.deep]} />
      </Path>
      <Path path={vessels[vessel]!} color={colors.brass} style="stroke" strokeWidth={1} />
      <Path path={details[vessel]!} color={colors.gold} style="stroke" strokeWidth={1} />
      {drops.slice(0, tier + 1).map(([x, y], index) =>
        <Group key={x} transform={[{ translateX: x }, { translateY: y - (vessel >= 3 ? 21 : 0) }, { scale: index === 0 ? 1 : 0.7 }]}>
          <Path path="M0 -9Q-2 -5 -5 0A5 5 0 1 0 5 0Q3 -4 0 -9Z" color={colors.cyan} />
          <Circle cx={-1} cy={0} r={1.4} color={colors.text} />
        </Group>)}
    </>}
  </>;
}
