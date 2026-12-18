import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Config } from '../config.js';
import { artHeight, artWidth, replayFrames } from './replay-art.js';
import type { ReplayObjectStore } from './replay-r2.js';
import { appraisalTransitionFrames, exportReplayTimeline, interpolateAppraisal, replayFps, type ReplayTimeline } from './replay-timeline.js';

export const replayFilePattern = /^[A-Za-z0-9_-]{1,64}\.mp4(?![\s\S])/;
export const replayMediaPath = '/v1/replays/media/';
export const replayOgMediaPath = '/media/replays/';
export const replayPeakBytes = 16 * 1024 ** 2;

export async function replayStorageWritable(directory: string) {
  const probe = await mkdtemp(join(resolve(directory), '.write-'));
  await rm(probe, { recursive: true });
  return true;
}

async function videoFilters(directory: string, timeline: ReplayTimeline, watermark: string, font: string) {
  const filters = ['setsar=1'];
  async function text(value: string, size: number, color: string, y: number, enable?: string) {
    const file = 'text-' + filters.length + '.txt';
    await writeFile(join(directory, file), value, 'utf8');
    filters.push('drawtext=' + font + ':textfile=' + file +
      ':expansion=none:fontcolor=' + color + ':fontsize=' + size + ':x=(w-tw)/2:y=' + y +
      (enable ? ":enable='" + enable + "'" : ''));
  }
  const name = timeline.speciesName;
  const titleSize = (part: string) => Math.min(33, Math.floor(615 / part.length));
  if (name.length <= 24) await text(name, titleSize(name), '0xf0e5ce', 122);
  else {
    const midpoint = Math.ceil(name.length / 2);
    const splitAt = name.lastIndexOf(' ', midpoint);
    const split = splitAt >= midpoint - 4 ? splitAt : midpoint;
    const top = name.slice(0, split).trim();
    const bottom = name.slice(split).trim();
    const size = Math.min(titleSize(top), titleSize(bottom));
    await text(top, size, '0xf0e5ce', 90);
    await text(bottom, size, '0xf0e5ce', 131);
  }
  await text(watermark, Math.min(32, Math.floor(1_050 / watermark.length)), '0xf0e5ce', 1188);
  for (const [index, state] of timeline.states.entries()) {
    const start = timeline.cues[index - 1]?.frame ?? 0;
    const end = (timeline.cues[index]?.frame ?? timeline.frames) - 1;
    const visible = 'between(n,' + start + ',' + end + ')';
    const heading = state.shattered ? 'Shattered' : state.latest?.outcome === 'intercepted' ? 'Shell saved it' : '';
    const weight = state.weightGrams === undefined ? '' :
      new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 }).format(state.weightGrams / 1000) + ' kg';
    if (heading || weight) await text([heading, weight].filter(Boolean).join('  /  '), 26, '0xd4b47e', 799, visible);
    if (state.appraisal !== undefined) {
      const previous = timeline.states[index - 1]?.appraisal ?? state.appraisal;
      const transition = previous === state.appraisal ? 0 : appraisalTransitionFrames;
      for (let frame = 0; frame < transition; frame++) {
        const value = interpolateAppraisal(previous, state.appraisal, frame);
        await text(value.toLocaleString('en-US') + ' \u2726', 59, '0xf0e5ce', 839, 'eq(n,' + (start + frame) + ')');
      }
      await text(state.appraisal.toLocaleString('en-US') + ' \u2726', 59, '0xf0e5ce', 839,
        'between(n,' + (start + transition) + ',' + end + ')');
    } else if (state.revealedGain !== undefined) {
      const gain = state.revealedGain.toLocaleString('en-US', { signDisplay: 'always' });
      await text(gain + ' \u2726', 59, '0xf0e5ce', 839, visible);
    }
    for (const [badge, reaction] of state.reactions.slice(-4).entries()) {
      const y = 922 + badge * 52;
      const color = reaction === state.latest?.reaction && state.latest.reactionClass === 'bad' ? '0x542d40' : '0x233e34';
      filters.push('drawbox=x=185:y=' + y + ':w=350:h=42:color=' + color + ':t=fill:enable=' + "'" + visible + "'");
      await text(reaction.replaceAll('_', ' ').toUpperCase(), 21, '0xe1efcb', y + 10, visible);
    }
  }
  await writeFile(join(directory, 'video.filters'), filters.join(','), 'utf8');
}

