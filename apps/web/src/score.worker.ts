import { completeDailyStorm, type DailyStormAttempt } from '@bloomshock/engine';

const worker = self as unknown as {
  onmessage: (event: MessageEvent<DailyStormAttempt>) => void;
  postMessage: (score: ReturnType<typeof completeDailyStorm>) => void;
};
worker.onmessage = event => worker.postMessage(completeDailyStorm(event.data));
