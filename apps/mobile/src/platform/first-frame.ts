import * as SplashScreen from 'expo-splash-screen';

const runtime = globalThis as typeof globalThis & { __bloomshockStartupAt?: number };
export const startupAt = runtime.__bloomshockStartupAt ?? performance.now();
const reported = new Set<string>();
export function startupCheckpoint(label: string) {
  if (reported.has(label)) return;
  reported.add(label);
  console.info(`Bloomshock ${label} at ${Math.round(performance.now() - startupAt)} ms after JS entry`);
}
let firstFrameScheduled = false;

export function showFirstFrame() {
  if (firstFrameScheduled) return;
  firstFrameScheduled = true;
  requestAnimationFrame(() => {
    console.info('Bloomshock first screen laid out in ' + Math.round(performance.now() - startupAt) + ' ms');
    void SplashScreen.hideAsync().catch(() => undefined);
  });
}
