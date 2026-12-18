import { Raster } from './raster.js';
import type { darePreview } from './challenges.js';

export function darePng({ artId, plantName, appraisal, shatterPercent, gene, genePattern }: ReturnType<typeof darePreview>) {
  const card = new Raster(1200, 630);
  for (let y = 0; y < card.height; y++) for (let x = 0; x < card.width; x++) {
    const light = Math.max(0, 1 - ((x - 925) / 525) ** 2 - ((y - 340) / 475) ** 2);
    card.blend(x, y, 11 + 22 * light, 22 + 47 * light, 25 + 32 * light);
  }
  const rule = [104, 145, 118] as const;
  card.rect(36, 36, 1128, 2, rule);
  card.rect(36, 592, 1128, 2, rule);
  card.rect(36, 36, 2, 558, rule);
  card.rect(1162, 36, 2, 558, rule);
  card.rect(85, 144, 1030, 1, rule);
  card.rect(85, 459, 1030, 1, rule);
  card.sprite(artId, 668, 71, 506, gene ? { gene, ...(genePattern === undefined ? {} : { genePattern }) } : {});
  card.text('brand', 'BLOOMSHOCK', 85, 107, [173, 221, 183], 5);
  card.text('title', plantName, 82, 258, [253, 241, 211]);
  card.text('label', `Value ${Number(appraisal).toLocaleString('en-US')}`, 86, 340, [245, 220, 155]);
  card.text('label', `${shatterPercent}% shatter risk`, 86, 393, [255, 173, 155]);
  card.text('title', 'Survive or shatter', 82, 545, [253, 241, 211]);
  return card.png();
}
