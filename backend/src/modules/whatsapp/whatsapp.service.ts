import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma.service.js';
import { KvService } from '../../common/kv.service.js';
import { AuditService } from '../audit/audit.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { QUEUES, QueueService } from '../../queue/queue.service.js';
import { hmacSha256Hex, safeEqual } from '../../common/crypto.js';
import { formatMobile, normalisePhone } from '../../common/normalise.js';
import { paged, skipTake } from '../../common/pagination.js';
import type { Actor } from '../../common/actor.js';
import { Prisma } from '../../generated/prisma/client.js';
import { MetaCloudProvider, ProviderError, ProviderNotConnectedError, type WhatsAppProvider } from './provider.js';
import { classifyProviderError, isOptOutReply, nextRecipientStatus, providerStatus, tierLimit } from './wa-status.js';

const STATUS_KEY = 'wa:status';
const SYNC_SETTING_KEY = 'whatsapp_template_sync';

export const templatesQuery = z.object({
  q: z.string().trim().optional(),
  status: z.string().trim().optional(),
  category: z.string().trim().optional(),
});

export const suppressionsQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
  q: z.string().trim().optional(),
  source: z.enum(['MANUAL', 'SYSTEM']).optional(),
});
export const suppressionCreate = z.object({
  mobile: z.string().trim().min(1, 'Enter a mobile number'),
  reason: z.string().trim().min(1, 'Give a reason').max(500),
});
export const suppressionRemove = z.object({ reason: z.string().trim().min(1, 'Give a reason for removing the suppression').max(500) });

export interface ProviderStatus {
  configured: boolean;
  connected: boolean;
  provider: string;
  displayNumber: string | null;
  verifiedName: string | null;
  qualityRating: string | null;
  messagingLimit: string | null;
  dailyLimit: number | null;
  webhookConfigured: boolean;
  checkedAt: string;
  error: string | null;
}

/**
 * WhatsApp Business integration (M7): provider status, template sync, delivery webhooks and
 * opt-out replies. Only the official Cloud API is used; when it is not configured every feature
 * says so instead of pretending to work.
 */
@Injectable()
export class WhatsAppService implements OnModuleInit {
  private readonly logger = new Logger('WhatsApp');

  constructor(
    private readonly prisma: PrismaService,
    private readonly kv: KvService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly queue: QueueService,
  ) {}

  onModuleInit() {
    this.queue.register(QUEUES.WA_STATUS, 'process', async (data: { eventId: string }) => this.processEvent(data.eventId));
  }

  // ---------------------------------------------------------------- provider

  async config() {
    return this.settings.get('whatsapp');
  }

  isConfigured(cfg: { phoneNumberId: string; accessToken: string }) {
    return Boolean(cfg.phoneNumberId && cfg.accessToken);
  }

  /** The configured provider, or ProviderNotConnectedError. */
  async provider(): Promise<WhatsAppProvider> {
    const cfg = await this.config();
    if (!this.isConfigured(cfg)) throw new ProviderNotConnectedError();
    return new MetaCloudProvider({ graphVersion: cfg.graphVersion, phoneNumberId: cfg.phoneNumberId, businessAccountId: cfg.businessAccountId, accessToken: cfg.accessToken });
  }

  /** Provider status, cached for 5 minutes. Never reports "connected" without a real API answer. */
  async status(force = false): Promise<ProviderStatus> {
    if (!force) {
      const cached = await this.kv.get(STATUS_KEY);
      if (cached) return JSON.parse(cached) as ProviderStatus;
    }
    const cfg = await this.config();
    const base: ProviderStatus = {
      configured: this.isConfigured(cfg),
      connected: false,
      provider: 'WhatsApp Cloud API (Meta)',
      displayNumber: null,
      verifiedName: null,
      qualityRating: null,
      messagingLimit: null,
      dailyLimit: null,
      webhookConfigured: Boolean(cfg.appSecret && cfg.verifyToken),
      checkedAt: new Date().toISOString(),
      error: null,
    };
    if (!base.configured) {
      base.error = 'Not configured: add the phone number ID and access token in Settings › WhatsApp provider.';
    } else {
      try {
        const info = await (await this.provider()).phoneInfo();
        Object.assign(base, info, { connected: true, dailyLimit: tierLimit(info.messagingLimit) });
      } catch (e) {
        base.error = e instanceof ProviderError || e instanceof ProviderNotConnectedError ? e.message : `Unexpected error: ${(e as Error).message}`;
      }
    }
    await this.kv.set(STATUS_KEY, JSON.stringify(base), base.connected ? 300 : 60);
    return base;
  }

