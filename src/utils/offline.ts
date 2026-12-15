import { getSelectedBarnIds } from './barn-scope';
import { farmToday, newOperationKey, setOfflineQueueReady } from './operations';
import type { Perfil } from '../types';

const DB_NAME = 'porcicola-offline-v1';
const DB_VERSION = 1;
const STORE_CACHE = 'readCache';
const STORE_OUTBOX = 'outbox';
const DEFAULT_GET_TIMEOUT_MS = 10_000;
const DEFAULT_WRITE_TIMEOUT_MS = 18_000;

interface CachedEntry {
  key: string;
  url: string;
  status: number;
  body: string;
  cachedAt: string;
}

export interface OfflineQueueItem {
  id: string;
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
  label: string;
  createdAt: string;
  status: 'pending' | 'syncing' | 'conflict';
  error?: string;
}

export interface OfflineSnapshot {
  online: boolean;
  usingCachedData: boolean;
  lastCachedAt: string | null;
  pendingCount: number;
  conflictCount: number;
  syncing: boolean;
  lastSyncAt: string | null;
  lastSyncMessage: string | null;
  items: OfflineQueueItem[];
}

const memoryCache = new Map<string, CachedEntry>();
const memoryOutbox = new Map<string, OfflineQueueItem>();
let dbPromise: Promise<IDBDatabase | null> | null = null;
let rawFetch: typeof fetch | null = null;
let installed = false;
let syncRunning = false;

let snapshot: OfflineSnapshot = {
  online: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  usingCachedData: false,
  lastCachedAt: null,
  pendingCount: 0,
  conflictCount: 0,
  syncing: false,
  lastSyncAt: null,
  lastSyncMessage: null,
  items: [],
};

const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function updateSnapshot(patch: Partial<OfflineSnapshot>) {
  snapshot = { ...snapshot, ...patch };
  emit();
}

export function getOfflineSnapshot(): OfflineSnapshot {
  return snapshot;
}

export function subscribeOffline(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isOfflineSupportInstalled(): boolean {
  return installed;
}

function openOfflineDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_CACHE)) {
          db.createObjectStore(STORE_CACHE, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
          db.createObjectStore(STORE_OUTBOX, { keyPath: 'id' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

async function readCacheGet(key: string, fallbackMatcher?: { pathname: string; barnScope: string }): Promise<CachedEntry | null> {
  const findFallback = (entries: CachedEntry[]): CachedEntry | null => {
    if (!fallbackMatcher) return null;
    const suffix = `::barns=${fallbackMatcher.barnScope}`;
    const prefix = fallbackMatcher.pathname;
    const candidates = entries
      .filter((entry) => entry.key.endsWith(suffix) && (entry.key.startsWith(`${prefix}?`) || entry.key.startsWith(`${prefix}::`)))
      .sort((a, b) => b.cachedAt.localeCompare(a.cachedAt));
    return candidates[0] ?? null;
  };

  const db = await openOfflineDb();
  if (!db) {
    return memoryCache.get(key) ?? findFallback(Array.from(memoryCache.values()));
  }
  return new Promise<CachedEntry | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_CACHE, 'readonly');
      const store = tx.objectStore(STORE_CACHE);
      const req = store.get(key);
      req.onsuccess = () => {
        const exact = (req.result as CachedEntry | undefined) ?? null;
        if (exact || !fallbackMatcher) {
          resolve(exact);
          return;
        }
        const allReq = store.getAll();
        allReq.onsuccess = () => resolve(findFallback((allReq.result as CachedEntry[] | undefined) ?? []));
        allReq.onerror = () => resolve(memoryCache.get(key) ?? null);
      };
      req.onerror = () => resolve(memoryCache.get(key) ?? null);
    } catch {
      resolve(memoryCache.get(key) ?? null);
    }
  });
}

