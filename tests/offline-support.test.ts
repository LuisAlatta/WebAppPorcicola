import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { errorMessage } from '../src/utils/format';
import {
  discardOfflineItem,
  getOfflineSnapshot,
  installOfflineSupport,
  resetOfflineForTests,
  retryConflictItem,
  syncOfflineQueue,
} from '../src/utils/offline';
import { setSelectedBarnIds } from '../src/utils/barn-scope';

afterEach(() => {
  resetOfflineForTests();
  setSelectedBarnIds([]);
  vi.unstubAllGlobals();
});

function setupBrowserEnv(mockFetch: typeof fetch, initialOnline = true) {
  const winEvents = new EventTarget();
  const docEvents = new EventTarget();
  let online = initialOnline;

  const mockWindow = Object.assign(winEvents, {
    location: { origin: 'https://granja.test' },
    fetch: mockFetch,
    dispatchEvent: winEvents.dispatchEvent.bind(winEvents),
    addEventListener: winEvents.addEventListener.bind(winEvents),
    removeEventListener: winEvents.removeEventListener.bind(winEvents),
  });
  const mockDocument = Object.assign(docEvents, {
    visibilityState: 'visible',
    addEventListener: docEvents.addEventListener.bind(docEvents),
    removeEventListener: docEvents.removeEventListener.bind(docEvents),
  });
  const mockNavigator = {
    get onLine() {
      return online;
    },
  };

  vi.stubGlobal('window', mockWindow);
  vi.stubGlobal('document', mockDocument);
  vi.stubGlobal('navigator', mockNavigator);
  vi.stubGlobal('fetch', mockFetch);

  return {
    setOnline(value: boolean) {
      online = value;
    },
    triggerOnline() {
      online = true;
      mockWindow.dispatchEvent(new Event('online'));
    },
  };
}

