type Category = 'ui' | 'gameplay' | 'fanfare' | 'ambience';

interface Cue {
  readonly file: string;
  readonly asset: () => number;
  readonly category: Category;
  readonly gain: number;
  readonly interval: number;
  readonly voices: number;
  readonly priority: number;
  readonly fallbackDuration: number;
  readonly maxDuration?: number;
  readonly freshPolicy?: boolean;
}

function cue(file: string, asset: () => number, category: Category, gain: number, interval: number,
  voices: number, priority: number, fallbackDuration: number, limit?: { maxDuration?: number; freshPolicy: boolean }): Cue {
  return { file: file + '.wav', asset, category, gain, interval, voices, priority, fallbackDuration, ...limit };
}

const shatter = () => require('../../assets/audio/plant_shatter.wav');

export const cues = {
  ambience_rain_glass: cue('ambience_rain_glass', () => require('../../assets/audio/ambience_rain_glass.wav'), 'ambience', .21, 0, 1, 0, 7846),
  weather_thunder: cue('weather_thunder', () => require('../../assets/audio/weather_thunder.wav'), 'gameplay', .79, 900, 1, 3, 4900, { freshPolicy: true }),
  weather_wet: cue('weather_wet', () => require('../../assets/audio/weather_wet.wav'), 'gameplay', .55, 900, 1, 3, 1200),
  weather_frost: cue('weather_frost', () => require('../../assets/audio/weather_frost.wav'), 'gameplay', .56, 900, 1, 3, 1300),
  weather_blood_moon: cue('weather_blood_moon', () => require('../../assets/audio/weather_blood_moon.wav'), 'gameplay', .55, 900, 1, 4, 4400,
    { freshPolicy: true }),
  weather_aurora: cue('weather_aurora', () => require('../../assets/audio/weather_aurora.wav'), 'gameplay', .55, 900, 1, 4, 2300),
  storm_lightning: cue('storm_lightning', () => require('../../assets/audio/storm_lightning.wav'), 'gameplay', .75, 95, 2, 5, 1600),
  reaction_conducted: cue('reaction_conducted', () => require('../../assets/audio/reaction_conducted.wav'), 'gameplay', .55, 130, 1, 5, 1500),
  reaction_generic: cue('reaction_generic', () => require('../../assets/audio/reaction_generic.wav'), 'gameplay', .56, 130, 1, 4, 1320),
  reaction_eclipse: cue('reaction_eclipse', () => require('../../assets/audio/reaction_eclipse.wav'), 'gameplay', .57, 180, 1, 6, 1850),
  jar_uncork: cue('jar_uncork', () => require('../../assets/audio/jar_uncork.wav'), 'gameplay', .56, 160, 1, 4, 1300),
  multiplier_pop: cue('multiplier_pop', () => require('../../assets/audio/multiplier_pop.wav'), 'gameplay', .55, 150, 1, 5, 1120),
  garden_plant: cue('garden_plant', () => require('../../assets/audio/garden_plant.wav'), 'gameplay', .55, 80, 1, 3, 960),
  garden_move: cue('garden_move', () => require('../../assets/audio/garden_move.wav'), 'gameplay', .55, 80, 1, 3, 900),
  cloche_place: cue('cloche_place', () => require('../../assets/audio/cloche_place.wav'), 'gameplay', .55, 100, 1, 4, 1000),
  raid_vine_snip: cue('raid_vine_snip', () => require('../../assets/audio/raid_vine_snip.wav'), 'gameplay', .55, 55, 3, 3, 980),
  raid_siren: cue('raid_siren', () => require('../../assets/audio/raid_siren.wav'), 'fanfare', .79, 1500, 1, 10, 3100,
    { maxDuration: 3000, freshPolicy: true }),
  plant_shatter: cue('plant_shatter', shatter, 'gameplay', .79, 95, 2, 8, 1845),
  raid_shatter: cue('plant_shatter', shatter, 'gameplay', .79, 110, 1, 8, 1845),
  raid_trap_alarm: cue('raid_trap_alarm', () => require('../../assets/audio/raid_trap_alarm.wav'), 'fanfare', .75, 200, 1, 8, 1250),
  raid_flee: cue('raid_flee', () => require('../../assets/audio/raid_flee.wav'), 'gameplay', .55, 250, 1, 6, 1350),
  shield_up: cue('shield_up', () => require('../../assets/audio/shield_up.wav'), 'gameplay', .55, 200, 1, 5, 1841),
  ui_tap: cue('ui_tap', () => require('../../assets/audio/ui_tap.wav'), 'ui', .30, 60, 3, 1, 625),
  ui_tab: cue('ui_tab', () => require('../../assets/audio/ui_tab.wav'), 'ui', .30, 80, 2, 2, 630),
  ui_open: cue('ui_open', () => require('../../assets/audio/ui_open.wav'), 'ui', .30, 120, 1, 2, 637),
  ui_close: cue('ui_close', () => require('../../assets/audio/ui_close.wav'), 'ui', .30, 120, 1, 2, 680),
  shop_buy: cue('shop_buy', () => require('../../assets/audio/shop_buy.wav'), 'gameplay', .56, 180, 1, 5, 977),
  harvest_coins: cue('harvest_coins', () => require('../../assets/audio/harvest_coins.wav'), 'gameplay', .56, 90, 2, 5, 1210),
  harvest_mythic: cue('harvest_mythic', () => require('../../assets/audio/harvest_mythic.wav'), 'fanfare', .77, 350, 1, 7, 2240),
  harvest_prismatic: cue('harvest_prismatic', () => require('../../assets/audio/harvest_prismatic.wav'), 'fanfare', .87, 450, 1, 9, 2860, { freshPolicy: true }),
  hatch_crack: cue('hatch_crack', () => require('../../assets/audio/hatch_crack.wav'), 'gameplay', .55, 180, 1, 5, 1050),
  hatch_fanfare: cue('hatch_fanfare', () => require('../../assets/audio/hatch_fanfare.wav'), 'fanfare', .75, 400, 1, 8, 2200),
  hatch_mythic: cue('hatch_mythic', () => require('../../assets/audio/hatch_mythic.wav'), 'fanfare', .79, 500, 1, 9, 3500, { freshPolicy: true }),
  hatch_prismatic: cue('hatch_prismatic', () => require('../../assets/audio/hatch_prismatic.wav'), 'fanfare', .89, 550, 1, 10, 3650, { freshPolicy: true }),
  ftue_reveal: cue('ftue_reveal', () => require('../../assets/audio/ftue_reveal.wav'), 'gameplay', .55, 160, 1, 4, 1700),
  reward_comp: cue('reward_comp', () => require('../../assets/audio/reward_comp.wav'), 'fanfare', .75, 350, 1, 7, 1500, { freshPolicy: true }),
  cascade_01: cue('cascade_01', () => require('../../assets/audio/cascade_01.wav'), 'gameplay', .56, 60, 2, 6, 1103),
  cascade_02: cue('cascade_02', () => require('../../assets/audio/cascade_02.wav'), 'gameplay', .59, 60, 2, 6, 1007),
  cascade_03: cue('cascade_03', () => require('../../assets/audio/cascade_03.wav'), 'gameplay', .62, 60, 2, 6, 952),
  cascade_04: cue('cascade_04', () => require('../../assets/audio/cascade_04.wav'), 'gameplay', .65, 60, 2, 6, 903),
  cascade_05: cue('cascade_05', () => require('../../assets/audio/cascade_05.wav'), 'gameplay', .68, 60, 2, 6, 839),
  cascade_06: cue('cascade_06', () => require('../../assets/audio/cascade_06.wav'), 'gameplay', .71, 60, 2, 6, 802),
  cascade_07: cue('cascade_07', () => require('../../assets/audio/cascade_07.wav'), 'gameplay', .74, 60, 2, 6, 754),
  cascade_08: cue('cascade_08', () => require('../../assets/audio/cascade_08.wav'), 'gameplay', .78, 60, 2, 6, 726),
} as const satisfies Record<string, Cue>;

export type CueId = keyof typeof cues;
