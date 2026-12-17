import type { AppDeps } from './runtime.js';

export interface PeriodicJob {
  readonly name: string;
  readonly intervalMs: number;
  run(deps: AppDeps): Promise<void>;
}
