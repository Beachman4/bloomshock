export { BIOLUM_PULSE_SKSL, LIGHTNING_ARC_SKSL, WEATHER_COMPOSITE_SKSL } from './sources.generated.js';

export const WeatherType = {
  Clear: 0,
  Rain: 1,
  Frost: 2,
  Lightning: 3,
  BloodMoon: 4,
  Aurora: 5,
} as const;

export type WeatherType = (typeof WeatherType)[keyof typeof WeatherType];

export type UniformDescriptor =
  | { readonly name: string; readonly type: 'float'; readonly floatCount: 1 }
  | { readonly name: string; readonly type: 'float2'; readonly floatCount: 2 };

export const WEATHER_COMPOSITE_UNIFORMS = [
  { name: 'u_resolution', type: 'float2', floatCount: 2 },
  { name: 'u_time', type: 'float', floatCount: 1 },
  { name: 'u_weather_type', type: 'float', floatCount: 1 },
  { name: 'u_intensity', type: 'float', floatCount: 1 },
  { name: 'u_tier', type: 'float', floatCount: 1 },
] as const satisfies readonly UniformDescriptor[];

export const BIOLUM_PULSE_UNIFORMS = [
  { name: 'u_resolution', type: 'float2', floatCount: 2 },
  { name: 'u_time', type: 'float', floatCount: 1 },
  { name: 'u_glow_scale', type: 'float', floatCount: 1 },
] as const satisfies readonly UniformDescriptor[];

export const LIGHTNING_ARC_UNIFORMS = [
  { name: 'u_from', type: 'float2', floatCount: 2 },
  { name: 'u_to', type: 'float2', floatCount: 2 },
  { name: 'u_time', type: 'float', floatCount: 1 },
  { name: 'u_seed', type: 'float', floatCount: 1 },
  { name: 'u_intensity', type: 'float', floatCount: 1 },
  { name: 'u_resolution', type: 'float2', floatCount: 2 },
  { name: 'u_glow_scale', type: 'float', floatCount: 1 },
] as const satisfies readonly UniformDescriptor[];

export type UniformValues<D extends readonly UniformDescriptor[]> = {
  readonly [Field in D[number] as Field['name']]: Field['type'] extends 'float2' ? readonly [number, number] : number;
};

function checkedFloat(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(Math.fround(value))) {
    throw new TypeError(`Uniform ${name} requires finite float32 values`);
  }
  return value;
}

/** Packs numeric uniforms in declaration order. Pass shader children to Skia separately. */
export function packUniforms<const D extends readonly UniformDescriptor[]>(
  descriptors: D,
  values: UniformValues<D>,
): Float32Array {
  const packed = new Float32Array(descriptors.reduce((count, uniform) => count + uniform.floatCount, 0));
  const supplied: Readonly<Record<string, unknown>> = values;
  for (const name of Reflect.ownKeys(supplied)) {
    if (!descriptors.some((uniform) => uniform.name === name)) throw new TypeError(`Unknown uniform ${String(name)}`);
  }

  let offset = 0;
  for (const { name, type } of descriptors) {
    if (!Object.hasOwn(supplied, name)) throw new TypeError(`Missing uniform ${name}`);
    const value = supplied[name];
    if (type === 'float2') {
      if (!Array.isArray(value) || value.length !== 2) throw new TypeError(`Uniform ${name} requires two floats`);
      packed[offset++] = checkedFloat(value[0], name);
      packed[offset++] = checkedFloat(value[1], name);
    } else {
      packed[offset++] = checkedFloat(value, name);
    }
  }
  return packed;
}
