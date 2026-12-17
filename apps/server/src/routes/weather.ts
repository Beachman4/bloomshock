import { requireAuth } from '../auth.js';
import { forecastWeather } from '../services/weather.js';
import type { RoutePlugin } from './types.js';

export const weatherRoutes: RoutePlugin = async (app, { deps }) => {
  app.get('/v1/weather/forecast', async request => forecastWeather(deps, requireAuth(request)));
};
