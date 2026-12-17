import type { SkCanvas } from '@shopify/react-native-skia';
import { describe, expect, it, vi } from 'vitest';
import { drawFrostRime } from '../src/renderer/frost-rime';
import { boardScene } from '../src/renderer/scene';

const { filter, setMaskFilter } = vi.hoisted(() => ({
  filter: Object.freeze({ __typename__: 'MaskFilter' }),
  setMaskFilter: vi.fn(),
}));

vi.mock('../src/platform/art', () => ({ loadArtPaths: vi.fn() }));
vi.mock('@shopify/react-native-skia', () => ({
  BlendMode: {},
  BlurStyle: { Normal: 0 },
  FillType: {},
  PaintStyle: {},
  PathOp: {},
  PathVerb: {},
  StrokeCap: {},
  StrokeJoin: {},
  TileMode: { Clamp: 0 },
  Skia: {
    Color: (color: string) => color,
    Point: vi.fn(),
    XYWHRect: vi.fn(),
    Paint: () => ({
      reset: vi.fn(), setAntiAlias: vi.fn(), setColor: vi.fn(), setShader: vi.fn(), setMaskFilter, dispose: vi.fn(),
    }),
    Path: { MakeFromSVGString: () => ({ dispose: vi.fn() }) },
    Shader: {
      MakeLinearGradient: () => ({ dispose: vi.fn() }),
      MakeRadialGradient: () => ({ dispose: vi.fn() }),
    },
    MaskFilter: { MakeBlur: () => filter },
  },
}));

describe('frost picture recording', () => {
  it('draws blurred rime with the native mask filter host object', () => {
    const canvas = {
      save: vi.fn(), restore: vi.fn(), translate: vi.fn(), rotate: vi.fn(), scale: vi.fn(),
      drawRect: vi.fn(), drawPath: vi.fn(),
    } satisfies Pick<SkCanvas, 'save' | 'restore' | 'translate' | 'rotate' | 'scale' | 'drawRect' | 'drawPath'>;
    const layout = boardScene('2x2', 340, 510, []);
    drawFrostRime(canvas as unknown as SkCanvas, layout, 340, 510);
    expect(setMaskFilter).toHaveBeenCalledWith(filter);
    expect(canvas.drawPath).toHaveBeenCalled();
    expect(canvas.restore).toHaveBeenCalledTimes(canvas.save.mock.calls.length);
  });
});
