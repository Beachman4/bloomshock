import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { storage } from '../src/platform/native-storage';
import { rasterBoard } from '../src/renderer/board-image';
import { ConservatoryCanvas } from '../src/renderer/ConservatoryCanvas';
import { SpecimenImage } from '../src/renderer/SpecimenImage';
import { speciesArtId } from '../src/renderer/species';
import { PeakShareButton } from '../src/share/PeakShareButton';
import type { Peak } from '../src/share/peak';
import SettingsScreen from '../src/social/SettingsScreen';
import { GardenTour } from '../src/tour/GardenTour';
import { ScrollFade } from '../src/ui/scroll-fade';

const native = vi.hoisted(() => ({
  surface: vi.fn(),
  images: vi.fn(),
  views: vi.fn(),
  cell: vi.fn(),
  artFailed: false,
  frost: vi.fn(),
  button: vi.fn<(props: { label: string; onPress: () => void }) => void>(),
  alert: vi.fn<(title: string, message?: string, buttons?: { text: string; onPress?: () => void }[]) => void>(),
  openURL: vi.fn(),
  deleteAccount: vi.fn(),
  posthogReset: vi.fn(),
  posthogCapture: vi.fn(),
  replace: vi.fn(),
  share: vi.fn(),
}));

vi.mock('react-native', () => ({
  Image: (props: object) => { native.images(props); return null; },
  View: ({ children, ...props }: { children?: ReactNode }) => { native.views(props); return createElement('div', {}, children); },
  Pressable: (props: object) => { native.cell(props); return null; },
  Alert: { alert: native.alert }, Linking: { openURL: native.openURL },
  Platform: { OS: 'ios' }, NativeModules: {}, Share: { share: native.share },
  Switch: () => null, TextInput: () => null,
  StyleSheet: {
    create: (value: object) => value,
    absoluteFill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
    absoluteFillObject: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  },
  PixelRatio: { get: () => 2 },
  useWindowDimensions: () => ({ width: 320, height: 640 }),
}));
vi.mock('react-native-reanimated', () => ({
  Easing: {},
  useSharedValue: (value: unknown) => ({ value }),
  useFrameCallback: () => ({}),
  useDerivedValue: () => ({}),
}));
vi.mock('@shopify/react-native-skia', () => ({
  Canvas: ({ children }: { children?: ReactNode }) => children,
  Group: ({ children }: { children?: ReactNode }) => children,
  BlendMode: {}, FillType: {}, PaintStyle: {}, PathVerb: {}, StrokeCap: {}, StrokeJoin: {}, TileMode: {},
  FilterMode: { Linear: 1 }, MipmapMode: { None: 0 },
  Skia: { Surface: { Make: native.surface }, Color: (color: string) => color },
}));
vi.mock('expo-asset', () => ({}));
vi.mock('expo', () => ({ requireOptionalNativeModule: () => null }));
vi.mock('expo-crypto', () => ({ CryptoDigestAlgorithm: { SHA256: 'SHA-256' }, digestStringAsync: async () => 'card-key', randomUUID: () => 'uuid' }));
vi.mock('expo-file-system', () => ({}));
vi.mock('expo-router', () => ({ useRouter: () => ({ replace: native.replace }) }));
vi.mock('../src/ads/native-adapter', () => ({}));
vi.mock('../src/game/native-store', () => ({
  api: { authenticated: true },
  gardenStore: { getState: () => ({ deleteAccount: native.deleteAccount }) },
  posthog: {
    capture: native.posthogCapture,
    identify: vi.fn(),
    reset: native.posthogReset,
    flush: vi.fn().mockResolvedValue(undefined),
    remoteFlags: () => ({ adsEnabled: false }),
    subscribeFlags: () => () => {},
    fetchFlags: vi.fn().mockResolvedValue({ adsEnabled: false }),
  },
  useGarden: (select: (state: unknown) => unknown) => select({ mode: 'server', connection: 'online', nowMs: 0,
    demo: { quietHours: { startMinute: 1380, durationMinutes: 360 } } }),
}));
vi.mock('../src/conservatory/preferences', () => ({
  useDevicePreferences: (select?: (state: unknown) => unknown) => {
    const preferences = { mutedAlerts: [], masterVolume: 1, sfxVolume: 1, ambienceVolume: 1 };
    return select ? select(preferences) : preferences;
  },
  alertRarities: [],
}));
vi.mock('../src/social/AlertPreferences', () => ({ AlertPreferences: () => null }));
vi.mock('../src/theme', () => ({ colors: { deep: '#121B1F', gold: '#ECD6A9' }, space: { sm: 8, md: 16 }, fonts: {} }));
vi.mock('../src/platform/native-storage', async () => ({ storage: (await import('../src/platform/storage')).memoryStorage() }));
vi.mock('../src/platform/art', () => ({ artModule: 1, loadArtPaths: vi.fn(), cachedArtPaths: vi.fn() }));
vi.mock('../src/platform/first-frame', () => ({ startupCheckpoint: vi.fn() }));
vi.mock('../src/audio/manager', () => ({ playCue: vi.fn() }));
vi.mock('../src/platform/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../src/ui', () => ({
  Body: ({ children }: { children?: ReactNode }) => children,
  Label: ({ children }: { children?: ReactNode }) => children,
  Title: ({ children }: { children?: ReactNode }) => children,
  Button: (props: { label: string; onPress: () => void }) => { native.button(props); return props.label; },
  Notice: ({ children }: { children?: ReactNode }) => children,
  Screen: ({ children }: { children?: ReactNode }) => children,
  Panel: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock('../src/ui/icons', () => ({ Icon: () => null }));
vi.mock('../src/renderer/board-image', async importOriginal => ({
  ...await importOriginal<typeof import('../src/renderer/board-image')>(),
  useArchitectureImage: () => ({}),
  useSkiaArchitecture: () => undefined,
  useStageArchitecture: () => ({ current: false, failed: native.artFailed }),
}));
vi.mock('../src/renderer/bake-native', () => ({ bakeComposite: vi.fn(), copyAtlas: vi.fn() }));
vi.mock('../src/renderer/gpu', () => ({ useBenchmarkCanvas: () => undefined, gpuTarget: () => 30,
  useGpuBenchmark: (select?: (value: { tier: number }) => unknown) => select ? select({ tier: 3 })
    : { tier: 3, ramGb: null, p95FrameMs: null },
}));
vi.mock('../src/renderer/useCanvasActive', () => ({ useAppForeground: () => true, useCanvasFocused: () => true }));
vi.mock('../src/renderer/TrophyCloche', () => ({}));
vi.mock('../src/renderer/storm', () => ({
  AtmosphereBoundary: ({ children }: { children?: ReactNode }) => children,
  FrostRime: (props: object) => { native.frost(props); return null; },
}));
vi.mock('../src/renderer/daily-art', () => ({
  conservatoryFallback: 10, dailyBedImage: 11, dailySpecimenImages: { brinewick: 12, starfruit_titan: 13 },
}));
vi.mock('../src/share/peak-image', () => ({ peakImage: () => ({ uri: 'file:///card.png' }) }));

beforeEach(() => {
  vi.clearAllMocks();
  native.surface.mockReset();
  native.artFailed = false;
});

it('renders the Bed 4 Brinewick portrait with the full bundled sprite fitted to its frame', () => {
  const artId = speciesArtId('sp_common_01', 'common');
  expect(artId).toBe('brinewick');
  renderToStaticMarkup(createElement(SpecimenImage, { artId, size: 140, placeholder: true }));
  expect(native.images).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    source: 12, resizeMode: 'contain', style: expect.arrayContaining([{ width: 140, height: 140 }]),
  }));
});