async function readCachePut(entry: CachedEntry): Promise<void> {
  memoryCache.set(entry.key, entry);
  const db = await openOfflineDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_CACHE, 'readwrite');
      tx.objectStore(STORE_CACHE).put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearOfflineReadCache(options?: { keepAuth?: boolean }): Promise<void> {
  const keepAuth = Boolean(options?.keepAuth);
  if (keepAuth) {
    for (const key of Array.from(memoryCache.keys())) {
      if (!key.startsWith('/api/auth/me::')) memoryCache.delete(key);
    }
  } else {
    memoryCache.clear();
  }
  const db = await openOfflineDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_CACHE, 'readwrite');
      const store = tx.objectStore(STORE_CACHE);
      if (!keepAuth) {
        store.clear();
      } else {
        const req = store.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) return;
          if (!String(cursor.key).startsWith('/api/auth/me::')) cursor.delete();
          cursor.continue();
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function outboxGetAll(): Promise<OfflineQueueItem[]> {
  const db = await openOfflineDb();
  if (!db) {
    return Array.from(memoryOutbox.values()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  return new Promise<OfflineQueueItem[]>((resolve) => {
    try {
      const tx = db.transaction(STORE_OUTBOX, 'readonly');
      const req = tx.objectStore(STORE_OUTBOX).getAll();
      req.onsuccess = () => {
        const list = ((req.result as OfflineQueueItem[] | undefined) ?? [])
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        resolve(list);
      };
      req.onerror = () => resolve(Array.from(memoryOutbox.values()).sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
    } catch {
      resolve(Array.from(memoryOutbox.values()).sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
    }
  });
}

async function outboxPut(item: OfflineQueueItem): Promise<void> {
  memoryOutbox.set(item.id, item);
  const db = await openOfflineDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_OUTBOX, 'readwrite');
      tx.objectStore(STORE_OUTBOX).put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function outboxDelete(id: string): Promise<void> {
  memoryOutbox.delete(id);
  const db = await openOfflineDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_OUTBOX, 'readwrite');
      tx.objectStore(STORE_OUTBOX).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function refreshOutboxSnapshot(extra?: Partial<OfflineSnapshot>): Promise<OfflineQueueItem[]> {
  const items = await outboxGetAll();
  const pendingCount = items.filter((item) => item.status === 'pending' || item.status === 'syncing').length;
  const conflictCount = items.filter((item) => item.status === 'conflict').length;
  updateSnapshot({ items, pendingCount, conflictCount, ...extra });
  return items;
}

export function describeOfflineOperation(method: string, pathname: string): string {
  const m = method.toUpperCase();
  if (pathname.startsWith('/api/animals')) {
    if (pathname.endsWith('/weights') || pathname.includes('/weights/')) return 'Registro de pesaje';
    if (pathname.endsWith('/tags')) return 'Cambio de arete';
    if (pathname.endsWith('/transfer')) return 'Traslado de animal';
    if (pathname.endsWith('/exit')) return 'Salida de animal';
    if (pathname.endsWith('/sale-return')) return 'Devolución de venta';
    if (pathname.endsWith('/deactivate') || pathname.endsWith('/reactivate')) return 'Cambio de estado de ficha';
    return m === 'PUT' ? 'Edición de ficha animal' : 'Registro de animal';
  }
  if (pathname.startsWith('/api/inventory')) return 'Operación de inventario';
  if (pathname.startsWith('/api/reproduction')) return 'Registro reproductivo';
  if (pathname.startsWith('/api/feed')) return 'Movimiento de alimentación';
  if (pathname.startsWith('/api/health')) return 'Registro sanitario';
  if (pathname.startsWith('/api/vaccines')) return 'Registro de vacuna';
  if (pathname.startsWith('/api/alerts')) return 'Gestión de alerta';
  if (pathname.startsWith('/api/finance')) return 'Registro financiero';
  if (pathname.startsWith('/api/reports')) return 'Informe personalizado';
  if (pathname.startsWith('/api/config')) return 'Cambio de configuración';
  if (pathname.startsWith('/api/admin/users')) return m === 'POST' ? 'Alta de usuario' : 'Actualización de usuario';
  if (pathname.startsWith('/api/admin/barns')) {
    if (pathname.endsWith('/team')) return 'Asignación de equipo operativo';
    if (pathname.endsWith('/status')) return 'Cambio de estado de galpón';
    return m === 'DELETE' ? 'Eliminación de galpón' : m === 'PUT' ? 'Edición de galpón' : 'Registro de galpón';
  }
  return 'Operación pendiente';
}

function buildCacheKey(url: URL, barnHeader: string | null): string {
  const barnScope = /^\/api\/(auth|admin|config|barns)(\/|$)/.test(url.pathname)
    ? ''
    : (barnHeader ?? getSelectedBarnIds().join(','));
  return `${url.pathname}${url.search}::barns=${barnScope}`;
}

function isNetworkFailure(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true;
  if (err.name === 'TypeError') return true;
  return /failed to fetch|networkerror|load failed|network request failed|signal timed out|timed out|aborted/i.test(err.message);
}

async function fetchWithTimeout(
  fetcher: typeof fetch,
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const callerSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  let timedOut = false;

  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort(callerSignal.reason);
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException('signal timed out', 'TimeoutError'));
  }, timeoutMs);

  try {
    return await fetcher(input, { ...init, signal: controller.signal });
  } catch (err) {
    if (timedOut) {
      throw new DOMException('signal timed out', 'TimeoutError');
    }
    throw err;
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
}

function ensureJsonOperationKey(rawBody: string | null): { body: string | null; operationKey: string | null } {
  if (!rawBody) return { body: rawBody, operationKey: null };
  try {
    const parsed = JSON.parse(rawBody) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      const key = typeof record.operationKey === 'string' && record.operationKey.trim()
        ? record.operationKey
        : newOperationKey('offline');
      record.operationKey = key;
      return { body: JSON.stringify(record), operationKey: key };
    }
  } catch {
    // Non-JSON payload
  }
  return { body: rawBody, operationKey: null };
}

function cachedResponse(entry: CachedEntry): Response {
  return new Response(entry.body, {
    status: entry.status,
    headers: {
      'Content-Type': 'application/json',
      'X-Offline-Cache': '1',
      'X-Cached-At': entry.cachedAt,
    },
  });
}

function isQueueableWrite(method: string, pathname: string, body: BodyInit | null | undefined): boolean {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return false;
  if (pathname.startsWith('/api/auth/')) return false;
  if (pathname === '/api/admin/barns/import-backup') return false;
  if (body !== undefined && body !== null && typeof body !== 'string') return false;
  return true;
}

export async function syncOfflineQueue(): Promise<{ synced: number; conflicts: number; remaining: number }> {
  if (syncRunning) {
    return { synced: 0, conflicts: snapshot.conflictCount, remaining: snapshot.pendingCount };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { synced: 0, conflicts: snapshot.conflictCount, remaining: snapshot.pendingCount };
  }

  const fetcher = rawFetch ?? (typeof window !== 'undefined' ? window.fetch.bind(window) : fetch);
  const items = await outboxGetAll();
  const pending = items.filter((item) => item.status === 'pending');
  if (pending.length === 0) {
    await refreshOutboxSnapshot({ syncing: false });
    return { synced: 0, conflicts: items.filter((i) => i.status === 'conflict').length, remaining: 0 };
  }

  syncRunning = true;
  updateSnapshot({ syncing: true, lastSyncMessage: null });

  let synced = 0;
  let conflicts = 0;
  let pausedForAuth = false;
  let stoppedForNetwork = false;

  try {
    for (const item of pending) {
      const headers = new Headers(item.headers);
      headers.set('X-Offline-Replay', '1');
      if (item.body && !headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }

      try {
        const response = await fetchWithTimeout(
          fetcher,
          item.url,
          {
            method: item.method,
            headers,
            body: item.body ?? undefined,
          },
          DEFAULT_WRITE_TIMEOUT_MS,
        );

        if (response.ok) {
          await outboxDelete(item.id);
          synced += 1;
          continue;
        }

        if (response.status === 401) {
          pausedForAuth = true;
          break;
        }

        if (response.status >= 400 && response.status < 500) {
          let errMsg = `El servidor rechazó el registro (HTTP ${response.status}).`;
          try {
            const payload = await response.json() as { error?: string };
            if (payload.error) errMsg = payload.error;
          } catch {
            // Keep generic message
          }
          await outboxPut({ ...item, status: 'conflict', error: errMsg });
          conflicts += 1;
          continue;
        }

        stoppedForNetwork = true;
        break;
      } catch {
        stoppedForNetwork = true;
        break;
      }
    }
  } finally {
    syncRunning = false;
  }

  if (synced > 0) {
    await clearOfflineReadCache({ keepAuth: true });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('porcicola:synced', { detail: { synced, conflicts } }));
    }
  }

  const remainingItems = await outboxGetAll();
  const remaining = remainingItems.filter((item) => item.status === 'pending').length;
  const totalConflicts = remainingItems.filter((item) => item.status === 'conflict').length;

  let lastSyncMessage: string | null = null;
  if (pausedForAuth) {
    lastSyncMessage = 'Inicia sesión nuevamente para sincronizar los registros pendientes.';
  } else if (stoppedForNetwork) {
    lastSyncMessage = synced > 0
      ? `Se sincronizaron ${synced} registros; el resto se enviará al estabilizarse la señal.`
      : 'Sin señal estable para sincronizar. Tus registros siguen guardados en este dispositivo.';
  } else if (synced > 0 && totalConflicts === 0) {
    lastSyncMessage = synced === 1
      ? '1 registro sincronizado correctamente.'
      : `${synced} registros sincronizados correctamente.`;
  } else if (totalConflicts > 0) {
    lastSyncMessage = `${totalConflicts} registro(s) requieren revisión antes de sincronizarse.`;
  }

  await refreshOutboxSnapshot({
    syncing: false,
    online: stoppedForNetwork ? false : (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
    usingCachedData: stoppedForNetwork ? snapshot.usingCachedData : false,
    lastSyncAt: synced > 0 ? new Date().toISOString() : snapshot.lastSyncAt,
    lastSyncMessage,
  });

  return { synced, conflicts: totalConflicts, remaining };
}

