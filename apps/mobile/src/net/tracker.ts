import { validateInAppEvent, type InAppEnvelope, type InAppEvent } from '@bloomshock/telemetry';

export type TrackOptions = { once?: string; txId?: string };
type Properties<Name extends InAppEvent['event']> = Extract<InAppEvent, { event: Name }>['properties'];
export type TelemetryAccount = Pick<InAppEnvelope, 'account_id' | 'cohort_id' | 'config_version'>;

export function createTracker(deps: {
  account: () => TelemetryAccount | undefined;
  now: () => number;
  nextId: () => string;
  enqueue: (event: InAppEvent, once?: string) => boolean;
}) {
  return function record<Name extends InAppEvent['event']>(event: Name, properties: Properties<NoInfer<Name>>,
    options?: TrackOptions, timestamp?: number): boolean {
    try {
      const account = deps.account();
      if (!account) return false;
      const result = validateInAppEvent({
        ...account, event, ...(properties === undefined ? {} : { properties }),
        ts_ms: timestamp ?? deps.now(), tx_id: options?.txId ?? deps.nextId(), balance_delta: [],
      });
      return result.ok && deps.enqueue(result.value, options?.once);
    } catch {
      // Telemetry must never interrupt gameplay.
      return false;
    }
  };
}
