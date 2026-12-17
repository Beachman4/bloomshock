const SHADERS = {
  'weather_composite.sksl': 'WEATHER_COMPOSITE_SKSL',
  'biolum_pulse.sksl': 'BIOLUM_PULSE_SKSL',
  'lightning_arc.sksl': 'LIGHTNING_ARC_SKSL',
} as const;

export function renderShaderSources(files: Readonly<Record<string, string>>): string {
  const declarations = Object.entries(SHADERS).map(([file, constant]) => {
    const source = files[file];
    if (source === undefined) throw new Error(`Missing SkSL source ${file}`);
    const normalized = source.replace(/\r\n?/g, '\n');
    return `export const ${constant} = ${JSON.stringify(normalized)};`;
  });
  return ['// Generated from src/shaders/*.sksl. Do not edit.', '', ...declarations, ''].join('\n');
}
