import { Skia, type SkTypeface } from '@shopify/react-native-skia';
import { drawSpecimen } from '../renderer/artwork';
import { scenery } from '../renderer/scenery';
import type { PeakCard } from './peak';
import { shareCardImage } from './shatter-image';

export function peakImage(id: string, card: PeakCard) {
  return shareCardImage('peak-' + id, (canvas, fonts, descriptors) => {
    scenery(canvas, ({ path, oval }) => {
      path('M0 0H1080V1080H0Z', '#ffffff', 0, [0, 1080, ['#263730', '#141e1c', '#0a0d10']]);
      oval(540, 460, 440, 320, ['#e9c57850', '#db9f5720', '#db9f5700']);
      path('M36 36H1044V1044H36Z', '#d4a459', 3);
      path('M48 48H1032V1032H48Z', '#554632', 1.5);
    });
    const lines = card.provenance;
    canvas.save();
    // With a provenance card the specimen steps left so the card can sit beside it.
    const [x, y, side] = lines ? [80, 190, 440] : [290, 175, 500];
    canvas.translate(x, y);
    canvas.scale(side, side);
    drawSpecimen(canvas, { artId: card.artId, reactions: [],
      ...(card.gene ? { gene: card.gene, ...(card.genePattern === undefined ? {} : { genePattern: card.genePattern }) } : {}) }, descriptors);
    canvas.restore();
    function text(value: string, x: number, y: number, typeface: SkTypeface, size: number, color: string, maxWidth: number, align: 'left' | 'right' = 'left') {
      let font = Skia.Font(typeface, size);
      const width = font.getTextWidth(value);
      if (width > maxWidth) font = Skia.Font(typeface, size * maxWidth / width);
      const paint = Skia.Paint();
      paint.setAntiAlias(true);
      paint.setColor(Skia.Color(color));
      canvas.drawText(value, align === 'right' ? x - Math.min(width, maxWidth) : x, y, paint, font);
    }
    if (lines) {
      scenery(canvas, ({ path }) => {
        path('M560 170H1010V690H560Z', '#ffffff', 0, [170, 690, ['#efe5cc', '#e3d5b4']]);
        path('M560 170H1010V690H560Z', '#8c6b3d', 3);
        path('M576 232H994', '#8c6b3d', 1.5);
      });
      text('SPECIMEN PROVENANCE', 580, 216, fonts.label, 26, '#4a3820', 400);
      lines.forEach(([label, value], index) => {
        const y = 290 + index * 58;
        text(label, 580, y, fonts.title, 26, '#5b4a33', 220);
        text(value, 990, y, fonts.label, 26, '#231a10', 200, 'right');
        scenery(canvas, ({ path }) => path(`M580 ${y + 14}H990`, '#a58c6366', 1));
      });
    }
    function line(value: string, y: number, typeface: SkTypeface, size: number, color: string) {
      if (!value) return;
      let font = Skia.Font(typeface, size);
      const width = font.getTextWidth(value);
      if (width > 920) font = Skia.Font(typeface, size * 920 / width);
      const paint = Skia.Paint();
      paint.setAntiAlias(true);
      paint.setColor(Skia.Color(color));
      canvas.drawText(value, (1080 - Math.min(width, 920)) / 2, y, paint, font);
    }
    line('BLOOMSHOCK', 122, fonts.label, 40, '#d4a459');
    line(card.title, 770, fonts.title, 92, '#f6db9e');
    line(card.subject, 846, fonts.label, 62, '#f1eadb');
    line(card.detail, 923, fonts.label, 44, '#d4a459');
    line(card.url.replace(/^https:\/\//, ''), 998, fonts.label, 33, '#bdbfb1');
  });
}
