import { BadRequestException, Injectable } from '@nestjs/common';
import { SettingsService } from '../settings/settings.service.js';

export class WooApiError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
  ) {
    super(message);
  }
}

export interface WooPage<T> {
  data: T;
  total: number;
  totalPages: number;
}

/**
 * Read-mostly client for the WooCommerce REST API v3. Credentials come from Settings › WooCommerce
 * (stored encrypted). The CRM never writes orders, products or customers back to WooCommerce; the
 * only write is the explicit "Register webhooks" admin action.
 */
@Injectable()
export class WooClient {
  constructor(private readonly settings: SettingsService) {}

  async config() {
    const s = await this.settings.get('woocommerce');
    const configured = Boolean(s.storeUrl && s.consumerKey && s.consumerSecret);
    return { ...s, configured };
  }

  async requireConfig() {
    const c = await this.config();
    if (!c.configured) {
      throw new BadRequestException({
        message: 'WooCommerce is not connected. Add the store URL, consumer key and consumer secret in Settings › WooCommerce.',
        code: 'NOT_CONFIGURED',
      });
    }
    return c;
  }

  private async request<T>(method: 'GET' | 'POST', path: string, params: Record<string, string | number | undefined> = {}, body?: unknown): Promise<WooPage<T>> {
    const c = await this.requireConfig();
    const base = `${c.storeUrl.replace(/\/+$/, '')}/wp-json/${(c.apiVersion || 'wc/v3').replace(/^\/|\/$/g, '')}`;
    const url = new URL(`${base}/${path.replace(/^\//, '')}`);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    const auth = Buffer.from(`${c.consumerKey}:${c.consumerSecret}`).toString('base64');
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers: { Authorization: `Basic ${auth}`, Accept: 'application/json', 'User-Agent': 'ShramikCRM/1.0', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20000),
      });
    } catch (e) {
      const err = e as Error & { cause?: { code?: string; message?: string } };
      const reason = err.name === 'TimeoutError' ? 'timed out after 20 seconds' : (err.cause?.code ?? err.cause?.message ?? err.message);
      throw new WooApiError(`Could not connect to ${url.host}: ${reason}.`);
    }
    if (res.status === 401 || res.status === 403) {
      throw new WooApiError(`WooCommerce returned ${res.status} ${res.status === 401 ? 'Unauthorized' : 'Forbidden'}. Check the consumer key and secret${res.status === 403 ? ' and their permissions' : ''}.`, res.status);
    }
    if (res.status === 404) {
      throw new WooApiError(`WooCommerce REST API not found at ${url.origin}${url.pathname} (404). Check the store URL and that pretty permalinks are enabled.`, 404);
    }
    const text = await res.text();
    let data: unknown;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      throw new WooApiError(`WooCommerce returned a non-JSON response (HTTP ${res.status}).`, res.status);
    }
    if (!res.ok) {
      const msg = (data as { message?: string } | null)?.message ?? `HTTP ${res.status}`;
      throw new WooApiError(`WooCommerce error: ${msg}`, res.status);
    }
    return {
      data: data as T,
      total: Number(res.headers.get('x-wp-total') ?? 0),
      totalPages: Number(res.headers.get('x-wp-totalpages') ?? 1),
    };
  }

  get<T>(path: string, params?: Record<string, string | number | undefined>) {
    return this.request<T>('GET', path, params);
  }

  post<T>(path: string, body: unknown) {
    return this.request<T>('POST', path, {}, body);
  }

  /** Iterates every page (100 per page) and calls onPage for each. */
  async paginate<T>(path: string, params: Record<string, string | number | undefined>, onPage: (items: T[], page: number, totalPages: number, total: number) => Promise<void>) {
    let page = 1;
    let totalPages = 1;
    do {
      const r = await this.get<T[]>(path, { ...params, per_page: 100, page });
      totalPages = Math.max(1, r.totalPages);
      await onPage(r.data ?? [], page, totalPages, r.total);
      page++;
    } while (page <= totalPages);
  }
}