function audioSource(timeline: ReplayTimeline) {
  const tones = timeline.cues.map((cue, index) => ({ at: cue.frame / replayFps, pitch: 420 + 95 * index, tail: 0.35 }));
  tones.push({ at: timeline.durationMs / 1000 - 0.88, pitch: 860, tail: 0.82 });
  const wave = tones.map(({ at, pitch, tail }) => {
    const dt = '(t-' + at.toFixed(6) + ')';
    return 'if(between(' + dt + ',0,' + tail + '),0.55*exp(-7*' + dt + ')*(1-exp(-130*' + dt +
      '))*(sin(2*PI*(' + pitch + '*' + dt + '+155*' + dt + '^2))+0.24*sin(4*PI*' + pitch + '*' + dt + ')),0)';
  }).join('+');
  return "aevalsrc='" + wave + "':s=44100:d=" + timeline.durationMs / 1000;
}

async function encode(directory: string, output: string, timeline: ReplayTimeline, signal: AbortSignal, maxBytes: number) {
  signal.throwIfAborted();
  const child = spawn('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y', '-filter_threads', '1', '-max_alloc', '33554432',
    '-f', 'rawvideo', '-pixel_format', 'rgb24', '-video_size', artWidth + 'x' + artHeight,
    '-framerate', String(replayFps), '-i', 'pipe:0',
    '-f', 'lavfi', '-i', audioSource(timeline),
    '-/filter:v', 'video.filters', '-c:v', 'libx264', '-threads:v', '1', '-preset', 'veryfast',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', '-fs', String(maxBytes), output,
  ], { cwd: directory, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'], signal, killSignal: 'SIGKILL' });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-3000); });
  const finished = new Promise<void>((done, fail) => {
    let spawnError: Error | undefined;
    child.on('error', error => { spawnError = error; });
    child.once('close', status => {
      if (spawnError) fail(spawnError);
      else if (status !== 0) fail(new Error('FFmpeg exited with ' + status + ': ' + stderr));
      else done();
    });
  });
  const write = pipeline(Readable.from(replayFrames(timeline, signal), { objectMode: false }), child.stdin, { signal });
  const [ffmpeg, input] = await Promise.allSettled([finished, write]);
  if (ffmpeg.status === 'rejected') throw ffmpeg.reason;
  if (input.status === 'rejected') throw input.reason;
}

export function createReplayRenderer(config: Config, objectStore?: ReplayObjectStore) {
  const storage = resolve(config.replayStorageDir);
  return async (strikeLog: string, shareCode: string, signal: AbortSignal) => {
    const filename = shareCode + '.mp4';
    if (!replayFilePattern.test(filename)) throw new Error('Invalid replay share code');
    signal.throwIfAborted();
    const timeline = exportReplayTimeline(strikeLog);
    const directory = await mkdtemp(join(storage, '.render-'));
    const temporary = join(storage, '.' + randomUUID() + '.mp4');
    try {
      const localFont = config.replayFontPath ?? (process.platform === 'win32' ? join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts', 'seguisym.ttf') : undefined);
      if (localFont) await copyFile(localFont, join(directory, 'replay.ttf'));
      const watermark = new URL(config.publicBaseUrl).host + '/r/' + shareCode;
      await videoFilters(directory, timeline, watermark, localFont ? 'fontfile=replay.ttf' : 'font=DejaVu Sans');
      const maxBytes = objectStore ? replayPeakBytes : Math.min(replayPeakBytes, config.replayStorageMaxBytes);
      await encode(directory, temporary, timeline, signal, maxBytes);
      signal.throwIfAborted();
      if ((await stat(temporary)).size >= maxBytes) throw new Error('Replay exceeds the size limit');
      if (objectStore) {
        const bytes = await readFile(temporary);
        return await objectStore.put(filename, bytes, signal);
      }
      await rename(temporary, join(storage, filename));
      return config.publicBaseUrl + replayMediaPath + filename;
    } finally {
      await Promise.all([rm(temporary, { force: true }), rm(directory, { recursive: true, force: true })]);
    }
  };
}
