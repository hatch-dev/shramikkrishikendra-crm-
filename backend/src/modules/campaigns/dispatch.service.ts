import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma.service.js';
import { KvService } from '../../common/kv.service.js';
import { StorageService } from '../../common/storage.service.js';
import { AuditService } from '../audit/audit.service.js';
import { QUEUES, QueueService } from '../../queue/queue.service.js';
import { AudienceService, audienceSchema } from '../segments/audience.service.js';
import { WhatsAppService } from '../whatsapp/whatsapp.service.js';
import { ProviderError, type SendTemplateInput, type WhatsAppProvider } from '../whatsapp/provider.js';
import { classifyProviderError } from '../whatsapp/wa-status.js';
import { Prisma, type Campaign, type WaTemplate } from '../../generated/prisma/client.js';
import { renderVariables, variableSpec } from './variables.js';

const BATCH = 50;
const AUTO_RETRY_DELAY_MS = 30 * 60 * 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Sends approved campaigns through the WhatsApp provider, one campaign at a time, in batches
 * limited to the configured messages per second. The audience is resolved again at send time,
 * so opt-outs and suppressions up to that moment are respected. A minute-by-minute sweeper
 * starts due scheduled campaigns and resumes interrupted ones.
 */
@Injectable()
export class DispatchService implements OnModuleInit {
  private readonly logger = new Logger('CampaignDispatch');

  constructor(
    private readonly prisma: PrismaService,
    private readonly kv: KvService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly queue: QueueService,
    private readonly audience: AudienceService,
    private readonly wa: WhatsAppService,
  ) {}

  onModuleInit() {
    this.queue.register(QUEUES.CAMPAIGN_DISPATCH, 'dispatch', async (d: { campaignId: string }) => this.dispatch(d.campaignId));
    this.queue.register(QUEUES.CAMPAIGN_DISPATCH, 'auto-retry', async (d: { campaignId: string }) => {
      const n = await this.requeueRetryable(d.campaignId, 'System');
      if (n) this.logger.log(`Automatic retry of ${n} messages for campaign ${d.campaignId}`);
    });
    this.queue.register(QUEUES.MAINTENANCE, 'campaign-sweep', async () => this.sweep());
    this.queue.schedule('campaign-sweep', QUEUES.MAINTENANCE, 'campaign-sweep', '* * * * *');
  }

  async enqueue(campaignId: string, delayMs = 0) {
    await this.queue.add(QUEUES.CAMPAIGN_DISPATCH, 'dispatch', { campaignId }, { delayMs: Math.max(0, delayMs), attempts: 1, jobId: `dispatch-${campaignId}-${Date.now()}` });
  }

  /** Starts what is due and picks up campaigns whose worker stopped mid-way. */
  async sweep() {
    const now = new Date();
    const due = await this.prisma.campaign.findMany({
      where: {
        OR: [
          { status: 'SCHEDULED', scheduledAt: { lte: now } },
          { status: 'APPROVED', approvedAt: { lte: new Date(now.getTime() - 2 * 60e3) } },
          { status: 'SENDING', updatedAt: { lte: new Date(now.getTime() - 5 * 60e3) }, recipients: { some: { status: 'QUEUED' } } },
        ],
      },
      select: { id: true },
      take: 20,
    });
    for (const c of due) await this.enqueue(c.id);
    return { queued: due.length };
  }

  private async event(campaignId: string, type: string, detail: string) {
    await this.prisma.campaignEvent.create({ data: { campaignId, type, detail, userName: 'System' } });
  }

  /** Stops a campaign that cannot be sent, with the reason recorded where admins look. */
  private async stop(c: Campaign, reason: string) {
    const status = c.startedAt ? 'PAUSED' : 'FAILED';
    await this.prisma.campaign.update({ where: { id: c.id }, data: { status } });
    const detail = c.startedAt ? `Paused: ${reason}` : `Dispatch failed: ${reason} Nothing was sent.`;
    await this.event(c.id, status, detail);
    await this.audit.log(null, { action: c.startedAt ? 'Campaign paused by system' : 'Campaign dispatch failed', module: 'Campaigns', recordType: 'Campaign', recordId: c.id, recordLabel: c.name, details: detail });
    this.logger.warn(`${c.name}: ${detail}`);
  }

