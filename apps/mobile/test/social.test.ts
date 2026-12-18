import { AUCTION, RAID, defaultQuietHours } from '@bloomshock/engine';
import { describe, expect, it } from 'vitest';
import { ApiProtocolError } from '../src/net/api';
import { alertChannels, decodeAlertPreferences, quietHoursEdit, timeLabel } from '../src/social/preferences';
import { decodeAuctionBrowse, decodeReferral, listingFee, parseSuncoins } from '../src/social/social';
import { decodeDomeCache, mergeTrophyEvents } from '../src/social/trophies';

describe('Quiet Hours and alerts', () => {
  it('handles overnight hours, cooldown and the rolling cap', () => {
    const now = Date.UTC(2026, 11, 16, 12);
    expect(timeLabel(defaultQuietHours.startMinute)).toBe(RAID.quietHours.start);
    expect(timeLabel(defaultQuietHours.startMinute + defaultQuietHours.durationMinutes)).toBe(RAID.quietHours.end);
    const saved = quietHoursEdit(defaultQuietHours, '23:00', '07:30', now, 0);
    expect(saved.durationMinutes).toBe(RAID.quietHours.maxHours * 60);
    expect(() => quietHoursEdit(saved, '23:00', '07:30', now + 6 * 86_400_000, 0)).toThrow();
    expect(() => quietHoursEdit(saved, '23:00', '07:31', now + 7 * 86_400_000, 0)).toThrow();
    expect(() => quietHoursEdit(defaultQuietHours, '12:00', '20:30', now, 0)).toThrow(/8\.5 quiet hours in one day/);
    expect(() => quietHoursEdit(defaultQuietHours, '24:00', '07:30', now, 0)).toThrow(/23:00/);
  });

  it('distinguishes disabled filters from the server default', () => {
    const channels = Object.fromEntries(alertChannels.map(channel => [channel, true]));
    const prefs = { channels, hardcore: false, filters: { weather: null, bellJarRarities: [] } };
    expect(decodeAlertPreferences(prefs).filters.weather).toContain('lightning');
    expect(decodeAlertPreferences(prefs).filters.bellJarRarities).toEqual([]);
    expect(() => decodeAlertPreferences({ ...prefs, filters: { weather: ['imaginary'], bellJarRarities: [] } })).toThrow(ApiProtocolError);
  });
});

describe('Auctions and referrals', () => {
  it('shows the engine listing fee including the minimum and rounding', () => {
    expect(listingFee(0)).toBe(AUCTION.minListingFee);
    expect(listingFee(50)).toBe(1);
    expect(listingFee(51)).toBe(2);
    expect(listingFee(Number.MAX_SAFE_INTEGER)).toBe(Math.ceil(Number.MAX_SAFE_INTEGER / 50));
    expect(parseSuncoins('3.5')).toBeUndefined();
    expect(parseSuncoins('9007199254740992')).toBeUndefined();
  });

  it('decodes anonymous auction listings and referral milestones', () => {
    const entry = { id: 'auction', trophyId: 'trophy', reserve: 100, price: 100, endAt: 5_000,
      status: 'open', sellerHandle: null, trophy: { speciesId: 'sp_common_01', appraisal: 500, frame: null } };
    // Listings from before the Genetics wave carry no gene or provenance; they decode to explicit nulls.
    expect(decodeAuctionBrowse({ listings: [entry] })).toEqual([{ ...entry, trophy: { ...entry.trophy, gene: null, genePattern: null },
      provenance: null }]);
    expect(() => decodeAuctionBrowse({ listings: [{ ...entry, price: -1 }] })).toThrow(ApiProtocolError);
    const progress = { seasonId: 'season', qualified: 1, day0Earned: false, day3Qualified: false,
      milestones: [{ count: 1, earned: true }, { count: 3, earned: false }, { count: 5, earned: false }] };
    expect(decodeReferral(progress)).toEqual(progress);
    expect(() => decodeReferral({ ...progress, qualified: '1' })).toThrow(ApiProtocolError);
  });

  it('deduplicates persisted trophy receipts and attaches disclosed species', () => {
    const events = [
      { topic: 'garden.planted', payload: { plantId: 'plant', speciesId: 'sp_rare_03', rarity: 'rare' } },
      { topic: 'garden.terminal', payload: { plantId: 'plant', terminal: 'harvest',
        trophy: { trophyId: 'trophy', provenance: 'earned', appraisal: 210 } } },
    ];
    const receipts = mergeTrophyEvents([], events, []);
    expect(receipts).toEqual([{ id: 'trophy', speciesId: 'sp_rare_03', rarity: 'rare',
      appraisal: 210, mark: 'earned', harvestReceipt: true }]);
    expect(mergeTrophyEvents(decodeDomeCache(JSON.parse(JSON.stringify(receipts))), events, [])).toEqual(receipts);
  });
});
