import { BELL_JAR, DAILY_STORM, RAID, REACTION_CLASSES, STRIKE_MATH, WEATHER } from '@bloomshock/engine';

export type GuideTab = 'basics' | 'storms' | 'raids' | 'tools';

export interface GuideItem {
  readonly heading: string;
  readonly body: string;
}

export interface GuideSection {
  readonly key: GuideTab;
  readonly label: string;
  readonly items: readonly GuideItem[];
}

export const guideSections: readonly GuideSection[] = [
  {
    key: 'basics',
    label: 'Basics',
    items: [
      {
        heading: 'The core loop',
        body: 'Plant seeds in empty beds, wait for them to finish growing, then let storms strike them to multiply their value. Tap any plant on the board to check its shatter risk and decide whether to Harvest or Hold.',
      },
      {
        heading: '✦ Trophy Value vs ☀ Suncoins',
        body: 'Harvesting a plant pays ☀ Suncoins (to buy new seeds in the Seed Shop) and records its ✦ Trophy Value. Preserve a plant to display it forever in your Trophy Dome instead of cashing out ☀.',
      },
      {
        heading: 'When to Harvest vs Hold',
        body: `Your first two storm strikes are safe (0% base shatter). Starting at strike 3, base shatter risk climbs (${STRIKE_MATH.baseShatterPoints[3]}% → ${STRIKE_MATH.baseShatterPoints[4]}% → ${STRIKE_MATH.baseShatterPoints[5]}%), while good reactions lower risk by ${Math.abs(REACTION_CLASSES.good.shatterDeltaPoints)} points and multiply value by ×${REACTION_CLASSES.good.appraisalMultiplier}.`,
      },
    ],
  },
  {
    key: 'storms',
    label: 'Storms',
    items: [
      {
        heading: 'Real-time weather & wind',
        body: `Natural weather rolls every ${WEATHER.epochMinutes} minutes from one compass direction (N, S, E, W). Wind controls which edge gets hit first and which way effects sweep across beds. Tap the weather bar to see the forecast.`,
      },
      {
        heading: 'First Front & Storm Jars',
        body: 'Jars let you fire storms on demand without waiting. Press and hold a jar to preview exact strike and shatter odds on your board — release early to keep the jar, or hold until the ring fills to fire. Tap the wind button (from N/E/S/W) to aim.',
      },
      {
        heading: 'Good reactions (×1.5 value, −15% shatter)',
        body: 'Rain + Lightning = Conducted (arcs to a neighbor). Rain + Frost = Glasswort (adds a protective Glass Shell). Lightning + Blood Moon = Overload (rolls weight twice, keeps heavier). Blood Moon + Aurora = Eclipse. Frost + Blood Moon = Black Ice (cloaks from raids).',
      },
      {
        heading: 'Bad reactions (+15% shatter)',
        body: 'Frost + Lightning = Fracture (higher shatter risk, but drops 2 bound Rare seeds if it survives and you harvest it). Lightning + Rain = Short Circuit.',
      },
    ],
  },
  {
    key: 'raids',
    label: 'Raids',
    items: [
      {
        heading: 'What is a Raid?',
        body: `When a gardener leaves a plant unharvested past ${RAID.beaconStacks} storm strikes, it becomes a Raid target. Rivals can raid that glasshouse to steal up to ${RAID.reservePercent}% of its ☀ Suncoin payout.`,
      },
      {
        heading: 'How to Raid a rival',
        body: `You get ${RAID.miniGameSeconds} seconds and up to ${RAID.maxCuts} cuts across 6 vines. Each real vine grows your share (${RAID.cutPercents.join('% → ')}%). Hit a trap and you lose your whole haul — tap Run now anytime to escape with what you’ve stolen.`,
      },
      {
        heading: 'Reading the vine tells',
        body: `Steady glow = likely Real vine. Flicker = likely Decoy (wastes a cut). Tremor = likely Trap (ends raid with 0). Tells are honest ${Math.round(RAID.vines.tellProbability * 10)} out of 10 times — vines can bluff.`,
      },
      {
        heading: 'Defending your glasshouse',
        body: `When a rival locks onto your plant, you get a ${RAID.lockedMinutes}-minute warning to Harvest it, pop a Shield, or send an SOS link to a friend for +${RAID.sos.minutes} minutes. You can also hide a free trap on any bed in Raids, and set Quiet Hours in Settings so you aren’t raided while asleep.`,
      },
    ],
  },
  {
    key: 'tools',
    label: 'Modes & Tools',
    items: [
      {
        heading: 'Daily Storm & Gauntlet',
        body: `Daily Storm is a ${DAILY_STORM.totalSeconds}-second skill puzzle where everyone gets the same 5 storms and tray of plants. The Gauntlet is a quick 3-Ante roguelike run with rule-bending Brass Instruments (no ☀ earned).`,
      },
      {
        heading: 'Storm Bottling & Bell Jar',
        body: `Storm Bottling saves ${WEATHER.bottle.dailyLimit} live storm per day for ${WEATHER.bottle.expiryHours} hours so you can unleash it from any wind direction. Bell Jar catches missed Mythic or Prismatic Seed Shop drops for ${BELL_JAR.free.expiryHours} hours.`,
      },
      {
        heading: 'Almanac, Wings & Hatchery',
        body: 'The Almanac tracks unique storm-strike recipes — the first gardener worldwide to finish one claims #0001 forever. Wings and Hatchery companions are purely cosmetic decorations for your glasshouse arch.',
      },
    ],
  },
] as const;

export interface ConservatoryHintInput {
  readonly hasPrompt: boolean;
  readonly hasInboundRaid: boolean;
  readonly hasSelectedSeed: boolean;
  readonly hasJars: boolean;
  readonly hasJarTargets: boolean;
  readonly grownCount: number;
  readonly growingCount: number;
  readonly exposedCount: number;
  readonly openBeds: number;
  readonly seedCount: number;
}

export function conservatoryHint(input: ConservatoryHintInput): string {
  if (input.hasPrompt) return 'A storm strike is waiting — tap the button below to Harvest or Hold.';
  if (input.hasInboundRaid) return 'A rival is raiding your glasshouse — tap Raid inbound below to Harvest or Shield.';
  if (input.hasSelectedSeed) return 'Seed selected — tap an empty bed on the board to plant it.';
  if (input.hasJars && input.hasJarTargets) {
    return 'Press & hold a storm jar below to preview odds and strike, or tap any plant to inspect or Harvest.';
  }
  if (input.exposedCount > 0) {
    return `Tap a plant to inspect or Harvest — ${input.exposedCount === 1 ? '1 plant has' : `${input.exposedCount} plants have`} ${RAID.beaconStacks}+ storms and can be raided.`;
  }
  if (input.grownCount > 0) {
    return 'Tap any grown plant on the board to check its value, shatter risk, or Harvest.';
  }
  if (input.openBeds > 0 && input.seedCount > 0) {
    return 'Tap a seed in your tray, then tap an empty bed on the board to plant it.';
  }
  if (input.growingCount > 0) {
    return 'Your plants are growing — tap one to check its timer. Once grown, storms can strike it.';
  }
  return 'Visit the Seed Shop to buy seeds, or try Daily Storm, Raids, or the Gauntlet.';
}