  /** Uploads the header media to the provider once per campaign. */
  async headerFor(c: Campaign, t: WaTemplate, provider: WhatsAppProvider): Promise<SendTemplateInput['header']> {
    if (!t.headerType || t.headerType === 'TEXT') return null;
    const type = t.headerType.toLowerCase() as 'image' | 'video' | 'document';
    if (!c.headerMediaUrl) throw new ProviderError(`Template needs a header ${type} but none was uploaded`);
    const cl = (c.checklist ?? {}) as Record<string, unknown>;
    if (typeof cl.providerMediaId === 'string') return { type, mediaId: cl.providerMediaId };
    const data = await this.storage.read(c.headerMediaUrl);
    const ext = c.headerMediaUrl.split('.').pop()?.toLowerCase();
    const mime = ext === 'png' ? 'image/png' : ext === 'mp4' ? 'video/mp4' : ext === '3gp' ? 'video/3gpp' : ext === 'pdf' ? 'application/pdf' : 'image/jpeg';
    const { mediaId } = await provider.uploadMedia(data, mime, c.headerMediaName ?? 'media');
    await this.prisma.campaign.update({ where: { id: c.id }, data: { checklist: { ...cl, providerMediaId: mediaId } as Prisma.InputJsonValue } });
    c.checklist = { ...cl, providerMediaId: mediaId };
    return { type, mediaId };
  }

  async dispatch(campaignId: string) {
    const lockKey = `campaign:dispatch:${campaignId}`;
    if (!(await this.kv.lock(lockKey, 3600))) return { skipped: 'already running' };
    try {
      return await this.run(campaignId);
    } finally {
      await this.kv.unlock(lockKey);
    }
  }

