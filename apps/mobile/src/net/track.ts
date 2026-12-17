import { randomUUID } from 'expo-crypto';
import { api, gardenStore, telemetry } from '../game/native-store';
import { createTracker, type TrackOptions } from './tracker';

const record = createTracker({
  account: () => {
    const { mode, server } = gardenStore.getState();
    if (mode !== 'server' || !server || server.accountId !== api.authenticatedAccountId) return undefined;
    return {
      account_id: server.accountId, cohort_id: server.profile.cohortId, config_version: server.profile.configVersion,
    };
  },
  now: () => api.clock.now(),
  nextId: randomUUID,
  enqueue: (event, once) => telemetry.enqueue(event, 'server', once),
});

export function track<Name extends Parameters<typeof record>[0]>(
  event: Name, properties: Parameters<typeof record<Name>>[1], options?: TrackOptions,
): void {
  record(event, properties, options);
}
