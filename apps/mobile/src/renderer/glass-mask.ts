import { FillType, PathOp, Skia, StrokeCap, StrokeJoin, type SkPath } from '@shopify/react-native-skia';
import type { PathDescriptor } from '@bloomshock/art-pipeline';
import { pathCommands } from './artwork';
import { benchApron, tierMounts, type BoardScene } from './scene';
import { artRecipe } from './species';
import { wingIronwork } from './wing-ironwork';

export const archViewBox = { width: 1080, height: 1920 };
// Inner contour of the first conservatory_arch path, traversed in reverse.
const opening = 'M52 1920V610C52 359 241 211 540 54C838 211 1028 359 1028 610V1920Z';

export function archTransform(width: number, height: number, archScale: number) {
  return { left: width * (1 - archScale) / 2, sx: width * archScale / archViewBox.width, sy: height / archViewBox.height };
}

export function glassWeatherMask(layout: BoardScene, width: number, height: number, paths: readonly PathDescriptor[]): SkPath {
  const mask = Skia.Path.MakeFromSVGString(opening)!;
  const { left, sx, sy } = archTransform(width, height, layout.archScale);
  const trim = 0.65 / Math.min(sx, sy);
  const subtract = (shape: SkPath) => {
    if (!mask.op(shape, PathOp.Difference)) mask.reset();
  };
  // Subtract the same painted ironwork the board draws, including the keystone and pillar collars.
  for (const { ops } of artRecipe('conservatory_arch')!.layers) {
    for (const op of ops) {
      const shape = Skia.Path.MakeFromCmds(pathCommands(paths[op.path]!));
      if (!shape) continue;
      try {
        shape.setFillType(op.fillRule === 'evenodd' ? FillType.EvenOdd : FillType.Winding);
        shape.transform([archViewBox.height, 0, 0, 0, archViewBox.height, 0, 0, 0, 1]);
        if (!op.stroke) subtract(shape);
        const stroked = shape.stroke({ width: (op.stroke?.width ?? 0) * archViewBox.height + trim * 2,
          cap: StrokeCap.Round, join: StrokeJoin.Round });
        if (stroked) subtract(stroked);
      } finally { shape.dispose(); }
    }
  }
  for (const [data, weight] of layout.wing ? wingIronwork[layout.wing] : []) {
    const iron = Skia.Path.MakeFromSVGString(data);
    if (!iron) continue;
    if (iron.stroke({ width: weight, cap: StrokeCap.Butt, join: StrokeJoin.Round })) subtract(iron);
    iron.dispose();
  }
  mask.transform([sx, 0, left, 0, sy, 0, 0, 0, 1]);
  const sill = layout.benches.at(-1)?.lip ?? height * 0.86;
  const stage = Skia.Path.Make();
  stage.addRect(Skia.XYWHRect(0, 0, width, sill));
  if (!mask.op(stage, PathOp.Intersect)) mask.reset();
  stage.dispose();
  for (const bench of layout.benches) {
    const apron = Skia.Path.Make();
    apron.addRect(Skia.XYWHRect(bench.x - 0.6, bench.lip - 0.9, bench.right - bench.x + 1.2,
      benchApron(bench, layout.columns) + 1.5));
    subtract(apron);
    apron.dispose();
  }
  for (const { rail, bracket, shoe } of layout.columns === 4 ? tierMounts(layout.benches) : []) {
    for (const data of [rail, bracket, shoe]) {
      const mount = Skia.Path.MakeFromSVGString(data)!;
      subtract(mount);
      if (mount.stroke({ width: 1.2, join: StrokeJoin.Round })) subtract(mount);
      mount.dispose();
    }
  }
  return mask;
}