  private async run(campaignId: string) {
    let c = await this.prisma.campaign.findUnique({ where: { id: campaignId } });
    if (!c || !['APPROVED', 'SCHEDULED', 'SENDING'].includes(c.status)) return { skipped: `status ${c?.status ?? 'missing'}` };
    if (c.status === 'SCHEDULED' && c.scheduledAt && c.scheduledAt.getTime() > Date.now() + 1000) return { skipped: 'not due' };

    let provider: WhatsAppProvider;
    try {
      provider = await this.wa.provider();
    } catch (e) {
      await this.stop(c, (e as Error).message.replace(/ Add the credentials.*$/, '').replace(/\.?$/, '.'));
      return { failed: 'provider not connected' };
    }
    const t = c.templateId ? await this.prisma.waTemplate.findUnique({ where: { id: c.templateId } }) : null;
    if (!t || t.status !== 'APPROVED') {
      await this.stop(c, `Template ${c.templateName ?? ''} is not approved at the provider.`.replace('  ', ' '));
      return { failed: 'template' };
    }
    const cfg = await this.wa.config();
    const specs = z.array(variableSpec).catch([]).parse(c.variables);

    if (!c.startedAt) {
      // Resolve the audience again now: consent and suppressions may have changed since approval.
      const resolved = await this.audience.resolve(audienceSchema.parse(c.audience ?? {}));
      const breakdown = await this.audience.breakdown(resolved.idsSql);
      const eligible = await this.audience.eligibleCustomers(resolved.idsSql);
      const customers = new Map<string, { id: string; fullName: string; district: string | null; state: string | null; city: string | null }>();
      for (let i = 0; i < eligible.length; i += 1000) {
        const chunk = eligible.slice(i, i + 1000).map((e) => e.id);
        for (const cu of await this.prisma.customer.findMany({ where: { id: { in: chunk } }, select: { id: true, fullName: true, district: true, state: true, city: true } })) customers.set(cu.id, cu);
      }
      const rows = eligible.map((e) => {
        const cu = customers.get(e.id) ?? null;
        const v = renderVariables(specs, cu, t.variableCount);
        return { campaignId, customerId: e.id, mobile: e.mobile, name: cu?.fullName ?? null, variables: { body: v.body, buttons: v.buttons } as Prisma.InputJsonValue };
      });
      for (let i = 0; i < rows.length; i += 1000) await this.prisma.campaignRecipient.createMany({ data: rows.slice(i, i + 1000), skipDuplicates: true });
      const estimate = { ...((c.estimate ?? {}) as Record<string, unknown>), atSend: { ...breakdown, selected: resolved.selected, uniqueCustomers: resolved.uniqueCustomers, at: new Date().toISOString() } };
      if (!rows.length) {
        await this.prisma.campaign.update({ where: { id: campaignId }, data: { status: 'FAILED', estimate: estimate as Prisma.InputJsonValue } });
        await this.event(campaignId, 'FAILED', 'Dispatch failed: nobody in the audience can receive WhatsApp messages any more. Nothing was sent.');
        await this.audit.log(null, { action: 'Campaign dispatch failed', module: 'Campaigns', recordType: 'Campaign', recordId: c.id, recordLabel: c.name, details: 'No eligible recipients at send time' });
        return { failed: 'no recipients' };
      }
      c = await this.prisma.campaign.update({ where: { id: campaignId }, data: { status: 'SENDING', startedAt: new Date(), estimate: estimate as Prisma.InputJsonValue } });
      const excluded = breakdown.total - breakdown.eligible;
      await this.event(campaignId, 'LAUNCHED', `Campaign launched · ${rows.length} recipients · ${excluded} excluded at send time`);
      await this.audit.log(null, { action: 'Campaign launched', module: 'Campaigns', recordType: 'Campaign', recordId: c.id, recordLabel: c.name, details: `${rows.length} recipients · ${excluded} excluded` });
    } else if (c.status !== 'SENDING') {
      c = await this.prisma.campaign.update({ where: { id: campaignId }, data: { status: 'SENDING' } });
    }

    let header: SendTemplateInput['header'];
    try {
      header = await this.headerFor(c, t, provider);
    } catch (e) {
      await this.stop(c, `Header media could not be uploaded (${(e as Error).message}).`);
      return { failed: 'media' };
    }

    const gap = 1000 / Math.max(1, cfg.ratePerSecond);
    let sent = 0;
    for (;;) {
      const current = await this.prisma.campaign.findUnique({ where: { id: campaignId }, select: { status: true } });
      if (current?.status !== 'SENDING') return { stopped: current?.status, sent };
      const batch = await this.prisma.campaignRecipient.findMany({ where: { campaignId, status: 'QUEUED' }, orderBy: { createdAt: 'asc' }, take: BATCH });
      if (!batch.length) break;

      // Last-moment compliance check: opt-outs and suppressions that arrived during sending.
      const mobiles = batch.map((b) => b.mobile);
      const [supp, out] = await Promise.all([
        this.prisma.suppression.findMany({ where: { mobile: { in: mobiles } }, select: { mobile: true } }),
        this.prisma.customer.findMany({ where: { mobile: { in: mobiles }, consentStatus: 'OPTED_OUT' }, select: { mobile: true } }),
      ]);
      const blocked = new Set([...supp.map((s) => s.mobile), ...out.map((o) => o.mobile!)]);

      for (const r of batch) {
        if (blocked.has(r.mobile)) {
          await this.prisma.campaignRecipient.update({ where: { id: r.id }, data: { status: 'CANCELLED', failureReason: 'Opted out or suppressed before sending', lastUpdateAt: new Date() } });
          continue;
        }
        const v = (r.variables ?? {}) as { body?: string[]; buttons?: { index: number; text: string }[] };
        const started = Date.now();
        try {
          const { messageId } = await provider.sendTemplate({ to: r.mobile, templateName: t.name, language: t.language, header, bodyParams: v.body ?? [], buttonParams: v.buttons ?? [] });
          await this.prisma.campaignRecipient.update({ where: { id: r.id }, data: { status: 'SUBMITTED', providerMessageId: messageId, attempts: { increment: 1 }, failureReason: null, retryable: false, lastUpdateAt: new Date() } });
          sent++;
        } catch (e) {
          if (e instanceof ProviderError && e.fatal) {
            await this.stop(c, `the provider refused the request (${e.message}). Check the access token in Settings › WhatsApp provider.`);
            return { stopped: 'PAUSED', sent };
          }
          const err = e instanceof ProviderError ? e : new ProviderError((e as Error).message);
          const cls = err.code !== undefined ? classifyProviderError(err.code, err.message) : { status: 'FAILED' as const, reason: err.message, retryable: !err.httpStatus || err.httpStatus >= 500 };
          await this.prisma.campaignRecipient.update({ where: { id: r.id }, data: { status: cls.status, failureReason: cls.reason, retryable: cls.retryable, attempts: { increment: 1 }, lastUpdateAt: new Date() } });
        }
        const wait = gap - (Date.now() - started);
        if (wait > 0) await sleep(wait);
      }
      await this.prisma.campaign.update({ where: { id: campaignId }, data: { updatedAt: new Date() } });
    }

    const counts = await this.prisma.campaignRecipient.groupBy({ by: ['status'], where: { campaignId }, _count: { _all: true } });
    const get = (s: string) => counts.find((x) => x.status === s)?._count._all ?? 0;
    const done = await this.prisma.campaign.updateMany({ where: { id: campaignId, status: 'SENDING' }, data: { status: 'COMPLETED', completedAt: new Date() } });
    if (done.count) {
      const failed = get('FAILED') + get('REJECTED');
      const accepted = get('SUBMITTED') + get('SENT') + get('DELIVERED') + get('READ');
      const detail = `Sending finished · ${accepted} accepted by WhatsApp · ${failed} failed${get('CANCELLED') ? ` · ${get('CANCELLED')} skipped` : ''}`;
      await this.event(campaignId, 'COMPLETED', detail);
      await this.audit.log(null, { action: 'Campaign completed', module: 'Campaigns', recordType: 'Campaign', recordId: c.id, recordLabel: c.name, details: detail });
      const retryable = await this.prisma.campaignRecipient.count({ where: { campaignId, status: 'FAILED', retryable: true, attempts: { lte: cfg.maxRetries } } });
      if (retryable) await this.queue.add(QUEUES.CAMPAIGN_DISPATCH, 'auto-retry', { campaignId }, { delayMs: AUTO_RETRY_DELAY_MS, attempts: 1, jobId: `auto-retry-${campaignId}-${Date.now()}` });
    }
    return { sent };
  }

  /** Puts retryable failures (within the retry limit) back in the queue and resumes sending. */
  async requeueRetryable(campaignId: string, by: string) {
    const cfg = await this.wa.config();
    const c = await this.prisma.campaign.findUnique({ where: { id: campaignId } });
    if (!c || !['COMPLETED', 'PAUSED', 'FAILED', 'SENDING'].includes(c.status) || !c.startedAt) return 0;
    const r = await this.prisma.campaignRecipient.updateMany({ where: { campaignId, status: 'FAILED', retryable: true, attempts: { lte: cfg.maxRetries } }, data: { status: 'QUEUED', lastUpdateAt: new Date() } });
    if (!r.count) return 0;
    await this.prisma.campaign.update({ where: { id: campaignId }, data: { status: 'SENDING', completedAt: null } });
    await this.prisma.campaignEvent.create({ data: { campaignId, type: 'RETRY', detail: `Retry of ${r.count} failed messages`, userName: by } });
    await this.enqueue(campaignId);
    return r.count;
  }
}
