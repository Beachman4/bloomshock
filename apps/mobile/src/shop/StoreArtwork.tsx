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

const merchandiseDrawings = {
  bs_arch_9999: {
    silhouette: 'M12 76V51L34 36L45 42V28L64 10L83 28V42L94 36L116 51V76Z',
    linework: 'M7 77H121M12 52H45M83 52H116M45 29H83M24 45V75M35 44V75M94 44V75M105 45V75M45 29V75M83 29V75M54 75V56Q54 45 64 39Q74 45 74 56V75M58 33L64 26L70 33Z',
    accent: 'M16 66H42M86 66H112M64 44V73',
    color: colors.water,
  },
  bs_gal_4999: {
    silhouette: 'M23 76V19H105V76Z M17 15H111V20H17Z',
    linework: 'M17 77H111M30 22V73M98 22V73M36 68H92M38 41V33Q38 27 47 24Q56 27 56 33V41ZM71 41V33Q71 27 80 24Q89 27 89 33V41ZM39 64V52H56V64ZM72 64V52H89V64Z',
    accent: 'M47 29L51 34L47 38L43 34ZM80 29L84 34L80 38L76 34ZM42 61Q48 51 53 61M75 61Q81 51 86 61',
    color: colors.gold,
  },
  bs_petevo_4999: {
    silhouette: 'M28 75L36 62H92L100 75Z M64 55Q39 54 31 24Q51 21 62 44Q44 16 64 9Q85 16 66 44Q78 21 97 24Q89 54 64 55Z',
    linework: 'M26 76H102M32 70H96M64 61V43M38 29Q54 35 61 50M90 29Q74 35 67 50M64 18V36',
    accent: 'M14 37H26M20 31V43M104 48H116M110 42V54M64 11L68 17L64 23L60 17Z',
    color: colors.rarity.epic,
  },
  bs_wx_9999: {
    silhouette: 'M29 44A35 33 0 1 1 99 44A35 33 0 1 1 29 44Z',
    linework: 'M23 44H105M64 8V15M64 73V80M17 44H24M104 44H111M37 17L42 23M87 23L92 17M37 71L42 65M87 65L92 71M51 72L45 79H83L77 72',
    accent: 'M40 38Q43 30 52 32Q56 21 66 26Q73 27 77 35Q84 33 88 40H40ZM65 43L55 54H66L60 65M43 46L39 52M82 47L78 53',
    color: colors.rarity.rare,
  },
  bs_set_4999: {
    silhouette: 'M21 47L37 37H91L107 47V72L99 77H29L21 72Z M37 35V20L55 11L105 23L91 37H42Z',
    linework: 'M21 47H107M27 52V70L32 73H96L101 70V52M43 22L55 16L96 25L89 32H43ZM37 56H48V67H37ZM80 56H91V67H80Z',
    accent: 'M64 53L72 61L64 69L56 61ZM62 61H66M55 29L60 23L65 29M69 29L73 23L79 29',
    color: colors.amber,
  },
  bs_totem_1999: {
    silhouette: 'M32 42A32 30 0 1 1 96 42A32 30 0 1 1 32 42Z M37 58H91L98 75H30Z',
    linework: 'M36 77H92M40 63H88L91 71H37ZM44 34A23 22 0 0 1 75 19M85 38A23 22 0 0 1 70 55',
    accent: 'M41 42Q64 23 87 42Q64 61 41 42ZM58 42A6 6 0 1 1 70 42A6 6 0 1 1 58 42ZM55 67H73',
    color: colors.crimson,
  },
  bs_totem_4999: {
    silhouette: 'M27 74L36 65H92L101 74Z M64 65L43 47V24L64 14L85 24V47Z',
    linework: 'M30 76H98M37 70H91M64 20L78 28V45L64 57L50 45V28ZM64 26L72 38L64 50L56 38Z',
    accent: 'M9 36Q24 20 43 24Q67 31 97 13M12 45Q28 30 43 35Q82 40 116 19M15 52Q26 44 36 44M91 44Q105 39 117 29',
    color: colors.success,
  },
  bs_totem_9999: {
    silhouette: 'M29 77V70H37V62H46L51 53H58L55 35L64 11L73 35L70 53H77L82 62H91V70H99V77Z',
    linework: 'M37 70H91M46 62H82M51 53H77M56 66H72M64 14V50M55 35H73M61 49L64 53L67 49',
    accent: 'M17 47L48 31M22 57L46 39M80 31L111 47M82 39L106 57M41 15L47 20M87 15L81 20M64 4V8',
    color: colors.rarity.epic,
  },
} as const;

