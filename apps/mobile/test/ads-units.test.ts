import { expect, it, vi } from 'vitest';
import { resolveRewardedUnits } from '../src/ads/units';
import { createRewardedAds } from '../src/ads/rewarded';
import { ApiClient } from '../src/net/api';
import { ServerClock } from '../src/net/clock';
import { memoryStorage } from '../src/platform/storage';

const harvest = 'ca-app-pub-1234567890123456/0123456789';
const shield = 'ca-app-pub-1234567890123456/0123456790';

it('keeps valid placements available when other production units are missing, malformed or sample IDs', () => {
  const units = resolveRewardedUnits('android', {
    harvest_bonus: harvest,
    incubator_boost: 'invalid',
    contract_fragment: 'ca-app-pub-3940256099942544/5224354917',
  });
  expect(units.harvest_bonus).toEqual({ unitId: harvest, testUnit: false });
  for (const unit of [units.incubator_boost, units.contract_fragment, units.post_raid_shield]) {
    expect(unit).toMatchObject({ testUnit: false, reason: 'Rewarded ads are unavailable for this reward.' });
  }
});

it('rejects both placements sharing a production unit and falls back only when test units are allowed', () => {
  const configured = { harvest_bonus: harvest, incubator_boost: ' ' + harvest, post_raid_shield: shield };
  const prod = resolveRewardedUnits('android', configured);
  expect(prod.harvest_bonus).not.toHaveProperty('unitId');
  expect(prod.incubator_boost).not.toHaveProperty('unitId');
  expect(prod.post_raid_shield).toEqual({ unitId: shield, testUnit: false });
  for (const [platform, id] of [['android', '5224354917'], ['ios', '1712485313']] as const) {
    const test = resolveRewardedUnits(platform, configured, true);
    expect(test.harvest_bonus).toEqual({ unitId: 'ca-app-pub-3940256099942544/' + id, testUnit: true });
    expect(test.contract_fragment).toEqual(test.harvest_bonus);
    expect(test.post_raid_shield).toEqual({ unitId: shield, testUnit: false });
  }
});

it('checks placement availability before starting a server reward attempt', async () => {
  const fetcher = vi.fn();
  const present = vi.fn();
  const api = new ApiClient(new ServerClock(() => 42), 'https://example.test', fetcher);
  const units = resolveRewardedUnits('ios', { harvest_bonus: harvest });
  const ads = createRewardedAds(api, memoryStorage(), () => 'tx', {
    testUnits: placement => units[placement].testUnit,
    unavailableReason: placement => units[placement].reason,
    present,
  }, () => 'account', vi.fn());

  await ads.show('contract_fragment');
  expect(ads.snapshot()).toMatchObject({ status: 'error', error: units.contract_fragment.reason });
  expect(fetcher).not.toHaveBeenCalled();
  expect(present).not.toHaveBeenCalled();
});
