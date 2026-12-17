/**
 * API client. The access token lives only in memory; the refresh token is an httpOnly cookie the
 * browser sends to /api/v1/auth/* automatically. A 401 triggers one shared refresh, then a retry.
 */
export const API_BASE = '/api/v1';

export class ApiError extends Error {
  status: number;
  code?: string;
  errors?: { path: string; message: string }[];
  data: Record<string, unknown>;
  constructor(status: number, data: Record<string, unknown>) {
    super(typeof data.message === 'string' ? data.message : `Request failed (${status})`);
    this.status = status;
    this.code = data.code as string | undefined;
    this.errors = data.errors as ApiError['errors'];
    this.data = data;
  }
  fieldError(path: string) {
    return this.errors?.find((e) => e.path === path)?.message;
  }
}

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: { key: string; name: string };
  permissions: string[];
  twoFactorEnabled: boolean;
  lastLoginAt: string | null;
}

interface TokenResponse {
  accessToken: string;
  expiresIn: number;
  user: SessionUser;
}

let accessToken: string | null = null;
let refreshing: Promise<TokenResponse | null> | null = null;
const listeners = new Set<(e: { type: 'token'; data: TokenResponse } | { type: 'ended'; message?: string; code?: string }) => void>();

export function onAuthEvent(fn: Parameters<typeof listeners.add>[0]) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function setAccessToken(token: string | null) {
  accessToken = token;
}

/** Rotates the refresh cookie and fetches a new access token. Concurrent callers share one request. */
export function refreshSession(): Promise<TokenResponse | null> {
  if (!refreshing) {
    refreshing = (async () => {
      try {
        const res = await fetch(`${API_BASE}/auth/refresh`, { method: 'POST', credentials: 'same-origin' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          accessToken = null;
          if (res.status === 401) listeners.forEach((l) => l({ type: 'ended', message: data.message, code: data.code }));
          return null;
        }
        accessToken = data.accessToken;
        listeners.forEach((l) => l({ type: 'token', data }));
        return data as TokenResponse;
      } catch {
        return null;
      } finally {
        setTimeout(() => (refreshing = null), 0);
      }
    })();
  }
  return refreshing;
}

type Query = Record<string, string | number | boolean | undefined | null | (string | number)[]>;

export function qs(query?: Query) {
  if (!query) return '';
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) {
      if (v.length) p.set(k, v.join(','));
    } else p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: Query;
  signal?: AbortSignal;
  /** Return the raw Response (for downloads). */
  raw?: boolean;
}

export async function api<T = unknown>(path: string, opts: RequestOptions = {}, retried = false): Promise<T> {
  const headers: Record<string, string> = {};
  let body: BodyInit | undefined;
  if (opts.body instanceof FormData) body = opts.body;
  else if (opts.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;
  const res = await fetch(`${API_BASE}${path}${qs(opts.query)}`, {
    method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
    headers,
    body,
    signal: opts.signal,
    credentials: 'same-origin',
  });
  if (res.status === 401 && !retried && !/^\/auth\/(login|refresh|logout|forgot-password|reset-password)\b/.test(path)) {
    const refreshed = await refreshSession();
    if (refreshed) return api<T>(path, opts, true);
  }
  if (opts.raw) {
    if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => ({})));
    return res as unknown as T;
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data);
  return data as T;
}

/** Downloads an authenticated file response (e.g. the import template) to the user's disk. */
export async function downloadAuthed(path: string, fallbackName: string) {
  const res = await api<Response>(path, { raw: true });
  const blob = await res.blob();
  const cd = res.headers.get('content-disposition') ?? '';
  const name = /filename="?([^"]+)"?/.exec(cd)?.[1] ?? fallbackName;
  saveBlob(blob, name);
}

export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** Opens a signed, expiring export link (no bearer token needed). */
export async function downloadExport(exportId: string) {
  const { url } = await api<{ url: string }>(`/exports/${exportId}/link`);
  window.location.assign(url);
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}
