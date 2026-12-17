import type { Point } from './storm-geometry';

export function appraisalPopLayout(text: string, anchor: Point, width: number, height: number,
  column?: { x: number; width: number }) {
  if (!column) {
    const span = Math.min(width - 16, 154);
    return { text, width: span, left: Math.max(8, Math.min(width - span - 8, anchor.x - span / 2)),
      top: Math.max(5, Math.min(height - 54, anchor.y - 48)), height: 49, fontSize: 28, paddingHorizontal: 0 };
  }

  const span = column.width * 0.88;
  const paddingHorizontal = Math.min(3, span * 0.05);
  const available = Math.max(1, span - 2 * paddingHorizontal - 2);
  // Budget for the compact pill's maximum supported font scaling.
  const estimate = (label: string) => Array.from(label).length * 0.7 * 1.3;
  const amount = /^✦\s*(\+?)([\d,.\s\u202f]+)$/.exec(text);
  const value = amount ? Number(amount[2]!.replace(/[^\d]/g, '')) : 0;
  const label = value >= 10_000 && estimate(text) * 16 > available
    ? '✦ ' + amount![1] + Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(value)
    : text;
  const fontSize = Math.min(17, available / Math.max(1, estimate(label)));
  const pillHeight = Math.ceil(fontSize * 1.3 * 1.2) + 6;
  return { text: label, width: span, height: pillHeight, fontSize, paddingHorizontal,
    left: Math.max(0, column.x, Math.min(width - span, column.x + column.width - span, anchor.x - span / 2)),
    top: Math.max(0, Math.min(height - pillHeight - 5, anchor.y - pillHeight - 4)) };
}
