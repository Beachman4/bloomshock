import type { ServerResponse } from 'node:http';
import { requireAuth } from '../auth.js';
import { HttpError } from '../errors.js';
import { createEventFeed, eventCursor } from '../services/events.js';
import type { RoutePlugin } from './types.js';

const maxSocketBuffer = 256 * 1024;
const drainTimeoutMs = 8_000;

function writeEvent(response: ServerResponse, frame: string): boolean | Promise<boolean> {
  if (response.destroyed) return false;
  if (response.write(frame)) return true;
  return new Promise(resolve => {
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      response.off('drain', drained);
      response.off('close', disconnected);
      resolve(ok);
    };
    const drained = () => finish(true);
    const disconnected = () => finish(false);
    const timer = setTimeout(disconnected, drainTimeoutMs);
    timer.unref();
    response.once('drain', drained);
    response.once('close', disconnected);
  });
}

export const eventsRoutes: RoutePlugin = async (app, { deps }) => {
  const feed = createEventFeed(deps);
  app.addHook('preClose', async () => feed.close());

  app.get('/v1/events/stream', async (request, reply) => {
    const { id } = requireAuth(request);
    const suppliedCursor = request.headers['last-event-id'];
    const cursor = suppliedCursor === undefined ? undefined : eventCursor(suppliedCursor);
    if (!feed.hasCapacity(id)) throw new HttpError(429, 'EVENT_CONNECTION_LIMIT', 'Too many event connections.');
    reply.header('Content-Type', 'text/event-stream; charset=utf-8');
    reply.header('Cache-Control', 'no-cache, no-transform');
    reply.header('X-Accel-Buffering', 'no');
    const response = reply.raw;
    for (const [name, value] of Object.entries(reply.getHeaders())) {
      if (value !== undefined) response.setHeader(name, value);
    }
    reply.hijack();
    response.writeHead(200);
    response.flushHeaders();
    const close = feed.add(id, cursor, {
      send(event) {
        return writeEvent(response, `id: ${event.id}\nevent: ${event.topic}\ndata: ${JSON.stringify(event.payload)}\n\n`);
      },
      heartbeat(now) {
        if (response.destroyed) return false;
        if (!response.writableNeedDrain) response.write(`: heartbeat ${now}\n\n`);
        return true;
      },
      close: () => response.destroy(),
    });
    response.once('close', close);
    response.once('error', close);
  });

  app.get<{ Querystring: { cursor?: string } }>('/ws', {
    websocket: true,
    async preHandler(request) {
      const { id } = requireAuth(request);
      eventCursor(request.headers['last-event-id'] ?? request.query.cursor);
      if (!feed.hasCapacity(id)) throw new HttpError(429, 'EVENT_CONNECTION_LIMIT', 'Too many event connections.');
    },
  }, (socket, request) => {
    const { id } = requireAuth(request);
    if (!feed.hasCapacity(id)) {
      socket.close(1013, 'Too many event connections');
      return;
    }
    const suppliedCursor = request.headers['last-event-id'] ?? request.query.cursor;
    const cursor = suppliedCursor === undefined ? undefined : eventCursor(suppliedCursor);
    const send = (message: object) => {
      if (socket.readyState !== socket.OPEN || socket.bufferedAmount >= maxSocketBuffer) return false;
      socket.send(JSON.stringify(message));
      return true;
    };
    let pong = true;
    const close = feed.add(id, cursor, {
      send,
      heartbeat(now) {
        if (!pong || !send({ topic: 'heartbeat', serverTimeMs: now })) return false;
        pong = false;
        socket.ping();
        return true;
      },
      close: () => socket.terminate(),
    });
    socket.on('pong', () => { pong = true; });
    socket.once('close', close);
    socket.once('error', close);
  });
};