  async clearStatusCache() {
    await this.kv.del(STATUS_KEY);
  }

  async testConnection(actor: Actor) {
    const s = await this.status(true);
    await this.audit.log(actor, {
      action: s.connected ? 'WhatsApp connection tested: OK' : 'WhatsApp connection test failed',
      module: 'Settings',
      recordType: 'Integration',
      recordLabel: 'WhatsApp Cloud API',
      details: s.connected ? `${s.displayNumber ?? ''} · quality ${s.qualityRating ?? 'n/a'} · tier ${s.messagingLimit ?? 'n/a'}` : (s.error ?? undefined),
    });
    return { ok: s.connected, status: s };
  }

  // ---------------------------------------------------------------- templates

  async lastSync() {
    const row = await this.prisma.setting.findUnique({ where: { key: SYNC_SETTING_KEY } });
    return (row?.value as Record<string, unknown> | undefined) ?? null;
  }

  async templates(query: z.infer<typeof templatesQuery>) {
    const where: Prisma.WaTemplateWhereInput = {};
    if (query.q) where.OR = [{ name: { contains: query.q, mode: 'insensitive' } }, { bodyText: { contains: query.q, mode: 'insensitive' } }];
    if (query.status) where.status = query.status.toUpperCase();
    if (query.category) where.category = query.category.toUpperCase();
    const [rows, lastSync] = await Promise.all([this.prisma.waTemplate.findMany({ where, orderBy: [{ status: 'asc' }, { name: 'asc' }] }), this.lastSync()]);
    return {
      items: rows.map((t) => ({ ...t, usable: t.status === 'APPROVED' && (t.category === 'MARKETING' || t.category === 'UTILITY') })),
      lastSync,
    };
  }

  async template(id: string) {
    const t = await this.prisma.waTemplate.findUnique({ where: { id } });
    if (!t) throw new NotFoundException('Template not found');
    return t;
  }

  /** Pulls templates from the provider. Fails loudly (nothing changed) when not connected. */
  async syncTemplates(actor: Actor) {
    const provider = await this.provider().catch((e: Error) => {
      throw new BadRequestException({ message: e.message, code: 'PROVIDER_NOT_CONNECTED' });
    });
    let list;
    try {
      list = await provider.listTemplates();
    } catch (e) {
      const message = `Template sync failed: ${(e as Error).message}`;
      await this.saveSync({ at: new Date().toISOString(), ok: false, error: message, by: actor.name });
      throw new BadRequestException({ message, code: 'PROVIDER_ERROR' });
    }
    const now = new Date();
    let created = 0;
    let updated = 0;
    for (const t of list) {
      if (!t.name || !t.language) continue;
      const data = {
        providerTemplateId: t.providerTemplateId,
        category: t.category,
        status: t.status,
        headerType: t.headerType,
        bodyText: t.bodyText,
        variableCount: t.variableCount,
        buttons: t.buttons as unknown as Prisma.InputJsonValue,
        components: t.components as Prisma.InputJsonValue,
        syncedAt: now,
      };
      const existing = await this.prisma.waTemplate.findUnique({ where: { name_language: { name: t.name, language: t.language } } });
      if (existing) {
        await this.prisma.waTemplate.update({ where: { id: existing.id }, data });
        updated++;
      } else {
        await this.prisma.waTemplate.create({ data: { name: t.name, language: t.language, ...data } });
        created++;
      }
    }
    // Templates deleted at the provider are kept (old campaigns reference them) but marked.
    const seen = list.map((t) => `${t.name}|${t.language}`);
    const stale = (await this.prisma.waTemplate.findMany({ select: { id: true, name: true, language: true } })).filter((t) => !seen.includes(`${t.name}|${t.language}`));
    if (stale.length) await this.prisma.waTemplate.updateMany({ where: { id: { in: stale.map((s) => s.id) } }, data: { status: 'DELETED', syncedAt: now } });
    const result = { at: now.toISOString(), ok: true, total: list.length, created, updated, markedDeleted: stale.length, by: actor.name };
    await this.saveSync(result);
    await this.audit.log(actor, { action: 'WhatsApp templates synced', module: 'Campaigns', recordType: 'Integration', recordLabel: 'WhatsApp templates', details: `${list.length} templates · ${created} new · ${updated} updated · ${stale.length} no longer at provider` });
    return result;
  }

