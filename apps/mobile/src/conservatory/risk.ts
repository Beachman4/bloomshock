export const heartbeatMs = 800;
const heartbeatPercent = 45;

/** A Glass Shell absorbs the failed roll, so a shelled plant cannot shatter. */
export function actualShatterPercent(rollPercent: number, glassShell: boolean): number {
  return glassShell ? 0 : rollPercent;
}

export function needsHeartbeat(actualPercent: number): boolean {
  return actualPercent >= heartbeatPercent;
}
