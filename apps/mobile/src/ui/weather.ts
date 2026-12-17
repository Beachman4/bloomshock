import type { Weather, Wind } from '@bloomshock/engine';

export const weatherNames: Record<Weather, string> = {
  clear: 'Clear', rain: 'Rain', frost: 'Frost', lightning: 'Lightning', blood_moon: 'Blood Moon', aurora: 'Aurora',
};
export const windNames: Record<Wind, string> = { N: 'North', E: 'East', S: 'South', W: 'West' };
