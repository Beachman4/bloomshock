import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderShaderSources } from '../src/shaders/embed.js';
import {
  BIOLUM_PULSE_SKSL, LIGHTNING_ARC_SKSL, WEATHER_COMPOSITE_SKSL,
  BIOLUM_PULSE_UNIFORMS, LIGHTNING_ARC_UNIFORMS, WEATHER_COMPOSITE_UNIFORMS,
  packUniforms, WeatherType,
} from '../src/shaders/index.js';

const read = (name: string) => readFileSync(new URL(`../src/shaders/${name}`, import.meta.url), 'utf8');

describe('shader bindings', () => {
  it('embeds the three source files deterministically', () => {
    const files = {
      'lightning_arc.sksl': read('lightning_arc.sksl'),
      'weather_composite.sksl': read('weather_composite.sksl'),
      'biolum_pulse.sksl': read('biolum_pulse.sksl'),
    };
    expect(renderShaderSources(files)).toBe(read('sources.generated.ts').replace(/\r\n/g, '\n'));
    expect(WEATHER_COMPOSITE_SKSL).toBe(files['weather_composite.sksl'].replace(/\r\n/g, '\n'));
    expect(BIOLUM_PULSE_SKSL).toBe(files['biolum_pulse.sksl'].replace(/\r\n/g, '\n'));
    expect(LIGHTNING_ARC_SKSL).toBe(files['lightning_arc.sksl'].replace(/\r\n/g, '\n'));
  });

  it('uses the declared order and float counts, with exactly the expected image children', () => {
    const shaders = [
      [WEATHER_COMPOSITE_SKSL, WEATHER_COMPOSITE_UNIFORMS, 1],
      [BIOLUM_PULSE_SKSL, BIOLUM_PULSE_UNIFORMS, 1],
      [LIGHTNING_ARC_SKSL, LIGHTNING_ARC_UNIFORMS, 0],
    ] as const;
    for (const [source, descriptors, childCount] of shaders) {
      const uniforms = [...source.matchAll(/^uniform (float2|float) (\w+);/gm)].map(([, type, name]) => ({ name, type, floatCount: type === 'float2' ? 2 : 1 }));
      expect(descriptors).toEqual(uniforms);
      expect([...source.matchAll(/^uniform shader image;/gm)]).toHaveLength(childCount);
    }
    expect(Object.values(WeatherType)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('packs numeric uniforms by declaration order and rejects invalid inputs', () => {
    const values = { u_tier: 2, u_intensity: 0.5, u_time: 42, u_weather_type: WeatherType.Frost, u_resolution: [640, 480] as const };
    expect(packUniforms(WEATHER_COMPOSITE_UNIFORMS, values)).toEqual(new Float32Array([640, 480, 42, 2, 0.5, 2]));
    const extra = { ...values, extra: 10 };
    expect(() => packUniforms(WEATHER_COMPOSITE_UNIFORMS, extra)).toThrow(/unknown/i);
    expect(() => packUniforms(WEATHER_COMPOSITE_UNIFORMS, { ...values, u_time: Infinity })).toThrow(/finite/i);
    expect(() => packUniforms(WEATHER_COMPOSITE_UNIFORMS, { ...values, u_time: 1e100 })).toThrow(/finite/i);
    expect(() => packUniforms(WEATHER_COMPOSITE_UNIFORMS, { ...values, u_resolution: [0, Number.NaN] })).toThrow(/finite/i);
    // @ts-expect-error Exercise validation of untyped callers.
    expect(() => packUniforms(WEATHER_COMPOSITE_UNIFORMS, { ...values, u_resolution: [640] })).toThrow();
    // @ts-expect-error Exercise validation of untyped callers.
    expect(() => packUniforms(WEATHER_COMPOSITE_UNIFORMS, { u_time: 42 })).toThrow(/missing/i);
  });
});
