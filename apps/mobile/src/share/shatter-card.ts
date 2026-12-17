import { Skia, type SkCanvas, type SkTypeface } from '@shopify/react-native-skia';
import type { loadArtPaths } from '../platform/art';
import { drawSpecimen } from '../renderer/artwork';
import { scenery } from '../renderer/scenery';

export const shatterCardSize = 1080;

export interface ShatterCardText {
  readonly artId: string;
  readonly name: string;
  readonly shatterPercent: number;
  readonly appraisal?: number | undefined;
  /** A dare hides the outcome. Its page only reveals it after the friend has chosen. */
  readonly dare: boolean;
  readonly link: string;
}

export interface CardFonts { readonly title: SkTypeface; readonly label: SkTypeface }

const cracks = 'M540 470L470 360L500 300L410 190M540 470L640 350L620 270L720 150M540 470L380 520L320 490L170 560M540 470L700 530L760 500L920 590' +
  'M540 470L500 620L530 665M540 470L610 600L590 670M470 360L350 330M640 350L770 320M380 520L330 640M700 530L760 650';

export function drawShatterCard(canvas: SkCanvas, text: ShatterCardText, fonts: CardFonts,
  descriptors: Awaited<ReturnType<typeof loadArtPaths>>) {
  const size = shatterCardSize;
  const write = (value: string, y: number, typeface: SkTypeface, fontSize: number, color: string, width = size - 120) => {
    const paint = Skia.Paint();
    paint.setAntiAlias(true);
    paint.setColor(Skia.Color(color));
    let font = Skia.Font(typeface, fontSize);
    const span = font.getTextWidth(value);
    if (span > width) font = Skia.Font(typeface, fontSize * width / span);
    canvas.drawText(value, (size - Math.min(span, width)) / 2, y, paint, font);
  };
  scenery(canvas, ({ path, oval }) => {
    path(`M0 0H${size}V${size}H0Z`, '#ffffff', 0, [0, size, ['#21332f', '#101a1b', '#0a0d10']]);
    oval(540, 470, 430, 330, text.dare ? ['#e5bc7448', '#e5bc741a', '#e5bc7400'] : ['#f47b8738', '#f47b8714', '#f47b8700']);
    path(`M36 36H${size - 36}V${size - 36}H36Z`, '#d4a459', 3);
    path(`M48 48H${size - 48}V${size - 48}H48Z`, '#554632', 1.5);
  });
  canvas.save();
  canvas.translate(315, 215);
  canvas.scale(450, 450);
  drawSpecimen(canvas, { artId: text.artId, reactions: [] }, descriptors);
  canvas.restore();
  if (!text.dare) scenery(canvas, ({ path }) => {
    path(cracks, '#070908b8', 10);
    path(cracks, '#def3f8', 3.5);
  });
  write('BLOOMSHOCK', 112, fonts.label, 38, '#d4a459');
  write(text.dare ? 'HOLD?' : 'GONE', 800, fonts.title, 150, text.dare ? '#e5bc74' : '#f47b87');
  const value = text.appraisal === undefined ? text.name : `${text.name} · ${text.appraisal.toLocaleString('en-US')} appraisal`;
  write(value, 862, fonts.label, 46, '#f1eadb');
  write(`${text.shatterPercent}% chance to shatter`, 938, fonts.label, 52, '#f0ad79');
  write(text.link, 1002, fonts.label, 34, '#bdbfb1');
}
