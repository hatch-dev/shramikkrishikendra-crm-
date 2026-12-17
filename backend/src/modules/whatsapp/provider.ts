/**
 * WhatsApp provider adapter. The CRM talks to WhatsApp only through this interface, so the
 * official Meta Cloud API can be swapped for an approved provider (BSP) later (open question Q5).
 * No WhatsApp Web automation is ever used.
 */

export interface TemplateComponentParam {
  type: 'text';
  text: string;
}

export interface SendTemplateInput {
  /** E.164, e.g. +919814022111 */
  to: string;
  templateName: string;
  language: string;
  header?: { type: 'image' | 'video' | 'document'; mediaId: string } | null;
  bodyParams: string[];
  buttonParams: { index: number; text: string }[];
}

export interface ProviderTemplate {
  providerTemplateId: string;
  name: string;
  language: string;
  category: string;
  status: string;
  headerType: string | null;
  bodyText: string;
  variableCount: number;
  buttons: { type: string; text: string; url?: string; dynamicUrl?: boolean }[];
  components: unknown[];
}

export interface PhoneInfo {
  displayNumber: string | null;
  verifiedName: string | null;
  qualityRating: string | null;
  messagingLimit: string | null;
}

export interface WhatsAppProvider {
  readonly name: string;
  sendTemplate(input: SendTemplateInput): Promise<{ messageId: string }>;
  listTemplates(): Promise<ProviderTemplate[]>;
  phoneInfo(): Promise<PhoneInfo>;
  uploadMedia(data: Buffer, mime: string, fileName: string): Promise<{ mediaId: string }>;
}

export class ProviderNotConnectedError extends Error {
  constructor(message = 'WhatsApp provider is not connected. Add the credentials in Settings › WhatsApp provider.') {
    super(message);
  }
}

export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly code?: number,
    public readonly httpStatus?: number,
    /** auth/permission problems: stop the whole campaign rather than fail each message */
    public readonly fatal = false,
  ) {
    super(message);
  }
}

export interface MetaConfig {
  graphVersion: string;
  phoneNumberId: string;
  businessAccountId: string;
  accessToken: string;
}

export class MetaCloudProvider implements WhatsAppProvider {
  readonly name = 'WhatsApp Cloud API (Meta)';
  private readonly base: string;

  constructor(private readonly cfg: MetaConfig) {
    this.base = `https://graph.facebook.com/${cfg.graphVersion || 'v23.0'}`;
  }

  private async call<T>(path: string, init: RequestInit = {}): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.base}${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${this.cfg.accessToken}`, ...(init.body && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}), ...(init.headers ?? {}) },
        signal: AbortSignal.timeout(20000),
      });
    } catch (e) {
      throw new ProviderError(`Could not reach the WhatsApp Cloud API: ${(e as Error).message}`, undefined, undefined, false);
    }
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      /* non-JSON */
    }
    if (!res.ok) {
      const err = (json.error ?? {}) as { message?: string; code?: number; error_subcode?: number; error_data?: { details?: string } };
      const fatal = res.status === 401 || err.code === 190 || err.code === 10 || err.code === 200;
      throw new ProviderError(err.error_data?.details || err.message || `HTTP ${res.status}`, err.code, res.status, fatal);
    }
    return json as T;
  }

  async sendTemplate(input: SendTemplateInput) {
    const components: Record<string, unknown>[] = [];
    if (input.header) components.push({ type: 'header', parameters: [{ type: input.header.type, [input.header.type]: { id: input.header.mediaId } }] });
    if (input.bodyParams.length) components.push({ type: 'body', parameters: input.bodyParams.map((text) => ({ type: 'text', text })) });
    for (const b of input.buttonParams) components.push({ type: 'button', sub_type: 'url', index: String(b.index), parameters: [{ type: 'text', text: b.text }] });
    const res = await this.call<{ messages?: { id: string }[] }>(`/${this.cfg.phoneNumberId}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: input.to.replace(/^\+/, ''),
        type: 'template',
        template: { name: input.templateName, language: { code: input.language }, components },
      }),
    });
    const id = res.messages?.[0]?.id;
    if (!id) throw new ProviderError('Provider accepted the request but returned no message id');
    return { messageId: id };
  }

  async listTemplates(): Promise<ProviderTemplate[]> {
    if (!this.cfg.businessAccountId) throw new ProviderNotConnectedError('WhatsApp Business Account ID is missing in Settings › WhatsApp provider.');
    const out: ProviderTemplate[] = [];
    let path: string | null = `/${this.cfg.businessAccountId}/message_templates?fields=id,name,status,category,language,components&limit=100`;
    for (let page = 0; path && page < 50; page++) {
      const res: { data?: Record<string, unknown>[]; paging?: { next?: string } } = await this.call(path);
      for (const t of res.data ?? []) out.push(parseTemplate(t));
      path = res.paging?.next ? res.paging.next.replace(this.base, '') : null;
    }
    return out;
  }

  async phoneInfo(): Promise<PhoneInfo> {
    const r = await this.call<Record<string, string>>(`/${this.cfg.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating,messaging_limit_tier`);
    return { displayNumber: r.display_phone_number ?? null, verifiedName: r.verified_name ?? null, qualityRating: r.quality_rating ?? null, messagingLimit: r.messaging_limit_tier ?? null };
  }

  async uploadMedia(data: Buffer, mime: string, fileName: string) {
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', mime);
    form.append('file', new Blob([new Uint8Array(data)], { type: mime }), fileName);
    const r = await this.call<{ id?: string }>(`/${this.cfg.phoneNumberId}/media`, { method: 'POST', body: form });
    if (!r.id) throw new ProviderError('Media upload returned no id');
    return { mediaId: r.id };
  }
}

export function parseTemplate(t: Record<string, unknown>): ProviderTemplate {
  const components = (t.components as Record<string, unknown>[] | undefined) ?? [];
  const header = components.find((c) => c.type === 'HEADER');
  const body = components.find((c) => c.type === 'BODY');
  const buttons = (components.find((c) => c.type === 'BUTTONS')?.buttons as Record<string, unknown>[] | undefined) ?? [];
  const bodyText = String(body?.text ?? '');
  const vars = new Set([...bodyText.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => m[1]));
  return {
    providerTemplateId: String(t.id ?? ''),
    name: String(t.name ?? ''),
    language: String(t.language ?? ''),
    category: String(t.category ?? '').toUpperCase(),
    status: String(t.status ?? '').toUpperCase(),
    headerType: header ? String(header.format ?? 'TEXT').toUpperCase() : null,
    bodyText,
    variableCount: vars.size,
    buttons: buttons.map((b) => ({ type: String(b.type ?? ''), text: String(b.text ?? ''), url: b.url ? String(b.url) : undefined, dynamicUrl: typeof b.url === 'string' && /\{\{\d+\}\}/.test(b.url) })),
    components,
  };
}
