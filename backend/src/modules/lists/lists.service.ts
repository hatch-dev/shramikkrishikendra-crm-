import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ExportsService } from '../exports/exports.service.js';
import { QUEUES, QueueService } from '../../queue/queue.service.js';
import { AudienceService, ELIGIBILITY_REASONS, REASON_LABELS, type EligibilityReason } from '../segments/audience.service.js';
import { rulesSchema, summariseRules } from '../segments/rules.js';
import { paged, skipTake } from '../../common/pagination.js';
import { formatMobile } from '../../common/normalise.js';
import type { Actor } from '../../common/actor.js';
import { Prisma } from '../../generated/prisma/client.js';

const sql = Prisma.sql;

export const ACTIVE_CAMPAIGN_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SCHEDULED', 'SENDING', 'PAUSED'] as const;

export const listCreate = z
  .object({
    name: z.string().trim().min(1, 'Enter a list name').max(200),
    type: z.enum(['STATIC', 'DYNAMIC']),
    segmentId: z.string().uuid().optional().nullable(),
    rules: rulesSchema.optional().nullable(),
    customerIds: z.array(z.string().uuid()).max(100000).optional(),
    sourceLabel: z.string().trim().max(200).optional().nullable(),
  })
  .superRefine((v, ctx) => {
    if (v.type === 'DYNAMIC' && !v.segmentId && !v.rules) ctx.addIssue({ code: 'custom', path: ['segmentId'], message: 'A dynamic list needs a saved segment or rules' });
  });
export type ListCreate = z.infer<typeof listCreate>;

export const listUpdate = z.object({
  name: z.string().trim().min(1, 'Enter a list name').max(200).optional(),
  segmentId: z.string().uuid().optional().nullable(),
  rules: rulesSchema.optional().nullable(),
});

export const membersQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
  q: z.string().trim().optional(),
  eligibility: z.enum(['all', 'eligible', 'excluded', ...ELIGIBILITY_REASONS]).default('all'),
});

/**
 * Static and dynamic lists (M6). Static lists keep their members; dynamic lists re-run their
 * rules on refresh (daily 06:00 and on demand) and again when a campaign is sent.
 */