it('retries thrown and null surface allocations at smaller sizes', () => {
  const canvas = { clear: vi.fn(), scale: vi.fn() };
  const image = { id: 'raster' };
  const dispose = vi.fn();
  native.surface.mockImplementationOnce(() => { throw new Error('allocation failed'); }).mockReturnValueOnce(null)
    .mockReturnValueOnce({ getCanvas: () => canvas, makeImageSnapshot: () => image, dispose });
  const draw = vi.fn();
  expect(rasterBoard(300, 500, draw)).toBe(image);
  expect(native.surface.mock.calls).toEqual([[600, 1000], [390, 650], [240, 400]]);
  expect(canvas.scale).toHaveBeenCalledExactlyOnceWith(0.8, 0.8);
  expect(draw).toHaveBeenCalledExactlyOnceWith(canvas);
  expect(dispose).toHaveBeenCalledOnce();
});

it('keeps the fallback board, beds, sprites and planting hit targets after allocation recovery fails', () => {
  native.surface.mockImplementation(() => { throw new Error('out of memory'); });
  expect(() => rasterBoard(320, 460, vi.fn())).toThrow('Could not allocate the board image');
  expect(native.surface).toHaveBeenCalledTimes(3);
  native.artFailed = true;
  const plant = vi.fn();
  renderToStaticMarkup(createElement(ConservatoryCanvas, {
    boardSize: '2x2', width: 320, height: 460, memoryArchitecture: true, foregroundFrost: true, unlockedCells: [0, 1],
    occupants: [{ id: 'plant', speciesId: 'ftue_starfruit', rarity: 'mythic', cellId: 0 }], onCellPress: plant,
  }));
  expect(native.images.mock.calls.map(([props]) => props.source)).toEqual([10, 11, 11, 13]);
  const emptyBed = native.cell.mock.calls.find(([props]) => props.accessibilityLabel === 'Empty bed 2')?.[0];
  emptyBed.onPress();
  expect(plant).toHaveBeenCalledExactlyOnceWith(1);
  expect(native.frost).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ width: 320, height: 460 }));
});