export type StoreArtworkTier = number | 'greenhouse' | keyof typeof merchandiseDrawings;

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

export function StoreArtwork({ tier, large = false }: { tier: StoreArtworkTier; large?: boolean }) {
  const width = large ? 232 : typeof tier === 'number' || tier === 'greenhouse' ? 112 : 104;
  const artwork = useMemo(() => <StoreDrawing tier={tier} />, [tier]);
  return <ArtworkSnapshot name={`store-${tier}`} width={width} height={width * 90 / 128}
    sourceWidth={128} sourceHeight={90} artwork={artwork} />;
}

function StoreDrawing({ tier }: { tier: StoreArtworkTier }) {
  if (typeof tier !== 'number' && tier !== 'greenhouse') {
    const art = merchandiseDrawings[tier];
    return <>
      <Circle cx={64} cy={43} r={35} color={art.color} opacity={0.1} />
      <Oval x={13} y={72} width={102} height={12} color={colors.obsidian} />
      <Path path={art.silhouette}>
        <LinearGradient start={vec(26, 16)} end={vec(93, 78)} colors={[colors.raised, colors.deep, colors.trace]} />
      </Path>
      <Path path={art.silhouette} color={colors.brass} style="stroke" strokeWidth={1.2} strokeJoin="round" />
      <Path path={art.linework} color={colors.gold} opacity={0.8} style="stroke" strokeWidth={1} />
      <Path path={art.accent} color={art.color} style="stroke" strokeWidth={1.4} strokeCap="round" />
    </>;
  }
  if (tier === 6) return <Reservoir />;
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
          <Path path="M0 -9Q-2 -5 -5 0A5 5 0 1 0 5 0Q3 -4 0 -9Z" color={colors.water} />
          <Circle cx={-1} cy={0} r={1.4} color={colors.text} />
        </Group>)}
    </>}
  </>;
}

const reservoirFrame = 'M7 75V56L22 43L35 53V36Q36 19 64 9Q92 19 93 36V53L106 43L121 56V75Z';

function Reservoir() {
  return <>
    <Circle cx={64} cy={44} r={37} color={colors.water} opacity={0.14} />
    <Circle cx={64} cy={44} r={37} color={colors.brass} opacity={0.45} style="stroke" strokeWidth={0.75} />
    <Oval x={4} y={76} width={120} height={11} color={colors.obsidian} />
    <Path path="M28 13L18 23H25L15 36M106 8L98 20H107L97 35" color={colors.water} style="stroke" strokeWidth={1.25} />
    <Path path={reservoirFrame}>
      <LinearGradient start={vec(38, 16)} end={vec(92, 77)} colors={[colors.slate, colors.raised, colors.obsidian]} />
    </Path>
    <Path path={reservoirFrame} color={colors.gold} style="stroke" strokeWidth={1.4} strokeJoin="round" />
    <Path path="M35 37H93M44 59V38Q44 25 64 15Q84 25 84 38V59M64 14V32M52 36V24M76 36V24M8 57H35M93 57H120M22 46V72M106 46V72M35 55V72M93 55V72M13 69H34M94 69H115"
      color={colors.brass} style="stroke" strokeWidth={1.05} />
    <Path path="M64 24L70 33L64 38L58 33Z" color={colors.gold} />
    <Path path="M46 43H82L78 49H50Z M56 47H72L76 64L84 70H44L52 64Z">
      <LinearGradient start={vec(59, 45)} end={vec(72, 71)} colors={[colors.text, colors.water, colors.slate]} />
    </Path>
    <Path path="M46 43H82M49 61Q57 57 57 51M62 49L60 64M66 48L68 65M75 55L81 66M39 71Q63 64 89 71M54 75Q67 72 78 75"
      color={colors.water} style="stroke" strokeWidth={1.1} />
    <Path path="M15 74H113L107 80H21Z M28 80H100L95 84H33Z" color={colors.trace} />
    <Path path="M15 74H113L107 80H21Z M28 80H100L95 84H33Z M4 84H124" color={colors.brass} style="stroke" strokeWidth={1.1} />
    <Circle cx={64} cy={8} r={2} color={colors.text} />
  </>;
}