describe('Soporte offline-first (lectura, cola y sincronización)', () => {
  it('traduce signal timed out y fallos de red a mensajes claros en español', () => {
    expect(errorMessage(new DOMException('signal timed out', 'TimeoutError'), 'Fallback')).toContain('tardó demasiado');
    expect(errorMessage(new TypeError('Failed to fetch'), 'Fallback')).toContain('Sin conexión a internet');
    expect(errorMessage(new Error('Galpón duplicado'), 'Fallback')).toBe('Galpón duplicado');
  });

  it('guarda lecturas en caché local y permite entrar sin internet ni señal', async () => {
    let networkCalls = 0;
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      networkCalls += 1;
      const url = String(input);
      if (url.endsWith('/api/barns')) {
        return Response.json({ ok: true, barns: [{ id: 1, name: 'Don Rene' }] });
      }
      return Response.json({ ok: true, user: { role: 'administrador', username: 'admin' } });
    });

    const env = setupBrowserEnv(mockFetch as unknown as typeof fetch, true);
    installOfflineSupport();

    // 1. Online: descarga y guarda en caché
    const onlineRes = await window.fetch('/api/barns');
    expect(onlineRes.status).toBe(200);
    expect(await onlineRes.json()).toEqual({ ok: true, barns: [{ id: 1, name: 'Don Rene' }] });
    expect(networkCalls).toBe(1);

    // 2. Sin internet: responde al instante desde la caché sin esperar red
    env.setOnline(false);
    const offlineRes = await window.fetch('/api/barns');
    expect(offlineRes.status).toBe(200);
    expect(offlineRes.headers.get('X-Offline-Cache')).toBe('1');
    expect(await offlineRes.json()).toEqual({ ok: true, barns: [{ id: 1, name: 'Don Rene' }] });
    expect(networkCalls).toBe(1);
    expect(getOfflineSnapshot().usingCachedData).toBe(true);
  });

  it('encola registros sin conexión con su clave estable y los sincroniza en orden FIFO al volver la señal', async () => {
    const received: { url: string; barnHeader: string | null; opKey: string }[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const body = init?.body ? JSON.parse(String(init.body)) as { operationKey?: string } : {};
      received.push({
        url: String(input),
        barnHeader: headers.get('X-Barn-Ids'),
        opKey: body.operationKey ?? '',
      });
      return Response.json({ ok: true });
    });

    const env = setupBrowserEnv(mockFetch as unknown as typeof fetch, false);
    setSelectedBarnIds([1]);
    installOfflineSupport();

    const first = await window.fetch('/api/animals/A-01/weights', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ weightKg: 42.5, operationKey: 'peso-1' }),
    });
    expect(first.status).toBe(202);
    expect(await first.json()).toMatchObject({ ok: true, queued: true, operationKey: 'peso-1' });

    const second = await window.fetch('/api/alerts/manual', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Revisar corral' }),
    });
    expect(second.status).toBe(202);
    expect(getOfflineSnapshot().pendingCount).toBe(2);
    expect(received).toHaveLength(0);

    // Vuelve el internet y se sincroniza en orden FIFO
    env.setOnline(true);
    const result = await syncOfflineQueue();
    expect(result).toEqual({ synced: 2, conflicts: 0, remaining: 0 });
    expect(received).toHaveLength(2);
    expect(received[0]).toEqual({ url: '/api/animals/A-01/weights', barnHeader: '1', opKey: 'peso-1' });
    expect(received[1].url).toBe('/api/alerts/manual');
    expect(received[1].barnHeader).toBe('1');
    expect(received[1].opKey).toBeTruthy();
    expect(getOfflineSnapshot().pendingCount).toBe(0);
  });

  it('marca conflictos 4xx sin perder el registro y permite reintentar o descartar', async () => {
    let fail = true;
    const mockFetch = vi.fn(async () => {
      if (fail) {
        return Response.json({ error: 'Código repetido' }, { status: 409 });
      }
      return Response.json({ ok: true });
    });

    const env = setupBrowserEnv(mockFetch as unknown as typeof fetch, false);
    installOfflineSupport();

    await window.fetch('/api/animals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'C-01', operationKey: 'ani-conflict' }),
    });

    env.setOnline(true);
    const firstSync = await syncOfflineQueue();
    expect(firstSync.conflicts).toBe(1);
    expect(getOfflineSnapshot().conflictCount).toBe(1);
    expect(getOfflineSnapshot().items[0].error).toBe('Código repetido');

    // Reintento cuando se resuelve el conflicto
    fail = false;
    await retryConflictItem('ani-conflict');
    expect(getOfflineSnapshot().conflictCount).toBe(0);
    expect(getOfflineSnapshot().pendingCount).toBe(0);

    // Descartar un registro pendiente explícitamente
    env.setOnline(false);
    await window.fetch('/api/alerts/manual', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Borrador', operationKey: 'discard-me' }),
    });
    expect(getOfflineSnapshot().pendingCount).toBe(1);
    await discardOfflineItem('discard-me');
    expect(getOfflineSnapshot().pendingCount).toBe(0);
  });

  it('el service worker sirve el shell de la app (/) al abrir sin conexión', async () => {
    type FetchListener = (event: { request: Request; respondWith: (promise: Promise<Response>) => void }) => void;
    const listeners = new Map<string, FetchListener>();
    const shellHtml = '<!doctype html><html><body>Mi Granja PRO</body></html>';
    const cache = {
      match: vi.fn(async (key: string) => (key === '/' ? new Response(shellHtml, { status: 200, headers: { 'Content-Type': 'text/html' } }) : undefined)),
      put: vi.fn(),
    };
    const source = readFileSync(new URL('../pwa/service-worker.template.txt', import.meta.url), 'utf8')
      .replace('__VERSION__', 'test')
      .replace('__ASSETS__', JSON.stringify(['/', '/offline.html']));

    runInNewContext(source, {
      self: {
        location: { origin: 'https://granja.test' },
        addEventListener: (name: string, cb: FetchListener) => listeners.set(name, cb),
      },
      caches: { open: async () => cache, keys: async () => [] },
      fetch: async () => { throw new TypeError('Failed to fetch'); },
      URL,
      Response,
      AbortController,
      setTimeout,
      clearTimeout,
    });

    let responsePromise: Promise<Response> | undefined;
    const navRequest = { method: 'GET', mode: 'navigate', url: 'https://granja.test/galpones' } as unknown as Request;
    listeners.get('fetch')!({ request: navRequest, respondWith: (p) => { responsePromise = p; } });
    const response = await responsePromise!;
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Mi Granja PRO');
  });
});
