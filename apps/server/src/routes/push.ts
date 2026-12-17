import { requireAuth } from '../auth.js';
import { pushChannels } from '../push.js';
import { editAccountQuietHours, editPushPreferences, getPushPreferences, recordPushOpen, registerPushDevice, revokeDevice } from '../services/push.js';
import type { DeviceInput, PushFilters } from '../services/push.js';
import { enumValues } from '../store/tables/definition.js';
import type { PushChannel } from '../store/tables/definition.js';
import type { RoutePlugin } from './types.js';

const id = { type: 'string', minLength: 1, maxLength: 128 };
const boolean = { type: 'boolean' };
const channels = Object.fromEntries(pushChannels.map(channel => [channel, boolean]));

export const pushRoutes: RoutePlugin = async (app, { deps }) => {
  app.post<{ Body: DeviceInput }>('/v1/push/devices', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['token', 'platform'], properties: {
      token: { type: 'string', minLength: 1, maxLength: 4_096, pattern: '^\\S+$' }, platform: { enum: ['ios', 'android'] },
      osMuted: boolean, mutedChannels: { type: 'array', maxItems: pushChannels.length, uniqueItems: true, items: { enum: pushChannels } },
      utcOffsetMinutes: { type: 'integer', minimum: -840, maximum: 840 },
    } } },
  }, async request => registerPushDevice(deps, requireAuth(request).id, request.body));
  app.delete<{ Params: { deviceId: string } }>('/v1/push/devices/:deviceId', {
    schema: { params: { type: 'object', required: ['deviceId'], properties: { deviceId: id } } },
  }, async request => revokeDevice(deps, requireAuth(request).id, request.params.deviceId));
  app.get('/v1/push/preferences', async request => getPushPreferences(deps, requireAuth(request).id));
  app.post<{ Body: { channels?: Partial<Record<PushChannel, boolean>>; hardcore?: boolean; filters?: PushFilters } }>('/v1/push/preferences', {
    schema: { body: { type: 'object', additionalProperties: false, properties: {
      channels: { type: 'object', additionalProperties: false, properties: channels }, hardcore: boolean,
      filters: { type: 'object', additionalProperties: false, properties: {
        weather: { type: 'array', uniqueItems: true, items: { enum: enumValues.weather } },
        bellJarRarities: { type: 'array', uniqueItems: true, items: { enum: ['mythic', 'prismatic'] } },
      } },
    } } },
  }, async request => editPushPreferences(deps, requireAuth(request).id, request.body.channels ?? {}, request.body.hardcore, request.body.filters));
  app.post<{ Body: { startMinute: number; durationMinutes: number } }>('/v1/push/quiet-hours', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['startMinute', 'durationMinutes'], properties: {
      startMinute: { type: 'integer', minimum: 0 }, durationMinutes: { type: 'integer', minimum: 0 },
    } } },
  }, async request => editAccountQuietHours(deps, requireAuth(request).id, request.body.startMinute, request.body.durationMinutes));
  app.post<{ Body: { deviceId: string; notificationId: string } }>('/v1/push/opened', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['deviceId', 'notificationId'],
      properties: { deviceId: id, notificationId: id } } },
  }, async request => recordPushOpen(deps, requireAuth(request).id, request.body.deviceId, request.body.notificationId));
};
