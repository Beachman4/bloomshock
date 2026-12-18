export type CompanionMood = 'idle' | 'alert' | 'startled' | 'delighted';

export const companionIdleLift = 0.03;

/** Only what the board already shows everyone. A companion must never hint at a roll before it lands. */
export function companionMood(frame: {
  readonly heartbeat: readonly number[]; readonly frozen: readonly number[]; readonly shattered: number; readonly jackpot: boolean;
} | undefined): CompanionMood {
  if (!frame) return 'idle';
  if (frame.heartbeat.length || frame.frozen.length) return 'alert';
  if (frame.shattered) return 'startled';
  return frame.jackpot ? 'delighted' : 'idle';
}

/** Halfway down the right side of the conservatory arch, on top of the ironwork. */
const perch = { x: 895.8 / 1080, y: 270 / 1920 };

export function perchFrame(width: number, height: number, archScale: number) {
  const y = height * perch.y;
  const size = Math.max(26, Math.min(58, y * 0.98));
  return { size, left: width * ((1 - archScale) / 2 + perch.x * archScale) - size / 2, top: Math.max(0, y - size) };
}
