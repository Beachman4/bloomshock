import { RAID } from '@bloomshock/engine';
import { describe, expect, it } from 'vitest';
import { conservatoryHint, guideSections } from '../src/conservatory/guide';
import { FTUE_RAID_SUNCOINS, ftueAction, tutorialRaidOutcome } from '../src/game/ftue';
import { createLocalGarden } from '../src/game/local-garden';

const baseHint = {
  hasPrompt: false,
  hasInboundRaid: false,
  hasSelectedSeed: false,
  hasJars: false,
  hasJarTargets: false,
  grownCount: 0,
  growingCount: 0,
  exposedCount: 0,
  openBeds: 0,
  seedCount: 0,
};

describe('Field Guide and Conservatory hints', () => {
  it('covers basics, storms, raids, and tools using live engine constants', () => {
    expect(guideSections.map(section => section.key)).toEqual(['basics', 'storms', 'raids', 'tools']);
    const raidSection = guideSections.find(section => section.key === 'raids')!;
    const combined = raidSection.items.map(item => item.body).join(' ');
    expect(combined).toContain(`${RAID.beaconStacks} storm strikes`);
    expect(combined).toContain(`${RAID.reservePercent}%`);
    expect(combined).toContain(`${RAID.maxCuts} cuts`);
    expect(combined).toContain('Steady glow');
    expect(combined).toContain('Flicker');
    expect(combined).toContain('Tremor');
  });

  it('prioritizes actionable conservatory hints for each garden state', () => {
    expect(conservatoryHint({ ...baseHint, hasPrompt: true, hasInboundRaid: true })).toContain('storm strike is waiting');
    expect(conservatoryHint({ ...baseHint, hasInboundRaid: true })).toContain('Raid inbound');
    expect(conservatoryHint({ ...baseHint, hasSelectedSeed: true })).toContain('empty bed');
    expect(conservatoryHint({ ...baseHint, hasJars: true, hasJarTargets: true })).toContain('Press & hold a storm jar');
    expect(conservatoryHint({ ...baseHint, grownCount: 1, exposedCount: 1 })).toContain(`${RAID.beaconStacks}+ storms`);
    expect(conservatoryHint({ ...baseHint, grownCount: 2 })).toContain('Tap any grown plant');
    expect(conservatoryHint({ ...baseHint, openBeds: 1, seedCount: 1 })).toContain('Tap a seed');
    expect(conservatoryHint({ ...baseHint, growingCount: 1 })).toContain('growing');
    expect(conservatoryHint(baseHint)).toContain('Seed Shop');
  });

  it('reports the resolved tutorial raid outcome for the consignment summary', () => {
    const now = 1_800_000_000_000;
    const deps = { now: () => now, random: () => 0.25, id: () => 'id' };
    const garden = createLocalGarden(deps);
    expect(tutorialRaidOutcome(garden)).toBeUndefined();
    const ready = { ...garden, ftue: { ...garden.ftue, step: 'raid_ready' as const } };
    const started = ftueAction(ready, { kind: 'start_raid' }, deps);
    expect(tutorialRaidOutcome(started)).toBeUndefined();
    const left = ftueAction(started, { kind: 'leave_raid' }, deps);
    expect(tutorialRaidOutcome(left)).toEqual({ trapped: false, cuts: 0, reward: FTUE_RAID_SUNCOINS });
  });
});
