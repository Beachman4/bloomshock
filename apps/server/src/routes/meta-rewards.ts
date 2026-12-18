import { requireAuth } from '../auth.js';
import {
  claimAlmanacMilestone, claimDailyGift, claimGauntletDaily, claimSeasonPassTier, claimWelcomeDay, getMetaRewardsStatus,
} from '../services/meta-rewards.js';
import type { RoutePlugin } from './types.js';

export const metaRewardsRoutes: RoutePlugin = async (app, { deps }) => {
  app.get('/v1/rewards/status', async request => getMetaRewardsStatus(deps, requireAuth(request).id));

  app.post<{ Body: { day: number } }>('/v1/rewards/welcome/claim', {
    schema: { body: { type: 'object', additionalProperties: false, properties: { day: { type: 'integer', minimum: 1, maximum: 7 } }, required: ['day'] } },
  }, async request => claimWelcomeDay(deps, requireAuth(request).id, request.body.day));

  app.post('/v1/rewards/daily-gift/claim', async request => claimDailyGift(deps, requireAuth(request).id));

  app.post<{ Body: { seed: string; score: number } }>('/v1/rewards/gauntlet-daily/claim', {
    schema: {
      body: {
        type: 'object', additionalProperties: false,
        properties: {
          seed: { type: 'string', minLength: 1, maxLength: 128 },
          score: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
        },
        required: ['seed', 'score'],
      },
    },
  }, async request => claimGauntletDaily(deps, requireAuth(request).id, request.body.score));

  app.post<{ Body: { milestone: number } }>('/v1/rewards/almanac-milestone/claim', {
    schema: { body: { type: 'object', additionalProperties: false, properties: { milestone: { type: 'integer', enum: [5, 15, 25, 40] } }, required: ['milestone'] } },
  }, async request => claimAlmanacMilestone(deps, requireAuth(request).id, request.body.milestone));

  app.post<{ Body: { track: 'free' | 'premium'; tier: number } }>('/v1/rewards/season-pass/claim', {
    schema: {
      body: {
        type: 'object', additionalProperties: false,
        properties: {
          track: { type: 'string', enum: ['free', 'premium'] },
          tier: { type: 'integer', minimum: 1, maximum: 30 },
        },
        required: ['track', 'tier'],
      },
    },
  }, async request => claimSeasonPassTier(deps, requireAuth(request).id, request.body.track, request.body.tier));
};
