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
    canvas.save();
    canvas.translate(290, 175);
    canvas.scale(500, 500);
    drawSpecimen(canvas, { artId: card.artId, reactions: [] }, descriptors);
    canvas.restore();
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
