import { BadRequestException, ConflictException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma.service.js';
import { StorageService } from '../../common/storage.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ExportsService } from '../exports/exports.service.js';
import { AudienceService, audienceSchema, type ResolvedAudience } from '../segments/audience.service.js';
import { WhatsAppService } from '../whatsapp/whatsapp.service.js';
import { ProviderError, ProviderNotConnectedError } from '../whatsapp/provider.js';
import { classifyProviderError } from '../whatsapp/wa-status.js';
import { paged, skipTake } from '../../common/pagination.js';
import { formatMobile } from '../../common/normalise.js';
import { isoDate } from '../../common/zod.js';
import type { Actor } from '../../common/actor.js';
import { Prisma, type Campaign, type WaTemplate } from '../../generated/prisma/client.js';
import { SOURCE_LABELS, mappingProblems, renderBody, renderVariables, variableSpec, type VariableSpec } from './variables.js';
import { STATUS_LABELS, actionError, canDo, funnel, tierCheck, type CampaignAction, type CampaignStatus } from './status.js';
import { DispatchService } from './dispatch.service.js';

const sql = Prisma.sql;

const checklistInput = z.object({
  consentConfirmed: z.boolean().optional(),
  contentReviewed: z.boolean().optional(),
});

export const campaignInput = z.object({
  name: z.string().trim().min(1, 'Enter a campaign name').max(200),
  templateId: z.string().uuid().nullable().optional(),
  headerMediaKey: z.string().max(400).nullable().optional(),
  headerMediaName: z.string().max(200).nullable().optional(),
  variables: z.array(variableSpec).max(30).default([]),
  audience: audienceSchema.default({ listIds: [], segmentIds: [], customerIds: [], mobiles: [] }),
  sendMode: z.enum(['NOW', 'SCHEDULED']).default('NOW'),
  scheduledAt: z.string().datetime({ offset: true }).nullable().optional(),
  checklist: checklistInput.optional(),
});
export type CampaignInput = z.infer<typeof campaignInput>;
// Explicit (not .partial()): in Zod 4 defaults still apply inside .partial(), which would reset fields.
export const campaignUpdate = z.object({
  name: z.string().trim().min(1, 'Enter a campaign name').max(200).optional(),
  templateId: z.string().uuid().nullable().optional(),
  headerMediaKey: z.string().max(400).nullable().optional(),
  headerMediaName: z.string().max(200).nullable().optional(),
  variables: z.array(variableSpec).max(30).optional(),
  audience: audienceSchema.optional(),
  sendMode: z.enum(['NOW', 'SCHEDULED']).optional(),
  scheduledAt: z.string().datetime({ offset: true }).nullable().optional(),
  checklist: checklistInput.optional(),
});

export const campaignsQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  q: z.string().trim().optional(),
  status: z.string().trim().optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});

export const estimateInput = z.object({
  audience: audienceSchema,
  templateId: z.string().uuid().nullable().optional(),
  variables: z.array(variableSpec).default([]),
});

export const previewInput = z.object({
  templateId: z.string().uuid(),
  variables: z.array(variableSpec).default([]),
  customerId: z.string().uuid().nullable().optional(),
  audience: audienceSchema.optional(),
});

export const testInput = z.object({ customerId: z.string().uuid() });
export const submitInput = z.object({ consentConfirmed: z.literal(true, { error: 'Confirm that everyone in the audience has agreed to receive WhatsApp messages.' }), contentReviewed: z.literal(true, { error: 'Confirm that you have reviewed the message preview.' }) });
export const approveInput = z.object({ scheduledAt: z.string().datetime({ offset: true }).nullable().optional(), note: z.string().trim().max(500).optional() });
export const rejectInput = z.object({ reason: z.string().trim().min(1, 'Give a reason so the creator knows what to change').max(1000) });
export const reasonInput = z.object({ reason: z.string().trim().max(500).optional() });
export const recipientsQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
  status: z.string().trim().optional(),
  q: z.string().trim().optional(),
});

const MEDIA_RULES: Record<string, { header: string; max: number }> = {
  'image/jpeg': { header: 'IMAGE', max: 5 * 1024 * 1024 },
  'image/png': { header: 'IMAGE', max: 5 * 1024 * 1024 },
  'video/mp4': { header: 'VIDEO', max: 16 * 1024 * 1024 },
  'video/3gpp': { header: 'VIDEO', max: 16 * 1024 * 1024 },
  'application/pdf': { header: 'DOCUMENT', max: 100 * 1024 * 1024 },
};

export interface Check {
  key: string;
  label: string;
  state: 'ok' | 'warn' | 'fail';
  detail: string;
}

export interface Estimate {
  selected: number;
  uniqueCustomers: number;
  overlapRemoved: number;
  duplicateMobiles: number;
  optedOut: number;
  suppressed: number;
  unverified: number;
  notGiven: number;
  invalidMobile: number;
  eligible: number;
  unknownMobiles: string[];
  sources: ResolvedAudience['sources'];
  label: string;
  calendarEntryIds: string[];
  emptyVariables: { customers: number; byVariable: { placeholder: string; source: string; customers: number }[] };
  estimatedAt: string;
}

const CUSTOMER_FIELD: Partial<Record<VariableSpec['source'], string>> = {
  'customer.first_name': 'fullName',
  'customer.full_name': 'fullName',
  'customer.district': 'district',
  'customer.state': 'state',
  'customer.city': 'city',
};

