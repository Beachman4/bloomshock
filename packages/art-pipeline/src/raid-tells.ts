export const RAID_DURATION_MS = 20_000;
export const STANDARD_RAID_COUNTS = { real: 4, decoy: 1, trap: 1 } as const;
export const AUTO_TRAP_RAID_COUNTS = { real: 3, decoy: 1, trap: 2 } as const;

export type RaidTellKind = 'trap' | 'real' | 'decoy';

export interface RaidTellSample {
  /** Translation in pixels and rotation in radians. Apply around the sprite's anchor. */
  readonly translateX: number;
  readonly translateY: number;
  readonly rotation: number;
  readonly scale: number;
  readonly opacity: number;
}

function unitHash(seed: number): number {
  'worklet';
  let bits = Math.imul(seed ^ (seed >>> 16), 0x7feb352d);
  bits = Math.imul(bits ^ (bits >>> 15), 0x846ca68b);
  return ((bits ^ (bits >>> 16)) >>> 0) / 4294967296;
}

function glint(beat: number, center: number, halfWidth: number): number {
  'worklet';
  const distance = Math.min(1, Math.abs(beat - center) / halfWidth);
  return 0.5 + 0.5 * Math.cos(Math.PI * distance);
}

/** The server chooses which tell plays and applies the 70% reliability rule. */
export function sampleRaidTell(kind: RaidTellKind, tMs: number, seed: number): RaidTellSample {
  'worklet';
  const time = Number.isFinite(tMs) ? Math.min(RAID_DURATION_MS, Math.max(0, tMs)) : 0;
  const phase = unitHash(seed | 0);
  if (kind === 'trap') {
    const beat = (time % 400) / 400;
    const envelope = 0.3 + 0.7 * Math.sin(Math.PI * beat) ** 2;
    // The 2.5 Hz envelope puts the highest sideband at 9.8 Hz.
    const shake = Math.sin((time * 0.0059 + phase) * 2 * Math.PI);
    const cross = Math.sin((time * 0.0073 + phase * 1.7) * 2 * Math.PI);
    return { translateX: shake * 1.8 * envelope, translateY: cross * 0.8 * envelope, rotation: shake * 0.055 * envelope, scale: 1, opacity: 1 };
  }
  if (kind === 'real') {
    const sparkle = 0.5 + 0.5 * Math.sin((time / 760 + phase) * 2 * Math.PI);
    return { translateX: 0, translateY: 0, rotation: 0, scale: 0.91 + 0.15 * sparkle, opacity: 0.58 + 0.4 * sparkle };
  }

  const beatIndex = Math.floor((time + phase * 400) / 420);
  const beat = ((time + phase * 400) % 420) / 420;
  const variation = unitHash((seed | 0) ^ Math.imul(beatIndex + 1, 0x9e3779b1));
  const onset = 0.19 + 0.16 * variation;
  // Both glints stay visibly above their idle opacity for more than a 30 fps frame.
  const flicker = glint(beat, onset, 0.17 + 0.035 * variation);
  const afterglint = glint(beat, onset + 0.46, 0.17) * (0.34 + 0.20 * variation);
  const sparkle = Math.max(flicker, afterglint);
  return { translateX: 0, translateY: 0, rotation: 0, scale: 0.82 + 0.32 * sparkle, opacity: 0.04 + 0.92 * sparkle };
}
