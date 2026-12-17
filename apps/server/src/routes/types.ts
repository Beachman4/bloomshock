import type { FastifyPluginAsync } from 'fastify';
import type { AppDeps } from '../runtime.js';

export interface RouteOptions { readonly deps: AppDeps }
export type RoutePlugin = FastifyPluginAsync<RouteOptions>;