  private async saveSync(value: Record<string, unknown>) {
    await this.prisma.setting.upsert({ where: { key: SYNC_SETTING_KEY }, create: { key: SYNC_SETTING_KEY, value: value as Prisma.InputJsonValue }, update: { value: value as Prisma.InputJsonValue } });
  }

  // ---------------------------------------------------------------- webhook

  async verifySubscription(mode: string | undefined, token: string | undefined, challenge: string | undefined) {
    const cfg = await this.config();
    if (mode === 'subscribe' && cfg.verifyToken && token && safeEqual(token, cfg.verifyToken)) return challenge ?? '';
    throw new UnauthorizedException('Webhook verification failed');
  }

  /** Checks X-Hub-Signature-256 against the raw body, stores events and queues processing. */
  async receive(rawBody: Buffer | undefined, signature: string | undefined) {
    const cfg = await this.config();
    if (!cfg.appSecret) throw new UnauthorizedException('WhatsApp webhook is not configured (app secret missing)');
    if (!rawBody || !signature) throw new UnauthorizedException('Missing signature');
    const expected = `sha256=${hmacSha256Hex(cfg.appSecret, rawBody)}`;
    if (!safeEqual(signature.trim(), expected)) throw new UnauthorizedException('Invalid signature');

    let body: { entry?: { changes?: { value?: { statuses?: Record<string, unknown>[]; messages?: Record<string, unknown>[] } }[] }[] };
    try {
      body = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new BadRequestException('Body is not JSON');
    }
    const ids: string[] = [];
    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        for (const s of change.value?.statuses ?? []) {
          const ev = await this.prisma.messageEvent.create({ data: { providerMessageId: String(s.id ?? ''), status: String(s.status ?? 'unknown'), payload: s as Prisma.InputJsonValue } });
          ids.push(ev.id);
        }
        for (const m of change.value?.messages ?? []) {
          const ev = await this.prisma.messageEvent.create({ data: { providerMessageId: String(m.id ?? ''), status: 'inbound', payload: m as Prisma.InputJsonValue } });
          ids.push(ev.id);
        }
      }
    }
    for (const id of ids) await this.queue.add(QUEUES.WA_STATUS, 'process', { eventId: id }, { attempts: 5, backoffMs: 10000 });
    return { received: ids.length };
  }

  async processEvent(eventId: string) {
    const ev = await this.prisma.messageEvent.findUnique({ where: { id: eventId } });
    if (!ev || ev.processed) return;
    try {
      const note = ev.status === 'inbound' ? await this.handleInbound(ev.payload as Record<string, unknown>) : await this.applyStatus(ev.payload as Record<string, unknown>);
      await this.prisma.messageEvent.update({ where: { id: ev.id }, data: { processed: true, error: note } });
    } catch (e) {
      await this.prisma.messageEvent.update({ where: { id: ev.id }, data: { error: (e as Error).message } });
      throw e;
    }
  }

  /** Applies one delivery status. Returns a note when the event was ignored. */
  async applyStatus(s: Record<string, unknown>): Promise<string | null> {
    const messageId = String(s.id ?? '');
    const incoming = providerStatus(String(s.status ?? ''));
    if (!messageId || !incoming) return `Ignored status "${String(s.status)}"`;
    const errors = (s.errors as { code?: number; title?: string; message?: string; error_data?: { details?: string } }[] | undefined) ?? [];
    const at = s.timestamp ? new Date(Number(s.timestamp) * 1000) : new Date();

    // Statuses for one message can be processed concurrently: update only if the status we read
    // is still current (optimistic), otherwise re-read and decide again.
    for (let attempt = 0; attempt < 5; attempt++) {
      const r = await this.prisma.campaignRecipient.findUnique({ where: { providerMessageId: messageId } });
      if (!r) {
        // Test messages are not recipients: their id is kept on the campaign checklist.
        const camp = await this.prisma.campaign.findFirst({ where: { checklist: { path: ['testMessageId'], equals: messageId } }, select: { id: true } });
        if (camp) {
          const failure = incoming === 'FAILED' ? classifyProviderError(errors[0]?.code, errors[0]?.title).reason : null;
          await this.prisma.campaign.update({ where: { id: camp.id }, data: { lastTestStatus: failure ? `FAILED: ${failure}` : incoming } });
          return null;
        }
        return 'Unknown message id';
      }
      let target = incoming;
      let reason: string | null = null;
      let retryable = false;
      if (incoming === 'FAILED') {
        const c = classifyProviderError(errors[0]?.code, errors[0]?.title ?? errors[0]?.message);
        target = c.status;
        reason = c.reason;
        retryable = c.retryable;
      }
      const next = nextRecipientStatus(r.status, target);
      if (!next) return `Ignored ${incoming} after ${r.status}`;
      const done = await this.prisma.campaignRecipient.updateMany({
        where: { id: r.id, status: r.status },
        data: {
          status: next,
          lastUpdateAt: at,
          ...(next === 'FAILED' || next === 'REJECTED' ? { failureReason: reason, retryable } : { failureReason: null, retryable: false }),
        },
      });
      if (done.count) return null;
    }
    throw new Error('Recipient status kept changing; will retry');
  }

  /** Handles a reply. Opt-out keywords and the "Stop promotions" button suppress the number. */
  async handleInbound(m: Record<string, unknown>): Promise<string | null> {
    const from = String(m.from ?? '');
    const text =
      (m.text as { body?: string } | undefined)?.body ??
      (m.button as { text?: string } | undefined)?.text ??
      (m.interactive as { button_reply?: { title?: string } } | undefined)?.button_reply?.title ??
      '';
    const cfg = await this.config();
    if (!isOptOutReply(text, cfg.optOutKeywords)) return 'Reply is not an opt-out';
    const phone = normalisePhone(from);
    if (!phone.value) return 'Sender number could not be read';
    await this.recordOptOut(phone.value, text.trim());
    return null;
  }

  async recordOptOut(mobile: string, replyText: string) {
    const reason = `Replied “${replyText}”`;
    const now = new Date();
    const customers = await this.prisma.customer.findMany({ where: { mobile, status: { not: 'MERGED' } }, select: { id: true, code: true, fullName: true, consentStatus: true } });
    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.suppression.findUnique({ where: { mobile } });
      if (!existing) await tx.suppression.create({ data: { mobile, customerId: customers[0]?.id ?? null, reason, source: 'SYSTEM', addedBy: 'System (WhatsApp reply)' } });
      for (const c of customers) {
        if (c.consentStatus === 'OPTED_OUT') continue;
        await tx.customer.update({ where: { id: c.id }, data: { consentStatus: 'OPTED_OUT', optedOutAt: now, optOutReason: reason } });
        await tx.consentRecord.create({ data: { customerId: c.id, status: 'OPTED_OUT', source: 'WhatsApp reply', evidence: replyText, reason, recordedAt: now } });
        await this.audit.log(null, { action: 'Opt-out recorded', module: 'Compliance', recordType: 'Customer', recordId: c.id, recordLabel: `${c.code} ${c.fullName}`, details: `${reason} on WhatsApp`, before: { consent: c.consentStatus }, after: { consent: 'OPTED_OUT' } }, tx);
      }
      if (!existing) await this.audit.log(null, { action: 'Number suppressed', module: 'Compliance', recordType: 'Suppression', recordLabel: formatMobile(mobile), details: reason }, tx);
    });
  }

  // ---------------------------------------------------------------- suppressions

  async suppressions(q: z.infer<typeof suppressionsQuery>) {
    const where: Prisma.SuppressionWhereInput = {};
    if (q.source) where.source = q.source;
    if (q.q) {
      const digits = q.q.replace(/\D/g, '');
      where.OR = [{ reason: { contains: q.q, mode: 'insensitive' } }, ...(digits ? [{ mobile: { contains: digits } }] : [])];
    }
    const [rows, total, counts] = await Promise.all([
      this.prisma.suppression.findMany({ where, orderBy: { createdAt: 'desc' }, ...skipTake(q.page, q.pageSize) }),
      this.prisma.suppression.count({ where }),
      this.prisma.suppression.groupBy({ by: ['source'], _count: { _all: true } }),
    ]);
    const custIds = rows.map((r) => r.customerId).filter((x): x is string => Boolean(x));
    const customers = custIds.length ? await this.prisma.customer.findMany({ where: { id: { in: custIds } }, select: { id: true, code: true, fullName: true } }) : [];
    const byId = new Map(customers.map((c) => [c.id, c]));
    return {
      ...paged(
        rows.map((r) => ({ ...r, mobileDisplay: formatMobile(r.mobile), customer: r.customerId ? (byId.get(r.customerId) ?? null) : null })),
        total,
        q.page,
        q.pageSize,
      ),
      counts: { manual: counts.find((c) => c.source === 'MANUAL')?._count._all ?? 0, system: counts.find((c) => c.source === 'SYSTEM')?._count._all ?? 0 },
    };
  }

  async addSuppression(actor: Actor, input: z.infer<typeof suppressionCreate>) {
    const phone = normalisePhone(input.mobile);
    if (!phone.value || !phone.valid) throw new BadRequestException({ message: phone.error ?? 'Enter a valid mobile number', code: 'INVALID_MOBILE' });
    const existing = await this.prisma.suppression.findUnique({ where: { mobile: phone.value } });
    if (existing) throw new ConflictException({ message: `${formatMobile(phone.value)} is already suppressed (${existing.reason}).`, code: 'ALREADY_SUPPRESSED' });
    const customer = await this.prisma.customer.findFirst({ where: { mobile: phone.value, status: { not: 'MERGED' } }, select: { id: true } });
    const row = await this.prisma.suppression.create({ data: { mobile: phone.value, customerId: customer?.id ?? null, reason: input.reason, source: 'MANUAL', addedById: actor.id, addedBy: actor.name } });
    await this.audit.log(actor, { action: 'Number suppressed', module: 'Compliance', recordType: 'Suppression', recordId: row.id, recordLabel: formatMobile(row.mobile), details: input.reason });
    return { ...row, mobileDisplay: formatMobile(row.mobile) };
  }

  async removeSuppression(actor: Actor, id: string, reason: string) {
    const row = await this.prisma.suppression.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Suppression not found');
    await this.prisma.suppression.delete({ where: { id } });
    await this.audit.log(actor, { action: 'Suppression removed', module: 'Compliance', recordType: 'Suppression', recordId: id, recordLabel: formatMobile(row.mobile), details: reason, before: { reason: row.reason, source: row.source } });
    return { ok: true };
  }
}