export async function retryConflictItem(id: string): Promise<void> {
  const items = await outboxGetAll();
  const target = items.find((item) => item.id === id);
  if (!target) return;
  await outboxPut({ ...target, status: 'pending', error: undefined });
  await refreshOutboxSnapshot();
  await syncOfflineQueue();
}

export async function discardOfflineItem(id: string): Promise<void> {
  await outboxDelete(id);
  await refreshOutboxSnapshot();
}

export async function warmOfflineCache(perfil: Perfil, barnIds: number[] = []): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  const today = farmToday();
  const urls: string[] = ['/api/auth/me', '/api/barns', '/api/config', `/api/config?asOf=${encodeURIComponent(today)}`];
  if (perfil === 'administrador') {
    urls.push('/api/admin/users', '/api/admin/barns', '/api/admin/history', '/api/admin/audit?limit=100');
  }
  if (barnIds.length > 0) {
    urls.push(
      '/api/data/resumen',
      '/api/finance/barns',
      '/api/animals?availability=active&limit=50&offset=0',
      '/api/animal-parents',
      `/api/inventory?asOf=${encodeURIComponent(today)}`,
      '/api/reproduction/cycles?status=pending',
      '/api/reproduction/litters/targets',
      '/api/reproduction/sires',
      '/api/alerts?',
      '/api/notifications',
      '/api/feed/warehouses',
      `/api/feed/inventory?asOf=${encodeURIComponent(today)}`,
      '/api/feed/movements?limit=100',
      `/api/feed/projection?asOf=${encodeURIComponent(today)}`,
      `/api/feed/plans?from=${encodeURIComponent(today)}&to=${encodeURIComponent(today)}`,
      '/api/health/events?',
      `/api/health/withdrawals?asOf=${encodeURIComponent(today)}`,
      `/api/health/upcoming?asOf=${encodeURIComponent(today)}`,
      '/api/vaccines/rules',
      '/api/vaccines/schedules?',
      '/api/reports/catalog',
      '/api/reports/definitions',
    );
    if (perfil === 'administrador') {
      urls.push('/api/alerts/rules');
    }
  }
  for (const path of urls) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) break;
    try {
      await fetch(path);
    } catch {
      // Non-blocking background warmup
    }
  }
}