/** WhatsApp campaigns (M7): drafts, audience estimate, preview, test, approval, sending and results. */
@Injectable()
export class CampaignsService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly exportsService: ExportsService,
    private readonly audience: AudienceService,
    private readonly wa: WhatsAppService,
    private readonly dispatch: DispatchService,
  ) {}

  onModuleInit() {
    this.exportsService.registerSource('CAMPAIGN_RECIPIENTS', async (params) => {
      const id = String(params.campaignId);
      const c = await this.prisma.campaign.findUnique({ where: { id } });
      if (!c) throw new Error('Campaign not found');
      const rows = await this.prisma.campaignRecipient.findMany({ where: { campaignId: id }, orderBy: { createdAt: 'asc' }, include: { customer: { select: { code: true } } } });
      return [
        {
          name: 'Recipients',
          columns: [
            { key: 'code', header: 'Customer ID' },
            { key: 'name', header: 'Name', width: 24 },
            { key: 'mobile', header: 'Mobile', width: 16 },
            { key: 'status', header: 'Status' },
            { key: 'failureReason', header: 'Failure reason', width: 36 },
            { key: 'attempts', header: 'Attempts' },
            { key: 'lastUpdateAt', header: 'Last update', width: 20 },
          ],
          rows: rows.map((r) => ({ code: r.customer?.code ?? '', name: r.name ?? '', mobile: r.mobile, status: r.status, failureReason: r.failureReason ?? '', attempts: r.attempts, lastUpdateAt: r.lastUpdateAt })),
        },
      ];
    });
  }

  // ---------------------------------------------------------------- helpers

  private async find(id: string) {
    const c = await this.prisma.campaign.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Campaign not found');
    return c;
  }

  private assert(c: Campaign, action: CampaignAction) {
    if (!canDo(c.status, action)) throw new ConflictException({ message: actionError(c.status, action), code: 'INVALID_STATUS' });
  }

  private async event(campaignId: string, type: string, detail: string | null, userName: string | null, tx?: Prisma.TransactionClient) {
    await (tx ?? this.prisma).campaignEvent.create({ data: { campaignId, type, detail, userName } });
  }

  private async log(actor: Actor | null, c: Pick<Campaign, 'id' | 'name'>, action: string, details?: string, extra: { before?: unknown; after?: unknown } = {}) {
    await this.audit.log(actor, { action, module: 'Campaigns', recordType: 'Campaign', recordId: c.id, recordLabel: c.name, details, ...extra });
  }

  private async template(id: string | null | undefined) {
    if (!id) return null;
    const t = await this.prisma.waTemplate.findUnique({ where: { id } });
    if (!t) throw new BadRequestException({ message: 'The chosen template no longer exists. Sync templates and choose again.', code: 'TEMPLATE_NOT_FOUND' });
    return t;
  }

  private variables(c: Pick<Campaign, 'variables'>): VariableSpec[] {
    const parsed = z.array(variableSpec).safeParse(c.variables);
    return parsed.success ? parsed.data : [];
  }

  private templateShape(t: WaTemplate) {
    return { variableCount: t.variableCount, buttons: (t.buttons as { type?: string; dynamicUrl?: boolean }[]) ?? [] };
  }

  // ---------------------------------------------------------------- estimate & preview

  async estimate(input: z.infer<typeof estimateInput>): Promise<Estimate> {
    const r = await this.audience.resolve(input.audience);
    const b = await this.audience.breakdown(r.idsSql);
    const byVariable: Estimate['emptyVariables']['byVariable'] = [];
    let emptyCustomers = 0;
    const t = input.templateId ? await this.template(input.templateId) : null;
    if (t && b.eligible > 0) {
      const specs = input.variables.filter((v) => CUSTOMER_FIELD[v.source] && !v.fallback?.trim());
      const conds: Prisma.Sql[] = [];
      for (const s of specs) {
        const col = Prisma.raw(`c."${CUSTOMER_FIELD[s.source]}"`);
        const cond = sql`coalesce(trim(${col}), '') = ''`;
        conds.push(cond);
        const [row] = await this.prisma.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM (${this.audience.eligibilitySql(r.idsSql)}) e JOIN customers c ON c.id = e.id WHERE e.reason = 'ELIGIBLE' AND ${cond}`;
        byVariable.push({ placeholder: s.target === 'button' ? `button ${(s.buttonIndex ?? 0) + 1}` : `{{${s.index}}}`, source: SOURCE_LABELS[s.source], customers: row?.n ?? 0 });
      }
      if (conds.length) {
        const [row] = await this.prisma.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM (${this.audience.eligibilitySql(r.idsSql)}) e JOIN customers c ON c.id = e.id WHERE e.reason = 'ELIGIBLE' AND (${Prisma.join(conds, ' OR ')})`;
        emptyCustomers = row?.n ?? 0;
      }
    }
    return {
      selected: r.selected,
      uniqueCustomers: r.uniqueCustomers,
      overlapRemoved: Math.max(0, r.selected - r.uniqueCustomers),
      duplicateMobiles: b.duplicateMobiles,
      optedOut: b.optedOut,
      suppressed: b.suppressed,
      unverified: b.unverified,
      notGiven: b.notGiven,
      invalidMobile: b.invalidMobile,
      eligible: b.eligible,
      unknownMobiles: r.unknownMobiles,
      sources: r.sources,
      label: r.label,
      calendarEntryIds: r.calendarEntryIds,
      emptyVariables: { customers: emptyCustomers, byVariable },
      estimatedAt: new Date().toISOString(),
    };
  }

  /** Renders the message for one customer (or with fallbacks when none is given). */
  async preview(input: z.infer<typeof previewInput>) {
    const t = (await this.template(input.templateId))!;
    let customer: { id: string; fullName: string; district: string | null; state: string | null; city: string | null; mobile: string | null } | null = null;
    if (input.customerId) {
      customer = await this.prisma.customer.findUnique({ where: { id: input.customerId }, select: { id: true, fullName: true, district: true, state: true, city: true, mobile: true } });
      if (!customer) throw new NotFoundException('Customer not found');
    } else if (input.audience) {
      const r = await this.audience.resolve(input.audience);
      const [first] = await this.prisma.$queryRaw<{ id: string }[]>`
        SELECT e.id FROM (${this.audience.eligibilitySql(r.idsSql)}) e WHERE e.reason = 'ELIGIBLE' LIMIT 1`;
      if (first) customer = await this.prisma.customer.findUnique({ where: { id: first.id }, select: { id: true, fullName: true, district: true, state: true, city: true, mobile: true } });
    }
    const v = renderVariables(input.variables, customer, t.variableCount);
    const buttons = ((t.buttons as { type: string; text: string; url?: string; dynamicUrl?: boolean }[]) ?? []).map((b, i) => {
      const dyn = v.buttons.find((x) => x.index === i);
      return { ...b, resolvedUrl: b.url && b.dynamicUrl && dyn?.text ? b.url.replace(/\{\{\d+\}\}/, dyn.text) : (b.url ?? null) };
    });
    return {
      template: { id: t.id, name: t.name, language: t.language, category: t.category, status: t.status, headerType: t.headerType },
      customer: customer ? { id: customer.id, name: customer.fullName, mobile: formatMobile(customer.mobile) } : null,
      body: renderBody(t.bodyText, v.body),
      bodyValues: v.body,
      buttons,
      emptyVariables: v.empty,
      problems: mappingProblems(input.variables, this.templateShape(t)),
      footer: 'Reply STOP to stop promotions',
    };
  }

  async campaignPreview(id: string, customerId?: string) {
    const c = await this.find(id);
    if (!c.templateId) throw new BadRequestException({ message: 'Choose a template first.', code: 'NO_TEMPLATE' });
    return this.preview({ templateId: c.templateId, variables: this.variables(c), customerId: customerId ?? null, audience: audienceSchema.parse(c.audience ?? {}) });
  }

  async uploadMedia(actor: Actor, file: { filename: string; mimetype: string; buffer: Buffer }) {
    const rule = MEDIA_RULES[file.mimetype];
    if (!rule) throw new BadRequestException({ message: 'Use a JPG or PNG image, an MP4 or 3GP video, or a PDF.', code: 'UNSUPPORTED_MEDIA' });
    if (file.buffer.length > rule.max) throw new BadRequestException({ message: `This file is larger than the ${Math.round(rule.max / 1024 / 1024)} MB WhatsApp limit for ${rule.header.toLowerCase()}s.`, code: 'FILE_TOO_LARGE' });
    const key = this.storage.newKey('campaign-media', file.filename || 'media');
    await this.storage.put(key, file.buffer);
    await this.audit.log(actor, { action: 'Campaign media uploaded', module: 'Campaigns', recordType: 'File', recordLabel: file.filename, details: `${file.mimetype} · ${Math.round(file.buffer.length / 1024)} KB` });
    return { key, name: file.filename, mime: file.mimetype, size: file.buffer.length, headerType: rule.header };
  }

  async media(id: string) {
    const c = await this.find(id);
    if (!c.headerMediaUrl || !(await this.storage.exists(c.headerMediaUrl))) throw new NotFoundException('This campaign has no media');
    const ext = c.headerMediaUrl.split('.').pop()?.toLowerCase() ?? '';
    const mime = ext === 'png' ? 'image/png' : ext === 'mp4' ? 'video/mp4' : ext === '3gp' ? 'video/3gpp' : ext === 'pdf' ? 'application/pdf' : 'image/jpeg';
    return { stream: this.storage.stream(c.headerMediaUrl), mime, name: c.headerMediaName ?? 'media' };
  }

  // ---------------------------------------------------------------- CRUD

  async list(q: z.infer<typeof campaignsQuery>) {
    const where: Prisma.CampaignWhereInput = {};
    if (q.q) where.OR = [{ name: { contains: q.q, mode: 'insensitive' } }, { templateName: { contains: q.q, mode: 'insensitive' } }, { audienceLabel: { contains: q.q, mode: 'insensitive' } }];
    if (q.status) where.status = { in: q.status.split(',').map((s) => s.trim().toUpperCase()) as CampaignStatus[] };
    if (q.from || q.to) where.createdAt = { ...(q.from ? { gte: new Date(`${q.from}T00:00:00+05:30`) } : {}), ...(q.to ? { lte: new Date(`${q.to}T23:59:59.999+05:30`) } : {}) };
    const now = new Date();
    const ist = new Date(now.getTime() + 5.5 * 3600e3);
    const monthStart = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - 5.5 * 3600e3);
    const [rows, total, statusCounts, monthCounts] = await Promise.all([
      this.prisma.campaign.findMany({ where, orderBy: { updatedAt: 'desc' }, ...skipTake(q.page, q.pageSize) }),
      this.prisma.campaign.count({ where }),
      this.prisma.campaign.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.campaignRecipient.groupBy({ by: ['status'], where: { campaign: { startedAt: { gte: monthStart } } }, _count: { _all: true } }),
    ]);
    const perCampaign = rows.length
      ? await this.prisma.campaignRecipient.groupBy({ by: ['campaignId', 'status'], where: { campaignId: { in: rows.map((r) => r.id) } }, _count: { _all: true } })
      : [];
    const counts: Record<string, number> = {};
    for (const s of statusCounts) counts[s.status] = s._count._all;
    const monthFunnel = funnel(Object.fromEntries(monthCounts.map((m) => [m.status, m._count._all])));
    return {
      ...paged(
        rows.map((c) => {
          const f = funnel(Object.fromEntries(perCampaign.filter((p) => p.campaignId === c.id).map((p) => [p.status, p._count._all])));
          const est = (c.estimate ?? {}) as Partial<Estimate>;
          return {
            id: c.id,
            name: c.name,
            status: c.status,
            statusLabel: STATUS_LABELS[c.status as CampaignStatus],
            templateName: c.templateName,
            audienceLabel: c.audienceLabel ?? 'Not chosen yet',
            eligible: est.eligible ?? null,
            sendMode: c.sendMode,
            scheduledAt: c.scheduledAt,
            startedAt: c.startedAt,
            completedAt: c.completedAt,
            createdByName: c.createdByName,
            approvedByName: c.approvedByName,
            updatedAt: c.updatedAt,
            results: f.total ? { recipients: f.total, sent: f.sent, delivered: f.delivered, read: f.read, failed: f.failed + f.rejected, deliveryRate: f.deliveryRate, readRate: f.readRate } : null,
          };
        }),
        total,
        q.page,
        q.pageSize,
      ),
      counts,
      thisMonth: {
        campaignsSent: await this.prisma.campaign.count({ where: { startedAt: { gte: monthStart } } }),
        messagesSent: monthFunnel.sent,
        delivered: monthFunnel.delivered,
        read: monthFunnel.read,
        failed: monthFunnel.failed + monthFunnel.rejected,
        deliveryRate: monthFunnel.deliveryRate,
        readRate: monthFunnel.readRate,
        /** Opt-outs recorded this month from any source (WhatsApp STOP replies, staff, imports). */
        optOuts: await this.prisma.consentRecord.count({ where: { status: 'OPTED_OUT', recordedAt: { gte: monthStart } } }),
      },
      pendingApproval: counts.PENDING_APPROVAL ?? 0,
    };
  }

  async get(id: string) {
    const c = await this.find(id);
    const [template, events, statusCounts, retryable, optedOutAfter] = await Promise.all([
      c.templateId ? this.prisma.waTemplate.findUnique({ where: { id: c.templateId } }) : null,
      this.prisma.campaignEvent.findMany({ where: { campaignId: id }, orderBy: { at: 'desc' }, take: 200 }),
      this.prisma.campaignRecipient.groupBy({ by: ['status'], where: { campaignId: id }, _count: { _all: true } }),
      this.prisma.campaignRecipient.count({ where: { campaignId: id, status: 'FAILED', retryable: true } }),
      c.startedAt
        ? this.prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM campaign_recipients r JOIN customers cu ON cu.id = r."customerId" WHERE r."campaignId" = ${id}::uuid AND cu."optedOutAt" >= ${c.startedAt}`
        : Promise.resolve([{ n: 0 }]),
    ]);
    const failureReasons = await this.prisma.campaignRecipient.groupBy({ by: ['failureReason'], where: { campaignId: id, status: { in: ['FAILED', 'REJECTED'] } }, _count: { _all: true }, orderBy: { _count: { failureReason: 'desc' } }, take: 10 });
    const specs = this.variables(c);
    const actions = (['edit', 'test', 'submit', 'approve', 'reject', 'pause', 'resume', 'cancel', 'retry', 'delete'] as CampaignAction[]).filter((a) => canDo(c.status, a));
    return {
      ...c,
      statusLabel: STATUS_LABELS[c.status as CampaignStatus],
      template,
      variableMapping: specs,
      mappingProblems: template ? mappingProblems(specs, this.templateShape(template)) : ['Choose a template first.'],
      funnel: { ...funnel(Object.fromEntries(statusCounts.map((s) => [s.status, s._count._all]))), optedOutAfterSend: optedOutAfter[0]?.n ?? 0 },
      failureReasons: failureReasons.map((f) => ({ reason: f.failureReason ?? 'Unknown', count: f._count._all })),
      retryableFailed: retryable,
      events,
      allowedActions: actions,
      mediaUrl: c.headerMediaUrl ? `/api/v1/campaigns/${c.id}/media` : null,
    };
  }

  private async draftData(input: Partial<CampaignInput>, existing?: Campaign) {
    const data: Prisma.CampaignUncheckedUpdateInput = {};
    if (input.name !== undefined) data.name = input.name;
    if (input.templateId !== undefined) {
      const t = await this.template(input.templateId);
      data.templateId = t?.id ?? null;
      data.templateName = t?.name ?? null;
      data.language = t?.language ?? null;
    }
    if (input.headerMediaKey !== undefined) {
      if (input.headerMediaKey && (!input.headerMediaKey.startsWith('campaign-media/') || !(await this.storage.exists(input.headerMediaKey)))) {
        throw new BadRequestException({ message: 'Upload the media file again.', code: 'MEDIA_NOT_FOUND' });
      }
      data.headerMediaUrl = input.headerMediaKey;
      data.headerMediaName = input.headerMediaKey ? (input.headerMediaName ?? input.headerMediaKey.split('/').pop() ?? null) : null;
      // a new file must be uploaded to the provider again
      const cl = { ...((existing?.checklist ?? {}) as Record<string, unknown>) };
      delete cl.providerMediaId;
      data.checklist = cl as Prisma.InputJsonValue;
    }
    if (input.variables !== undefined) data.variables = input.variables as unknown as Prisma.InputJsonValue;
    if (input.audience !== undefined) {
      const r = await this.audience.resolve(input.audience);
      data.audience = input.audience as unknown as Prisma.InputJsonValue;
      data.audienceLabel = r.label;
    }
    if (input.sendMode !== undefined) data.sendMode = input.sendMode;
    if (input.scheduledAt !== undefined) data.scheduledAt = input.scheduledAt ? new Date(input.scheduledAt) : null;
    if (input.sendMode === 'NOW') data.scheduledAt = null;
    if (input.checklist) data.checklist = { ...((data.checklist ?? existing?.checklist ?? {}) as Record<string, unknown>), ...input.checklist } as Prisma.InputJsonValue;
    return data;
  }

  async create(actor: Actor, input: CampaignInput) {
    const data = await this.draftData(input);
    const c = await this.prisma.campaign.create({
      data: { ...(data as Prisma.CampaignUncheckedCreateInput), name: input.name, status: 'DRAFT', createdById: actor.id, createdByName: actor.name, audienceLabel: (data.audienceLabel as string | undefined) ?? 'Not chosen yet' },
    });
    await this.event(c.id, 'CREATED', 'Draft created', actor.name);
    await this.log(actor, c, 'Campaign created');
    return this.get(c.id);
  }

  async update(actor: Actor, id: string, input: Partial<CampaignInput>) {
    const c = await this.find(id);
    this.assert(c, 'edit');
    const data = await this.draftData(input, c);
    if (c.status === 'REJECTED') data.status = 'DRAFT';
    await this.prisma.campaign.update({ where: { id }, data });
    if (c.status === 'REJECTED') await this.event(id, 'EDITED', 'Edited after rejection; back to draft', actor.name);
    return this.get(id);
  }

  async remove(actor: Actor, id: string) {
    const c = await this.find(id);
    this.assert(c, 'delete');
    if (await this.prisma.campaignRecipient.count({ where: { campaignId: id } })) throw new ConflictException({ message: 'Campaigns that have sent messages are kept for reporting.', code: 'HAS_RECIPIENTS' });
    await this.prisma.campaign.delete({ where: { id } });
    await this.log(actor, c, 'Campaign deleted');
    return { ok: true };
  }

  async duplicate(actor: Actor, id: string) {
    const c = await this.find(id);
    const copy = await this.prisma.campaign.create({
      data: {
        name: `Copy of ${c.name}`.slice(0, 200),
        status: 'DRAFT',
        templateId: c.templateId,
        templateName: c.templateName,
        language: c.language,
        headerMediaUrl: c.headerMediaUrl,
        headerMediaName: c.headerMediaName,
        variables: c.variables as Prisma.InputJsonValue,
        audience: c.audience as Prisma.InputJsonValue,
        audienceLabel: c.audienceLabel,
        sendMode: 'NOW',
        createdById: actor.id,
        createdByName: actor.name,
      },
    });
    await this.event(copy.id, 'CREATED', `Copied from "${c.name}"`, actor.name);
    await this.log(actor, copy, 'Campaign duplicated', `From ${c.name}`);
    return this.get(copy.id);
  }

  async recipients(id: string, q: z.infer<typeof recipientsQuery>) {
    await this.find(id);
    const where: Prisma.CampaignRecipientWhereInput = { campaignId: id };
    if (q.status) where.status = { in: q.status.split(',').map((s) => s.trim().toUpperCase()) };
    if (q.q) {
      const digits = q.q.replace(/\D/g, '');
      where.OR = [{ name: { contains: q.q, mode: 'insensitive' } }, ...(digits ? [{ mobile: { contains: digits } }] : [])];
    }
    const [rows, total] = await Promise.all([
      this.prisma.campaignRecipient.findMany({ where, orderBy: [{ lastUpdateAt: 'desc' }], ...skipTake(q.page, q.pageSize), include: { customer: { select: { code: true } } } }),
      this.prisma.campaignRecipient.count({ where }),
    ]);
    return paged(
      rows.map((r) => ({ id: r.id, customerId: r.customerId, customerCode: r.customer?.code ?? null, name: r.name, mobile: formatMobile(r.mobile), status: r.status, failureReason: r.failureReason, retryable: r.retryable, attempts: r.attempts, lastUpdateAt: r.lastUpdateAt })),
      total,
      q.page,
      q.pageSize,
    );
  }

  // ---------------------------------------------------------------- test

  async sendTest(actor: Actor, id: string, customerId: string) {
    const c = await this.find(id);
    this.assert(c, 'test');
    const t = await this.template(c.templateId);
    if (!t) throw new BadRequestException({ message: 'Choose a template first.', code: 'NO_TEMPLATE' });
    const specs = this.variables(c);
    const problems = mappingProblems(specs, this.templateShape(t));
    if (problems.length) throw new BadRequestException({ message: problems[0], code: 'VARIABLES_INCOMPLETE', problems });
    const cust = await this.prisma.customer.findUnique({ where: { id: customerId } });
    if (!cust || cust.status !== 'ACTIVE') throw new BadRequestException({ message: 'Choose an active customer for the test.', code: 'INVALID_TEST_RECIPIENT' });
    if (!cust.mobile || !cust.mobileValid) throw new BadRequestException({ message: `${cust.fullName} has no valid mobile number.`, code: 'INVALID_TEST_RECIPIENT' });
    if (cust.consentStatus !== 'OPTED_IN') throw new BadRequestException({ message: `${cust.fullName} has not opted in to WhatsApp messages. Test messages go only to opted-in customers.`, code: 'INVALID_TEST_RECIPIENT' });
    if (await this.prisma.suppression.findUnique({ where: { mobile: cust.mobile } })) throw new BadRequestException({ message: `${formatMobile(cust.mobile)} is suppressed.`, code: 'INVALID_TEST_RECIPIENT' });

    let provider;
    try {
      provider = await this.wa.provider();
    } catch (e) {
      throw new BadRequestException({ message: `${(e as Error).message} The test message was not sent.`, code: 'PROVIDER_NOT_CONNECTED' });
    }
    const v = renderVariables(specs, cust, t.variableCount);
    try {
      const header = await this.dispatch.headerFor(c, t, provider);
      const { messageId } = await provider.sendTemplate({ to: cust.mobile, templateName: t.name, language: t.language, header, bodyParams: v.body, buttonParams: v.buttons });
      await this.prisma.campaign.update({
        where: { id },
        data: { lastTestAt: new Date(), lastTestTo: cust.mobile, lastTestStatus: 'SUBMITTED', checklist: { ...((c.checklist ?? {}) as Record<string, unknown>), testMessageId: messageId } as Prisma.InputJsonValue },
      });
      await this.event(id, 'TEST_SENT', `Test message sent to ${cust.fullName} (${formatMobile(cust.mobile)})`, actor.name);
      await this.log(actor, c, 'Test message sent', `${cust.fullName} ${formatMobile(cust.mobile)}`);
      return { ok: true, messageId, status: 'SUBMITTED', to: formatMobile(cust.mobile) };
    } catch (e) {
      if (e instanceof ProviderNotConnectedError) throw new BadRequestException({ message: e.message, code: 'PROVIDER_NOT_CONNECTED' });
      const reason = e instanceof ProviderError ? (e.code ? classifyProviderError(e.code, e.message).reason : e.message) : (e as Error).message;
      await this.prisma.campaign.update({ where: { id }, data: { lastTestAt: new Date(), lastTestTo: cust.mobile, lastTestStatus: `FAILED: ${reason}` } });
      await this.event(id, 'TEST_FAILED', `Test to ${formatMobile(cust.mobile)} failed: ${reason}`, actor.name);
      throw new BadRequestException({ message: `The test message failed: ${reason}`, code: 'PROVIDER_ERROR' });
    }
  }

  // ---------------------------------------------------------------- readiness

  /** Every pre-send check, recomputed from current data. */
  async checks(c: Campaign, est?: Estimate): Promise<{ checks: Check[]; estimate: Estimate | null }> {
    const out: Check[] = [];
    const t = c.templateId ? await this.prisma.waTemplate.findUnique({ where: { id: c.templateId } }) : null;
    if (!t) out.push({ key: 'template', label: 'Template', state: 'fail', detail: 'Choose an approved WhatsApp template.' });
    else if (t.status !== 'APPROVED') out.push({ key: 'template', label: 'Template', state: 'fail', detail: `Template "${t.name}" is ${t.status.toLowerCase()} at the provider.` });
    else if (t.category !== 'MARKETING' && t.category !== 'UTILITY') out.push({ key: 'template', label: 'Template', state: 'fail', detail: `${t.category} templates cannot be used for campaigns.` });
    else out.push({ key: 'template', label: 'Template', state: 'ok', detail: `${t.name} (${t.language}) · ${t.category.toLowerCase()} · approved` });

    if (t) {
      const problems = mappingProblems(this.variables(c), this.templateShape(t));
      out.push({ key: 'variables', label: 'Variables', state: problems.length ? 'fail' : 'ok', detail: problems.length ? problems.join(' ') : 'All variables mapped.' });
      if (t.headerType && t.headerType !== 'TEXT') {
        out.push({ key: 'media', label: 'Header media', state: c.headerMediaUrl ? 'ok' : 'fail', detail: c.headerMediaUrl ? (c.headerMediaName ?? 'Uploaded') : `This template needs a header ${t.headerType.toLowerCase()}.` });
      }
    }

    const audience = audienceSchema.parse(c.audience ?? {});
    const hasAudience = audience.listIds.length + audience.segmentIds.length + audience.customerIds.length + audience.mobiles.length > 0 || Boolean(audience.rules?.groups.some((g) => g.conditions.length));
    let estimate: Estimate | null = est ?? null;
    if (!hasAudience) out.push({ key: 'audience', label: 'Audience', state: 'fail', detail: 'Choose at least one audience before continuing.' });
    else {
      estimate ??= await this.estimate({ audience, templateId: c.templateId, variables: this.variables(c) });
      const excluded = estimate.uniqueCustomers - estimate.eligible;
      out.push({
        key: 'audience',
        label: 'Audience',
        state: estimate.eligible > 0 ? 'ok' : 'fail',
        detail: estimate.eligible > 0 ? `${estimate.eligible} eligible · ${excluded} excluded (opted out, unverified, no consent, suppressed, invalid or duplicate mobiles)` : 'Nothing to send: nobody in this audience can receive WhatsApp messages.',
      });
      if (estimate.emptyVariables.customers > 0) out.push({ key: 'empty_variables', label: 'Empty variables', state: 'warn', detail: `${estimate.emptyVariables.customers} recipients have no value for a variable and no fallback is set.` });
      const ids = estimate.calendarEntryIds;
      if (ids.length) {
        const entries = await this.prisma.cropCalendarEntry.findMany({ where: { id: { in: ids } } });
        const pending = entries.filter((e) => e.approvalStatus !== 'APPROVED');
        out.push({ key: 'calendar', label: 'Crop calendar', state: pending.length ? 'fail' : 'ok', detail: pending.length ? `Crop calendar entries awaiting approval: ${pending.map((p) => `${p.state} ${p.crop}`).join(', ')}.` : 'Linked crop calendar entries are approved.' });
      }
    }
    const cl = (c.checklist ?? {}) as Record<string, unknown>;
    out.push({ key: 'consent', label: 'Consent confirmation', state: cl.consentConfirmed ? 'ok' : 'fail', detail: cl.consentConfirmed ? 'Creator confirmed consent for this audience.' : 'Confirm that everyone in the audience agreed to receive WhatsApp messages.' });
    const ts = c.lastTestStatus ?? '';
    out.push({
      key: 'test',
      label: 'Test message',
      state: ts === 'DELIVERED' || ts === 'READ' ? 'ok' : 'warn',
      detail: !ts ? 'No test message sent yet.' : ts.startsWith('FAILED') ? `Last test ${ts.toLowerCase()}` : ts === 'DELIVERED' || ts === 'READ' ? `Test ${ts.toLowerCase()} on ${formatMobile(c.lastTestTo)}.` : `Test sent to ${formatMobile(c.lastTestTo)}; delivery not confirmed yet.`,
    });
    if (c.sendMode === 'SCHEDULED') {
      const ok = c.scheduledAt && c.scheduledAt.getTime() > Date.now();
      out.push({ key: 'schedule', label: 'Schedule', state: ok ? 'ok' : 'fail', detail: ok ? `Sends ${c.scheduledAt!.toISOString()}` : 'Choose a send time in the future.' });
    }
    const st = await this.wa.status();
    out.push({ key: 'provider', label: 'WhatsApp provider', state: st.connected ? 'ok' : 'warn', detail: st.connected ? `${st.displayNumber ?? 'Connected'} · quality ${st.qualityRating ?? 'n/a'}` : `${(st.error ?? 'Not connected').replace(/\.$/, '')}. Sending will fail until the provider is connected.` });
    if (estimate) {
      const tier = tierCheck(estimate.eligible, st.dailyLimit);
      if (tier !== 'unknown') out.push({ key: 'tier', label: 'Daily messaging limit', state: tier, detail: `${estimate.eligible} recipients · limit ${st.dailyLimit} per 24 hours (${st.messagingLimit}).` });
    }
    return { checks: out, estimate };
  }

  async readiness(id: string) {
    const c = await this.find(id);
    const r = await this.checks(c);
    return { ...r, ready: !r.checks.some((x) => x.state === 'fail') };
  }

  async submit(actor: Actor, id: string, input: z.infer<typeof submitInput>) {
    const c0 = await this.find(id);
    this.assert(c0, 'submit');
    const checklist = { ...((c0.checklist ?? {}) as Record<string, unknown>), consentConfirmed: input.consentConfirmed, contentReviewed: input.contentReviewed };
    const c = await this.prisma.campaign.update({ where: { id }, data: { checklist: checklist as Prisma.InputJsonValue } });
    const { checks, estimate } = await this.checks(c);
    const fails = checks.filter((x) => x.state === 'fail');
    if (fails.length) throw new BadRequestException({ message: fails[0]!.detail, code: 'NOT_READY', problems: fails });
    await this.prisma.campaign.update({ where: { id }, data: { status: 'PENDING_APPROVAL', submittedAt: new Date(), rejectionReason: null, rejectedByName: null, estimate: estimate as unknown as Prisma.InputJsonValue, audienceLabel: estimate?.label ?? c.audienceLabel } });
    await this.event(id, 'SUBMITTED', `Sent for approval · ${estimate?.eligible ?? 0} eligible recipients`, actor.name);
    await this.log(actor, c, 'Campaign sent for approval', `${estimate?.eligible ?? 0} eligible`);
    return this.get(id);
  }

  async approvals() {
    const rows = await this.prisma.campaign.findMany({ where: { status: 'PENDING_APPROVAL' }, orderBy: { submittedAt: 'asc' } });
    const items = [];
    for (const c of rows) {
      const { checks, estimate } = await this.checks(c);
      items.push({
        id: c.id,
        name: c.name,
        templateName: c.templateName,
        audienceLabel: c.audienceLabel,
        eligible: estimate?.eligible ?? 0,
        sendMode: c.sendMode,
        scheduledAt: c.scheduledAt,
        submittedAt: c.submittedAt,
        createdByName: c.createdByName,
        checks,
        blocking: checks.filter((x) => x.state === 'fail').length,
        warnings: checks.filter((x) => x.state === 'warn').length,
      });
    }
    return { items, total: items.length };
  }

  async approvalsCount() {
    return { count: await this.prisma.campaign.count({ where: { status: 'PENDING_APPROVAL' } }) };
  }

  async approve(actor: Actor, id: string, input: z.infer<typeof approveInput>) {
    let c = await this.find(id);
    this.assert(c, 'approve');
    // A new time given at approval is only saved if the approval succeeds.
    if (input.scheduledAt !== undefined) c = { ...c, ...(input.scheduledAt ? { sendMode: 'SCHEDULED', scheduledAt: new Date(input.scheduledAt) } : { sendMode: 'NOW', scheduledAt: null }) };
    const { checks, estimate } = await this.checks(c);
    const fails = checks.filter((x) => x.state === 'fail');
    if (fails.length) throw new BadRequestException({ message: fails[0]!.detail, code: 'NOT_READY', problems: fails });
    const scheduled = c.sendMode === 'SCHEDULED' && c.scheduledAt;
    const updated = await this.prisma.campaign.updateMany({
      where: { id, status: 'PENDING_APPROVAL' },
      data: { status: scheduled ? 'SCHEDULED' : 'APPROVED', sendMode: c.sendMode, scheduledAt: c.scheduledAt, approvedById: actor.id, approvedByName: actor.name, approvedAt: new Date(), estimate: estimate as unknown as Prisma.InputJsonValue },
    });
    if (!updated.count) throw new ConflictException({ message: 'This campaign was changed by someone else. Reload and try again.', code: 'INVALID_STATUS' });
    const warn = checks.filter((x) => x.state === 'warn').map((x) => x.label);
    const detail = `${scheduled ? `Scheduled for ${c.scheduledAt!.toISOString()}` : 'Sending now'} · ${estimate?.eligible ?? 0} eligible${warn.length ? ` · approved with warnings: ${warn.join(', ')}` : ''}${input.note ? ` · ${input.note}` : ''}`;
    await this.event(id, 'APPROVED', detail, actor.name);
    await this.log(actor, c, scheduled ? 'Campaign approved and scheduled' : 'Campaign approved', detail);
    await this.dispatch.enqueue(id, scheduled ? c.scheduledAt!.getTime() - Date.now() : 0);
    return this.get(id);
  }

  async reject(actor: Actor, id: string, reason: string) {
    const c = await this.find(id);
    this.assert(c, 'reject');
    await this.prisma.campaign.update({ where: { id }, data: { status: 'REJECTED', rejectedByName: actor.name, rejectionReason: reason } });
    await this.event(id, 'REJECTED', reason, actor.name);
    await this.log(actor, c, 'Campaign rejected', reason);
    return this.get(id);
  }

  async pause(actor: Actor, id: string, reason?: string) {
    const c = await this.find(id);
    this.assert(c, 'pause');
    await this.prisma.campaign.update({ where: { id }, data: { status: 'PAUSED' } });
    await this.event(id, 'PAUSED', reason ?? null, actor.name);
    await this.log(actor, c, 'Campaign paused', reason);
    return this.get(id);
  }

  async resume(actor: Actor, id: string) {
    const c = await this.find(id);
    this.assert(c, 'resume');
    let status: 'SENDING' | 'SCHEDULED' | 'APPROVED';
    if (c.startedAt) status = 'SENDING';
    else if (c.sendMode === 'SCHEDULED' && c.scheduledAt && c.scheduledAt.getTime() > Date.now()) status = 'SCHEDULED';
    else status = 'APPROVED';
    await this.prisma.campaign.update({ where: { id }, data: { status } });
    await this.event(id, 'RESUMED', status === 'SCHEDULED' ? `Back to scheduled (${c.scheduledAt!.toISOString()})` : 'Sending resumed', actor.name);
    await this.log(actor, c, 'Campaign resumed');
    await this.dispatch.enqueue(id, status === 'SCHEDULED' ? c.scheduledAt!.getTime() - Date.now() : 0);
    return this.get(id);
  }

  async cancel(actor: Actor, id: string, reason?: string) {
    const c = await this.find(id);
    this.assert(c, 'cancel');
    const n = await this.prisma.$transaction(async (tx) => {
      await tx.campaign.update({ where: { id }, data: { status: 'CANCELLED', completedAt: c.startedAt ? new Date() : null } });
      const r = await tx.campaignRecipient.updateMany({ where: { campaignId: id, status: 'QUEUED' }, data: { status: 'CANCELLED', failureReason: 'Campaign cancelled', lastUpdateAt: new Date() } });
      await this.event(id, 'CANCELLED', `${reason ?? 'Cancelled'}${r.count ? ` · ${r.count} queued messages not sent` : ''}`, actor.name, tx);
      return r.count;
    });
    await this.log(actor, c, 'Campaign cancelled', `${reason ?? ''}${n ? ` · ${n} queued messages not sent` : ''}`.replace(/^ · /, ''));
    return this.get(id);
  }

  async retryFailed(actor: Actor, id: string) {
    const c = await this.find(id);
    this.assert(c, 'retry');
    const n = await this.dispatch.requeueRetryable(id, actor.name);
    if (!n) throw new BadRequestException({ message: 'No failed messages can be retried. Permanent failures (for example numbers not on WhatsApp) and messages that reached the retry limit are not retried.', code: 'NOTHING_TO_RETRY' });
    await this.log(actor, c, 'Failed messages retried', `${n} messages`);
    return this.get(id);
  }
}