@Injectable()
export class ListsService implements OnModuleInit {
  private readonly logger = new Logger('Lists');

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly audience: AudienceService,
    private readonly exportsService: ExportsService,
    private readonly queue: QueueService,
  ) {}

  onModuleInit() {
    this.queue.register(QUEUES.LIST_REFRESH, 'refresh-all', () => this.refreshAllDynamic());
    this.queue.register(QUEUES.LIST_REFRESH, 'refresh', (d: { listId: string }) => this.refresh(d.listId, null));
    this.queue.schedule('dynamic-list-refresh', QUEUES.LIST_REFRESH, 'refresh-all', '0 6 * * *');
    this.exportsService.registerSource('LIST', async (params) => {
      const listId = String(params.listId);
      const list = await this.prisma.list.findUnique({ where: { id: listId } });
      if (!list) throw new Error('List not found');
      const rows = await this.prisma.$queryRaw<{ code: string; fullName: string; mobile: string | null; email: string | null; city: string | null; district: string | null; state: string | null; pincode: string | null; orderCount: number; totalSpend: Prisma.Decimal; consentStatus: string; reason: EligibilityReason }[]>`
        SELECT c.code, c."fullName", c.mobile, c.email, c.city, c.district, c.state, c.pincode, c."orderCount", c."totalSpend", c."consentStatus"::text AS "consentStatus", e.reason
        FROM (${this.audience.eligibilitySql(this.membersIdsSql(listId))}) e JOIN customers c ON c.id = e.id ORDER BY c."fullName"`;
      return [
        {
          name: list.name.slice(0, 31),
          columns: [
            { key: 'code', header: 'Customer ID' },
            { key: 'fullName', header: 'Name', width: 24 },
            { key: 'mobile', header: 'Mobile', width: 16 },
            { key: 'email', header: 'Email', width: 26 },
            { key: 'city', header: 'City / village' },
            { key: 'district', header: 'District' },
            { key: 'state', header: 'State' },
            { key: 'pincode', header: 'PIN code' },
            { key: 'orders', header: 'Orders' },
            { key: 'totalSpend', header: 'Total spend (₹)' },
            { key: 'consent', header: 'Consent' },
            { key: 'eligibility', header: 'Campaign eligibility' },
            { key: 'reason', header: 'Reason' },
          ],
          rows: rows.map((r) => ({
            ...r,
            orders: r.orderCount,
            totalSpend: Number(r.totalSpend),
            consent: r.consentStatus,
            eligibility: r.reason === 'ELIGIBLE' ? 'Eligible' : 'Excluded',
            reason: r.reason === 'ELIGIBLE' ? '' : REASON_LABELS[r.reason],
          })),
        },
      ];
    });
  }

  /** Materialised members of a list (active customers only). */
  membersIdsSql(listId: string) {
    return sql`SELECT lm."customerId" AS id FROM list_members lm JOIN customers c ON c.id = lm."customerId" WHERE lm."listId" = ${listId}::uuid AND c.status = 'ACTIVE'`;
  }

  async rulesFor(list: { segmentId: string | null; rules: unknown }) {
    if (list.segmentId) {
      const seg = await this.prisma.segment.findUnique({ where: { id: list.segmentId } });
      if (!seg) throw new BadRequestException('The segment behind this list was deleted.');
      return seg.rules;
    }
    return list.rules;
  }

  async list(q: { q?: string; type?: 'STATIC' | 'DYNAMIC'; ownerId?: string; page: number; pageSize: number }) {
    const where: Prisma.ListWhereInput = {};
    if (q.q) where.name = { contains: q.q, mode: 'insensitive' };
    if (q.type) where.type = q.type;
    if (q.ownerId) where.ownerId = q.ownerId;
    const [items, total, counts, owners] = await Promise.all([
      this.prisma.list.findMany({ where, orderBy: { updatedAt: 'desc' }, include: { segment: { select: { id: true, name: true } } }, ...skipTake(q.page, q.pageSize) }),
      this.prisma.list.count({ where }),
      this.prisma.list.groupBy({ by: ['type'], _count: true }),
      this.prisma.list.findMany({ distinct: ['ownerId'], select: { ownerId: true, ownerName: true } }),
    ]);
    const c = (t: string) => counts.find((x) => x.type === t)?._count ?? 0;
    return {
      ...paged(
        items.map((l) => ({
          id: l.id,
          name: l.name,
          type: l.type,
          source: l.sourceLabel ?? (l.segment ? `Segment: ${l.segment.name}` : l.rules ? summariseRules(l.rules) : 'Manual selection'),
          segment: l.segment,
          memberCount: l.memberCount,
          eligibleCount: l.eligibleCount,
          lastRefreshedAt: l.lastRefreshedAt,
          owner: l.ownerName,
          createdAt: l.createdAt,
        })),
        total,
        q.page,
        q.pageSize,
      ),
      counts: { all: c('STATIC') + c('DYNAMIC'), static: c('STATIC'), dynamic: c('DYNAMIC') },
      owners: owners.filter((o) => o.ownerId).map((o) => ({ id: o.ownerId, name: o.ownerName })),
    };
  }

  async get(id: string) {
    const l = await this.prisma.list.findUnique({ where: { id }, include: { segment: { select: { id: true, name: true, rules: true, calendarEntryIds: true } } } });
    if (!l) throw new NotFoundException('List not found');
    const breakdown = await this.audience.breakdown(this.membersIdsSql(id));
    const campaigns = await this.campaignsUsing(id);
    return {
      ...l,
      source: l.sourceLabel ?? (l.segment ? `Segment: ${l.segment.name}` : 'Manual selection'),
      rulesSummary: l.type === 'DYNAMIC' ? summariseRules(l.segment?.rules ?? l.rules) : null,
      breakdown,
      campaigns,
    };
  }

  async campaignsUsing(listId: string) {
    return this.prisma.$queryRaw<{ id: string; name: string; status: string; scheduledAt: Date | null }[]>`
      SELECT id, name, status::text AS status, "scheduledAt" FROM campaigns WHERE audience -> 'listIds' ? ${listId}`;
  }

  /** Writes members for a set of customer ids (replacing the current set) and refreshes counts. */
  private async setMembers(listId: string, idsSql: Prisma.Sql) {
    await this.prisma.$transaction([
      this.prisma.$executeRaw`DELETE FROM list_members lm WHERE lm."listId" = ${listId}::uuid AND lm."customerId" NOT IN (${idsSql})`,
      this.prisma.$executeRaw`INSERT INTO list_members ("listId", "customerId", "addedAt") SELECT ${listId}::uuid, x.id, now() FROM (${idsSql}) x ON CONFLICT DO NOTHING`,
    ]);
  }

  async recount(listId: string) {
    const b = await this.audience.breakdown(this.membersIdsSql(listId));
    await this.prisma.list.update({ where: { id: listId }, data: { memberCount: b.total, eligibleCount: b.eligible } });
    return b;
  }

  async create(input: ListCreate, actor: Actor) {
    let source = input.sourceLabel ?? null;
    let segmentRules: unknown = null;
    if (input.segmentId) {
      const seg = await this.prisma.segment.findUnique({ where: { id: input.segmentId } });
      if (!seg) throw new BadRequestException('Segment not found');
      segmentRules = seg.rules;
      source ??= `Segment: ${seg.name}`;
    }
    const list = await this.prisma.list.create({
      data: {
        name: input.name,
        type: input.type,
        segmentId: input.type === 'DYNAMIC' ? (input.segmentId ?? null) : null,
        rules: input.type === 'DYNAMIC' && !input.segmentId && input.rules ? (input.rules as Prisma.InputJsonValue) : undefined,
        sourceLabel: source ?? (input.customerIds?.length ? 'Manual selection' : input.rules ? 'Filtered customers' : 'Manual selection'),
        ownerId: actor.id,
        ownerName: actor.name,
        lastRefreshedAt: new Date(),
      },
    });
    // Initial members: dynamic lists evaluate their rules; static lists freeze today's matches or the chosen customers.
    const rules = segmentRules ?? input.rules;
    if (rules) await this.setMembers(list.id, await this.audience.rulesIdsSql(rules));
    if (input.type === 'STATIC' && input.customerIds?.length) {
      await this.prisma.listMember.createMany({ data: input.customerIds.map((customerId) => ({ listId: list.id, customerId })), skipDuplicates: true });
    }
    const b = await this.recount(list.id);
    await this.audit.log(actor, { action: 'List created', module: 'Lists', recordType: 'List', recordId: list.id, recordLabel: list.name, details: `${input.type === 'STATIC' ? 'Static' : 'Dynamic'} · ${b.total} members` });
    return this.get(list.id);
  }

  async update(id: string, input: z.infer<typeof listUpdate>, actor: Actor) {
    const l = await this.prisma.list.findUnique({ where: { id } });
    if (!l) throw new NotFoundException('List not found');
    const data: Prisma.ListUpdateInput = {};
    if (input.name && input.name !== l.name) data.name = input.name;
    const rulesChanged = l.type === 'DYNAMIC' && (input.segmentId !== undefined || input.rules !== undefined);
    if (rulesChanged) {
      if (input.segmentId) {
        const seg = await this.prisma.segment.findUnique({ where: { id: input.segmentId } });
        if (!seg) throw new BadRequestException('Segment not found');
        data.segment = { connect: { id: seg.id } };
        data.rules = Prisma.DbNull;
        data.sourceLabel = `Segment: ${seg.name}`;
      } else if (input.rules) {
        data.segment = { disconnect: true };
        data.rules = input.rules as Prisma.InputJsonValue;
        data.sourceLabel = 'Filtered customers';
      }
    }
    await this.prisma.list.update({ where: { id }, data });
    if (rulesChanged) await this.refresh(id, actor);
    await this.audit.log(actor, { action: data.name ? 'List renamed' : 'List edited', module: 'Lists', recordType: 'List', recordId: id, recordLabel: input.name ?? l.name, before: { name: l.name }, after: { name: input.name ?? l.name, rulesChanged } });
    return this.get(id);
  }

  async refresh(id: string, actor: Actor | null) {
    const l = await this.prisma.list.findUnique({ where: { id } });
    if (!l) throw new NotFoundException('List not found');
    const before = l.memberCount;
    if (l.type === 'DYNAMIC') {
      const rules = await this.rulesFor(l);
      await this.setMembers(id, await this.audience.rulesIdsSql(rules));
    }
    const b = await this.recount(id);
    await this.prisma.list.update({ where: { id }, data: { lastRefreshedAt: new Date() } });
    if (actor) await this.audit.log(actor, { action: 'List refreshed', module: 'Lists', recordType: 'List', recordId: id, recordLabel: l.name, details: `${before} → ${b.total}` });
    return { before, after: b.total, delta: b.total - before, breakdown: b };
  }

  async refreshAllDynamic() {
    const lists = await this.prisma.list.findMany({ where: { type: 'DYNAMIC' }, select: { id: true, name: true } });
    for (const l of lists) {
      try {
        await this.refresh(l.id, null);
      } catch (e) {
        this.logger.warn(`Refresh of list "${l.name}" failed: ${(e as Error).message}`);
      }
    }
    return { refreshed: lists.length };
  }

  async members(id: string, q: z.infer<typeof membersQuery>) {
    const l = await this.prisma.list.findUnique({ where: { id }, select: { id: true } });
    if (!l) throw new NotFoundException('List not found');
    const conds: Prisma.Sql[] = [sql`TRUE`];
    if (q.eligibility === 'eligible') conds.push(sql`e.reason = 'ELIGIBLE'`);
    else if (q.eligibility === 'excluded') conds.push(sql`e.reason <> 'ELIGIBLE'`);
    else if (q.eligibility !== 'all') conds.push(sql`e.reason = ${q.eligibility}`);
    if (q.q) {
      const digits = q.q.replace(/\D/g, '');
      conds.push(digits.length >= 3 ? sql`(c."fullName" ILIKE ${'%' + q.q + '%'} OR c.mobile LIKE ${'%' + digits + '%'})` : sql`c."fullName" ILIKE ${'%' + q.q + '%'}`);
    }
    const where = Prisma.join(conds, ' AND ');
    const base = sql`FROM (${this.audience.eligibilitySql(this.membersIdsSql(id))}) e JOIN customers c ON c.id = e.id WHERE ${where}`;
    const { skip, take } = skipTake(q.page, q.pageSize);
    const [rows, totalRows] = await Promise.all([
      this.prisma.$queryRaw<{ id: string; code: string; fullName: string; mobile: string | null; city: string | null; district: string | null; state: string | null; orderCount: number; totalSpend: Prisma.Decimal; reason: EligibilityReason }[]>`
        SELECT c.id, c.code, c."fullName", c.mobile, c.city, c.district, c.state, c."orderCount", c."totalSpend", e.reason ${base}
        ORDER BY c."fullName" OFFSET ${skip} LIMIT ${take}`,
      this.prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n ${base}`,
    ]);
    return paged(
      rows.map((r) => ({
        ...r,
        mobileDisplay: formatMobile(r.mobile),
        location: [r.district ?? r.city, r.state].filter(Boolean).join(', '),
        eligible: r.reason === 'ELIGIBLE',
        reasonLabel: r.reason === 'ELIGIBLE' ? null : REASON_LABELS[r.reason],
      })),
      totalRows[0]?.n ?? 0,
      q.page,
      q.pageSize,
    );
  }

  async addMembers(id: string, customerIds: string[], actor: Actor) {
    const l = await this.prisma.list.findUnique({ where: { id } });
    if (!l) throw new NotFoundException('List not found');
    if (l.type !== 'STATIC') throw new BadRequestException('Members of a dynamic list come from its rules. Edit the rules instead.');
    const active = await this.prisma.customer.findMany({ where: { id: { in: customerIds }, status: 'ACTIVE' }, select: { id: true } });
    const res = await this.prisma.listMember.createMany({ data: active.map((c) => ({ listId: id, customerId: c.id })), skipDuplicates: true });
    const b = await this.recount(id);
    await this.audit.log(actor, { action: 'List members added', module: 'Lists', recordType: 'List', recordId: id, recordLabel: l.name, details: `${res.count} added` });
    return { added: res.count, skipped: customerIds.length - res.count, memberCount: b.total };
  }

  async removeMembers(id: string, customerIds: string[], actor: Actor) {
    const l = await this.prisma.list.findUnique({ where: { id } });
    if (!l) throw new NotFoundException('List not found');
    if (l.type !== 'STATIC') throw new BadRequestException('Members of a dynamic list come from its rules. Edit the rules instead.');
    const res = await this.prisma.listMember.deleteMany({ where: { listId: id, customerId: { in: customerIds } } });
    const b = await this.recount(id);
    await this.audit.log(actor, { action: 'List members removed', module: 'Lists', recordType: 'List', recordId: id, recordLabel: l.name, details: `${res.count} removed` });
    return { removed: res.count, memberCount: b.total };
  }

  async remove(id: string, actor: Actor) {
    const l = await this.prisma.list.findUnique({ where: { id } });
    if (!l) throw new NotFoundException('List not found');
    const using = (await this.campaignsUsing(id)).filter((c) => (ACTIVE_CAMPAIGN_STATUSES as readonly string[]).includes(c.status));
    if (using.length) {
      const label = (s: string) => ({ DRAFT: 'draft', PENDING_APPROVAL: 'pending', APPROVED: 'approved', SCHEDULED: 'scheduled', SENDING: 'sending', PAUSED: 'paused' })[s] ?? s.toLowerCase();
      const desc = using.length === 1 ? `1 ${label(using[0]!.status)} campaign: ${using[0]!.name}` : `${using.length} campaigns: ${using.map((c) => c.name).join(', ')}`;
      throw new BadRequestException({ message: `This list is the audience of ${desc}. Remove it from the campaign first.`, code: 'LIST_IN_USE', campaigns: using });
    }
    await this.prisma.list.delete({ where: { id } });
    await this.audit.log(actor, { action: 'List deleted', module: 'Lists', recordType: 'List', recordId: id, recordLabel: l.name, details: `${l.memberCount} members (customers are not deleted)` });
  }
}