export function installOfflineSupport(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  setOfflineQueueReady(true);
  rawFetch = window.fetch.bind(window);
  const baseFetch = rawFetch;

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const requestUrl = input instanceof Request ? input.url : String(input);
    const url = new URL(requestUrl, window.location.origin);
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));

    if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/') || headers.get('X-Offline-Replay') === '1') {
      return baseFetch(input, init);
    }

    // Explicit logout clears local offline read cache
    if (url.pathname === '/api/auth/logout' && method === 'POST') {
      const response = await fetchWithTimeout(baseFetch, input, init, DEFAULT_GET_TIMEOUT_MS);
      if (response.ok) {
        await clearOfflineReadCache({ keepAuth: false });
      }
      return response;
    }

    // GET requests: Network-first with timeout + automatic IndexedDB fallback
    if (method === 'GET' && !url.pathname.endsWith('/backup')) {
      const barnScope = /^\/api\/(auth|admin|config|barns)(\/|$)/.test(url.pathname)
        ? ''
        : (headers.get('X-Barn-Ids') ?? getSelectedBarnIds().join(','));
      const cacheKey = buildCacheKey(url, headers.get('X-Barn-Ids'));
      const fallbackMatcher = !url.searchParams.get('search') && !url.searchParams.get('q')
        ? { pathname: url.pathname, barnScope }
        : undefined;
      const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

      if (isOffline) {
        const cached = await readCacheGet(cacheKey, fallbackMatcher);
        if (cached) {
          updateSnapshot({ online: false, usingCachedData: true, lastCachedAt: cached.cachedAt });
          return cachedResponse(cached);
        }
        updateSnapshot({ online: false });
        throw new Error('Sin conexión a internet y sin copia guardada para esta pantalla. Conéctate una vez para descargar los datos.');
      }

      try {
        const response = await fetchWithTimeout(baseFetch, input, init, DEFAULT_GET_TIMEOUT_MS);
        if (response.status === 401 && url.pathname === '/api/auth/me') {
          await clearOfflineReadCache({ keepAuth: false });
        }
        const contentType = response.headers.get('content-type') ?? '';
        if (response.ok && contentType.includes('application/json')) {
          const text = await response.clone().text();
          const now = new Date().toISOString();
          void readCachePut({ key: cacheKey, url: `${url.pathname}${url.search}`, status: response.status, body: text, cachedAt: now });
          if (snapshot.usingCachedData || !snapshot.online) {
            updateSnapshot({ online: true, usingCachedData: false });
          }
        }
        return response;
      } catch (err) {
        if (isNetworkFailure(err)) {
          const cached = await readCacheGet(cacheKey, fallbackMatcher);
          if (cached) {
            updateSnapshot({ usingCachedData: true, lastCachedAt: cached.cachedAt });
            return cachedResponse(cached);
          }
          throw new Error('Sin conexión o señal muy débil. Verifica tu internet e intenta nuevamente.', { cause: err });
        }
        throw err;
      }
    }

    // JSON Write requests: enqueue into IndexedDB outbox when offline or network drops
    const rawBody = init?.body ?? null;
    if (isQueueableWrite(method, url.pathname, rawBody)) {
      const stringBody = typeof rawBody === 'string' ? rawBody : null;
      const { body: normalizedBody, operationKey } = ensureJsonOperationKey(stringBody);
      const nextInit: RequestInit = normalizedBody !== stringBody ? { ...init, body: normalizedBody } : (init ?? {});

      const enqueue = async () => {
        const savedHeaders: Record<string, string> = {};
        headers.forEach((value, key) => {
          if (key.toLowerCase() === 'content-type' || key.toLowerCase() === 'x-barn-ids') {
            savedHeaders[key] = value;
          }
        });
        if (!savedHeaders['X-Barn-Ids'] && !savedHeaders['x-barn-ids']) {
          const selected = getSelectedBarnIds();
          if (selected.length > 0 && !/^\/api\/(auth|admin|config|barns)(\/|$)/.test(url.pathname)) {
            savedHeaders['X-Barn-Ids'] = selected.join(',');
          }
        }
        const item: OfflineQueueItem = {
          id: operationKey ?? newOperationKey('q'),
          url: `${url.pathname}${url.search}`,
          method,
          headers: savedHeaders,
          body: normalizedBody,
          label: describeOfflineOperation(method, url.pathname),
          createdAt: new Date().toISOString(),
          status: 'pending',
        };
        await outboxPut(item);
        await refreshOutboxSnapshot({
          online: typeof navigator === 'undefined' ? false : navigator.onLine !== false,
          lastSyncMessage: `Guardado en este dispositivo (${item.label}). Se sincronizará automáticamente al recuperar señal.`,
        });
        return Response.json(
          { ok: true, queued: true, offlineQueued: true, operationKey: item.id },
          { status: 202, headers: { 'X-Offline-Queued': '1' } },
        );
      };

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return enqueue();
      }

      try {
        return await fetchWithTimeout(baseFetch, input, nextInit, DEFAULT_WRITE_TIMEOUT_MS);
      } catch (err) {
        if (isNetworkFailure(err)) {
          return enqueue();
        }
        throw err;
      }
    }

    return baseFetch(input, init);
  };

  void refreshOutboxSnapshot().then((items) => {
    if (items.some((item) => item.status === 'pending') && navigator.onLine !== false) {
      void syncOfflineQueue();
    }
  });

  window.addEventListener('online', () => {
    updateSnapshot({ online: true, usingCachedData: false });
    void syncOfflineQueue();
  });

  window.addEventListener('offline', () => {
    updateSnapshot({ online: false });
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && navigator.onLine !== false && snapshot.pendingCount > 0) {
      void syncOfflineQueue();
    }
  });
}

export function resetOfflineForTests(): void {
  if (rawFetch && typeof window !== 'undefined') {
    window.fetch = rawFetch;
  }
  installed = false;
  setOfflineQueueReady(false);
  rawFetch = null;
  syncRunning = false;
  memoryCache.clear();
  memoryOutbox.clear();
  snapshot = {
    online: true,
    usingCachedData: false,
    lastCachedAt: null,
    pendingCount: 0,
    conflictCount: 0,
    syncing: false,
    lastSyncAt: null,
    lastSyncMessage: null,
    items: [],
  };
}
