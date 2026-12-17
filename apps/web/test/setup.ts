import { createRequire } from 'node:module';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';

vi.mock('react', () => {
  // A hoisted install can put the app and the test renderer on different copies of React.
  const requireFromWeb = createRequire(import.meta.url);
  const requireFromTestingLibrary = createRequire(requireFromWeb.resolve('@testing-library/react'));
  const requireFromRenderer = createRequire(requireFromTestingLibrary.resolve('react-dom/client'));
  const react = requireFromRenderer('react') as typeof import('react');
  return { ...react, default: react };
});

beforeEach(() => {
  if (typeof PointerEvent === 'undefined') {
    vi.stubGlobal('PointerEvent', class extends MouseEvent {
      readonly pointerId: number;

      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 0;
      }
    });
  }
  vi.stubGlobal('matchMedia', vi.fn((media: string) => ({
    media, matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })));
  vi.stubGlobal('navigator', window.navigator);
  Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: undefined });
  document.cookie = 'anon_web_id=; Max-Age=0; Path=/';
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

export const json = (status: number, data: unknown) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json' },
});
