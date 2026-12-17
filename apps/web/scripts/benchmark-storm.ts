import {
  advanceDailyStorm, completeDailyStorm, DAILY_STORM, dailyStormReferenceBoard, revealDailyStorm,
  submitDailyStormPlacement, updateDailyStormPlacement, utcDay,
} from '@bloomshock/engine';
import type { TrayPlacement } from '@bloomshock/engine';

const now = Date.now();
const reference: TrayPlacement[] = dailyStormReferenceBoard().pieces.map(piece => {
  if ('plant' in piece) return { pieceId: piece.plant.id, cell: Math.min(...piece.cells) };
  if (piece.kind === 'copper_reed') return { pieceId: 'copper_reed-1', cell: piece.cell, redirect: piece.redirect };
  return { pieceId: piece.kind + '-1', cell: piece.cell };
});
const floral: TrayPlacement[] = [
  ...[0, 1, 2, 3, 4, 7, 8, 11].map((cell, index) => ({ pieceId: 'flora-' + (index + 1), cell })),
  { pieceId: 'titan-1', cell: 5 },
];
for (const [name, placements] of [['reference', reference], ['all flora', floral]] as const) {
  const samples = [1, 2, 3, 41, 52, 105, 422, 1_019, utcDay(now) - 1].map(seed => {
    const { attempt } = revealDailyStorm('practice', seed, seed, now);
    const placed = updateDailyStormPlacement(attempt, placements, now);
    const end = advanceDailyStorm(submitDailyStormPlacement(placed, now), now + DAILY_STORM.totalSeconds * 1_000);
    const start = performance.now();
    completeDailyStorm(end);
    return performance.now() - start;
  });
  console.log(name + ' · 12 occupied cells · ms: ' + samples.map(time => time.toFixed(1)).join(', ') +
    ' · max ' + Math.max(...samples).toFixed(1));
}