it.each([['pending', 'Shop'], ['pending:1', 'Play'], ['pending:2', 'Hatchery']])(
  'dims the garden above the tab bar during tour state %s', (state, title) => {
    storage.set('onboarding.garden-tour.v1', state);
    const tour = renderToStaticMarkup(createElement(GardenTour, {
      tabNames: ['index', 'shop', 'daily-storm', 'hatchery', 'social'], barHeight: 82, bottomInset: 24,
    }));
    expect(tour).toContain(title);
    expect(native.views).toHaveBeenCalledWith(expect.objectContaining({ style: expect.arrayContaining([
      expect.objectContaining({ backgroundColor: '#05080BBA' }), { bottom: 82 },
    ]) }));
  });

it('covers the status bar when content scrolls under the top edge', () => {
  renderToStaticMarkup(createElement(ScrollFade, { top: false, statusBarInset: 26 }));
  expect(native.views).not.toHaveBeenCalled();
  renderToStaticMarkup(createElement(ScrollFade, { top: true, statusBarInset: 26 }));
  expect(native.views).toHaveBeenCalledWith(expect.objectContaining({ pointerEvents: 'none', style: expect.arrayContaining([
    { top: -26, height: 26, backgroundColor: '#121B1F' },
  ]) }));
});

it('offers the canonical legal links and only deletes the account after destructive confirmation', async () => {
  native.openURL.mockResolvedValue(undefined);
  native.deleteAccount.mockResolvedValue(undefined);
  renderToStaticMarkup(createElement(SettingsScreen));
  const press = (label: string) => native.button.mock.calls.find(([button]) => button.label === label)![0].onPress();
  press('Privacy Policy');
  press('Terms of Service');
  press('support@the9grounds.com');
  expect(native.openURL.mock.calls.flat()).toEqual([
    'https://bloomshock.app/privacy', 'https://bloomshock.app/terms', 'mailto:support@the9grounds.com',
  ]);
  press('Delete account');
  expect(native.deleteAccount).not.toHaveBeenCalled();
  const [title, , actions] = native.alert.mock.lastCall!;
  expect(title).toBe('Delete your account?');
  expect(actions).toEqual(expect.arrayContaining([{ text: 'Cancel', style: 'cancel' }]));
  actions!.find(action => action.text === 'Delete account')!.onPress!();
  expect(native.deleteAccount).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(native.alert).toHaveBeenLastCalledWith(
    'Account deleted',
    'Your Bloomshock account has been deleted.',
    expect.arrayContaining([expect.objectContaining({ text: 'OK' })]),
  ));
  const [, , doneActions] = native.alert.mock.lastCall!;
  doneActions!.find(action => action.text === 'OK')!.onPress!();
  expect(native.replace).toHaveBeenCalledExactlyOnceWith('/ftue');
});

const peakShares: readonly [string, Peak, string][] = [
  ['Share replay card', { kind: 'replay', weather: 'Lightning', strikes: 3 }, 'Strike replay'],
  ['Share trophy', { kind: 'trophy', name: 'Starfruit Heirloom', appraisal: 1_627_972, glassBreaker: true }, 'Glass-Breaker Harvest'],
  ['Share #0001', { kind: 'discovery', name: 'Stormvein Orchid' }, '#0001 World Discovery'],
  ['Share Gauntlet clear', { kind: 'gauntlet', score: 8_001, instruments: ['Echo Coil'] }, 'Gauntlet cleared'],
  ['Share Mythic hatch', { kind: 'hatch', name: 'Luna Moth', artId: 'luna_moth', stars: 1 }, 'Mythic hatch'],
  ['Share raid victory', { kind: 'raid', suncoins: 600, cleanCuts: 3 }, 'Raid victory'],
];
it.each(peakShares)('opens native sharing in one tap on %s', async (label, peak, headline) => {
  const html = renderToStaticMarkup(createElement(PeakShareButton, { label, peak }));
  expect(html).toContain(label);
  native.button.mock.lastCall![0].onPress();
  await vi.waitFor(() => expect(native.share).toHaveBeenCalledExactlyOnceWith({
    message: expect.stringMatching(new RegExp(`Bloomshock · ${headline}[^]*https://bloomshock.app/get$`)),
    url: 'file:///card.png',
  }));
});

it('keeps profiler stats hidden when settings first opens', () => {
  const markup = renderToStaticMarkup(createElement(SettingsScreen));
  expect(markup).not.toMatch(/Graphics level|GB RAM|ms per frame/);
});
