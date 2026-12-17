import { replayStrikeLog, type StrikeEventLog } from './log';

export const REPLAY_FPS = 30 as const;
export const REPLAY_WIDTH = 720 as const;
export const REPLAY_HEIGHT = 1280 as const;
export const REPLAY_PEAK_BYTES = 16 * 1024 ** 2;

export function replayTimeline(log: StrikeEventLog) {
  const { initial, steps } = log;
  const results = replayStrikeLog(log);
  const durationMs = steps.length > 3 ? 8000 : 6000;
  const frames = durationMs * REPLAY_FPS / 1000;
  const firstStrikeMs = 720;
  const stepInterval = Math.min(1200, (durationMs - firstStrikeMs - 1400) / Math.max(1, steps.length - 1));
  const cues = steps.map((step, index) => ({
    ...step,
    frame: Math.round((firstStrikeMs + index * stepInterval) * REPLAY_FPS / 1000),
    result: results[index]!,
  }));
  let cueIndex = -1;
  return {
    width: REPLAY_WIDTH, height: REPLAY_HEIGHT, fps: REPLAY_FPS, durationMs, frames, initial, cues,
    plan: Array.from({ length: frames }, (_, index) => {
      if (cues[cueIndex + 1]?.frame === index) cueIndex++;
      return { index, atMs: index * 1000 / REPLAY_FPS, cueIndex };
    }),
  };
}
