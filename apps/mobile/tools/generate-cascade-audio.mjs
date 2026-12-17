// Bakes the cascade pitch ladder. Run from anywhere: node apps/mobile/tools/generate-cascade-audio.mjs
import { writeFileSync } from 'node:fs';

const rate = 22_050;
const seconds = 0.36;
const semitones = [0, 2, 4, 7, 9, 12, 14, 16];
// Frequency ratio, level and decay per second. The upper partials die first, like a struck glass.
const partials = [[1, 1, 9], [2, 0.34, 14], [3.01, 0.16, 22], [5.4, 0.07, 40]];
const samples = Math.round(rate * seconds);

semitones.forEach((semitone, index) => {
  const pitch = 523.25 * 2 ** (semitone / 12);
  const tone = Float64Array.from({ length: samples }, (_, i) => {
    const t = i / rate;
    const attack = Math.min(1, t / 0.003);
    const release = 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, (samples - 1 - i) / (rate * 0.06)));
    return attack * release * partials.reduce((sum, [ratio, level, decay]) =>
      sum + level * Math.exp(-decay * t) * Math.sin(2 * Math.PI * pitch * ratio * t), 0);
  });
  const peak = tone.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8, 'ascii');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(samples * 2, 40);
  tone.forEach((value, i) => wav.writeInt16LE(Math.round(value / peak * 0.7 * 32_767), 44 + i * 2));
  const name = `cascade_${String(index + 1).padStart(2, '0')}.wav`;
  writeFileSync(new URL(`../assets/audio/${name}`, import.meta.url), wav);
  console.log(name, pitch.toFixed(2), 'Hz', wav.length, 'bytes');
});
