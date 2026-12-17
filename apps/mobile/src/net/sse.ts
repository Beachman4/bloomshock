import { ApiClient, ApiError, ApiProtocolError, type ApiPath } from './api';

export interface ServerEvent {
  readonly id: string;
  readonly event: string;
  readonly data: string;
}

export function sseParser(initialId: string, onEvent: (event: ServerEvent) => void, onId: (id: string) => void) {
  let pending = '';
  let id = initialId;
  let event = 'message';
  let data: string[] = [];
  return (chunk: string) => {
    pending += chunk;
    const lines = pending.split(/\r\n|\n|\r(?!$)/);
    pending = lines.pop() ?? '';
    for (const line of lines) {
      if (!line) {
        if (data.length) onEvent({ id, event, data: data.join('\n') });
        onId(id);
        event = 'message';
        data = [];
        continue;
      }
      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '');
      if (field === 'data') data.push(value);
      if (field === 'event') event = value || 'message';
      if (field === 'id' && !value.includes('\0')) id = value;
    }
  };
}

export function reconnectDelay(attempt: number, random: () => number): number {
  return Math.floor(random() * Math.min(15_000, 200 * 2 ** Math.min(attempt, 7)));
}

interface StreamResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly headers: Pick<Headers, 'get'>;
  readonly body: ReadableStream<Uint8Array> | null;
}

interface EventStreamOptions {
  readonly api: ApiClient;
  readonly path?: ApiPath;
  readonly fetchStream: (url: string, init: { headers: Headers; signal: AbortSignal }) => Promise<StreamResponse>;
  readonly random: () => number;
  readonly onEvent: (event: ServerEvent) => void;
  readonly onError?: (error: unknown) => void;
  readonly lastEventId?: string;
}

export function connectEvents(options: EventStreamOptions): () => void {
  const { api } = options;
  const abort = new AbortController();
  let lastId = options.lastEventId ?? '';
  let attempt = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;

  async function connect() {
    try {
      const { url, headers } = api.prepare(options.path ?? '/v1/events/stream', {}, 'text/event-stream');
      if (lastId) headers.set('Last-Event-ID', lastId);
      const sentAt = api.clock.wallTime();
      const response = await options.fetchStream(url, { headers, signal: abort.signal });
      api.clock.observe(response.headers.get('X-Server-Time-Ms'), sentAt, api.clock.wallTime());
      if (!response.ok) throw new ApiError(response.status, 'EVENT_STREAM_HTTP', `Event stream returned HTTP ${response.status}.`);
      if (!response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream') || !response.body) {
        throw new ApiProtocolError('Expected a streamed event response.');
      }
      const read = response.body.getReader();
      const decode = new TextDecoder();
      const parse = sseParser(lastId, event => {
        attempt = 0;
        options.onEvent(event);
      }, id => { lastId = id; });
      try {
        while (!abort.signal.aborted) {
          const chunk = await read.read();
          if (chunk.done) break;
          parse(decode.decode(chunk.value, { stream: true }));
        }
      } finally {
        await read.cancel().catch(() => undefined);
        read.releaseLock();
      }
    } catch (error) {
      if (abort.signal.aborted) return;
      options.onError?.(error);
      if (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 429) return;
    }
    if (!abort.signal.aborted) retry = setTimeout(() => void connect(), reconnectDelay(attempt++, options.random));
  }

  void connect();
  return () => {
    abort.abort();
    clearTimeout(retry);
  };
}
