import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { AudienceService } from './audience.service.js';
import { describeRules, FIELDS, FILTER_GROUPS, referencedIds, rulesSchema, summariseRules } from './rules.js';
import { paged, skipTake } from '../../common/pagination.js';
import { formatMobile } from '../../common/normalise.js';
import type { Actor } from '../../common/actor.js';
import { Prisma } from '../../generated/prisma/client.js';

export const segmentInput = z.object({
  name: z.string().trim().min(1, 'Enter a segment name').max(200),
  description: z.string().trim().max(1000).optional().nullable(),
  rules: rulesSchema,
  isSeasonal: z.boolean().optional().default(false),
  calendarEntryIds: z.array(z.string().uuid()).optional().default([]),
});
export type SegmentInput = z.infer<typeof segmentInput>;
export const segmentUpdate = z.object({
  name: z.string().trim().min(1, 'Enter a segment name').max(200).optional(),
  description: z.string().trim().max(1000).optional().nullable(),
  rules: rulesSchema.optional(),
  isSeasonal: z.boolean().optional(),
  calendarEntryIds: z.array(z.string().uuid()).optional(),
});
export type SegmentUpdate = z.infer<typeof segmentUpdate>;

@Injectable()
export class SegmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly audience: AudienceService,
  ) {}

  fields() {
    return {
      groups: FILTER_GROUPS.map((g) => ({ ...g, fields: FIELDS.filter((f) => f.group === g.key) })),
      combinators: { top: ['or', 'and'], group: ['and', 'or'] },
    };
  }

  /** Live count with exclusions and a 5-customer preview. */
  async preview(rules: unknown) {
    const idsSql = await this.audience.rulesIdsSql(rules);
    const [breakdown, sample] = await Promise.all([this.audience.breakdown(idsSql), this.audience.sample(idsSql)]);
    return { count: breakdown.total, breakdown, sample, updatedAt: new Date() };
  }

  async names(ids: string[]) {
    if (!ids.length) return {};
    const [p, c, v] = await Promise.all([
      this.prisma.product.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
      this.prisma.productCategory.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
      this.prisma.productVariation.findMany({ where: { id: { in: ids } }, select: { id: true, label: true, product: { select: { name: true } } } }),
    ]);
    return Object.fromEntries([...p.map((x) => [x.id, x.name]), ...c.map((x) => [x.id, x.name]), ...v.map((x) => [x.id, `${x.product.name} · ${x.label}`])]);
  }

  async list(q: { q?: string; seasonal?: boolean }) {
    const where: Prisma.SegmentWhereInput = {};
    if (q.q) where.name = { contains: q.q, mode: 'insensitive' };
    if (q.seasonal !== undefined) where.isSeasonal = q.seasonal;
    const rows = await this.prisma.segment.findMany({ where, orderBy: { updatedAt: 'desc' }, include: { _count: { select: { lists: true } } } });
    return rows.map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      summary: summariseRules(s.rules),
      customers: s.lastCount,
      countedAt: s.lastCountedAt,
      updatedAt: s.updatedAt,
      owner: s.ownerName,
      isSeasonal: s.isSeasonal,
      lists: s._count.lists,
    }));
  }

  async get(id: string) {
    const s = await this.prisma.segment.findUnique({ where: { id }, include: { lists: { select: { id: true, name: true, type: true } } } });
    if (!s) throw new NotFoundException('Segment not found');
    const names = await this.names(referencedIds(s.rules));
    const entries = s.calendarEntryIds.length
      ? await this.prisma.cropCalendarEntry.findMany({ where: { id: { in: s.calendarEntryIds } }, select: { id: true, state: true, crop: true, season: true, approvalStatus: true } })
      : [];
    return {
      ...s,
      summary: summariseRules(s.rules),
      description_lines: describeRules(s.rules, names),
      referencedNames: names,
      calendarEntries: entries,
      unapprovedCalendarEntries: entries.filter((e) => e.approvalStatus !== 'APPROVED'),
    };
  }

  async create(input: SegmentInput, actor: Actor) {
    const idsSql = await this.audience.rulesIdsSql(input.rules);
    const count = await this.audience.count(idsSql);
    const s = await this.prisma.segment.create({
      data: {
        name: input.name,
        description: input.description ?? null,
        rules: input.rules as Prisma.InputJsonValue,
        isSeasonal: input.isSeasonal || input.calendarEntryIds.length > 0,
        calendarEntryIds: input.calendarEntryIds,
        ownerId: actor.id,
        ownerName: actor.name,
        lastCount: count,
        lastCountedAt: new Date(),
      },
    });
    await this.audit.log(actor, { action: 'Segment created', module: 'Segments', recordType: 'Segment', recordId: s.id, recordLabel: s.name, details: `${summariseRules(s.rules)} · ${count} customers`, after: input.rules });
    return this.get(s.id);
  }

  async update(id: string, patch: SegmentUpdate, actor: Actor) {
    const before = await this.prisma.segment.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Segment not found');
    const rules = patch.rules ?? before.rules;
    const calendarEntryIds = patch.calendarEntryIds ?? before.calendarEntryIds;
    const name = patch.name ?? before.name;
    const idsSql = await this.audience.rulesIdsSql(rules);
    const count = await this.audience.count(idsSql);
    await this.prisma.segment.update({
      where: { id },
      data: {
        name,
        description: patch.description !== undefined ? (patch.description ?? null) : before.description,
        rules: rules as Prisma.InputJsonValue,
        isSeasonal: (patch.isSeasonal ?? before.isSeasonal) || calendarEntryIds.length > 0,
        calendarEntryIds,
        lastCount: count,
        lastCountedAt: new Date(),
      },
    });
    const changed = Object.keys(patch).filter((k) => (patch as Record<string, unknown>)[k] !== undefined);
    await this.audit.log(actor, { action: 'Segment edited', module: 'Segments', recordType: 'Segment', recordId: id, recordLabel: name, details: `Changed: ${changed.join(', ')}`, before: { name: before.name, rules: before.rules }, after: { name, rules } });
    return this.get(id);
  }

  async remove(id: string, actor: Actor) {
    const s = await this.prisma.segment.findUnique({ where: { id }, include: { lists: { select: { name: true } } } });
    if (!s) throw new NotFoundException('Segment not found');
    if (s.lists.length) {
      throw new BadRequestException({ message: `This segment feeds ${s.lists.length} dynamic list${s.lists.length > 1 ? 's' : ''}: ${s.lists.map((l) => l.name).join(', ')}. Delete or change those lists first.`, code: 'SEGMENT_IN_USE' });
    }
    const inUse = await this.prisma.$queryRaw<{ name: string }[]>`
      SELECT name FROM campaigns WHERE audience -> 'segmentIds' ? ${id} AND status IN ('DRAFT','PENDING_APPROVAL','APPROVED','SCHEDULED','SENDING','PAUSED')`;
    if (inUse.length) throw new BadRequestException({ message: `This segment is the audience of campaign ${inUse.map((c) => c.name).join(', ')}. Remove it from the campaign first.`, code: 'SEGMENT_IN_USE' });
    await this.prisma.segment.delete({ where: { id } });
    await this.audit.log(actor, { action: 'Segment deleted', module: 'Segments', recordType: 'Segment', recordId: id, recordLabel: s.name });
  }

  async refreshCount(id: string) {
    const s = await this.prisma.segment.findUnique({ where: { id } });
    if (!s) throw new NotFoundException('Segment not found');
    const idsSql = await this.audience.rulesIdsSql(s.rules);
    const breakdown = await this.audience.breakdown(idsSql);
    await this.prisma.segment.update({ where: { id }, data: { lastCount: breakdown.total, lastCountedAt: new Date() } });
    return { count: breakdown.total, breakdown, updatedAt: new Date() };
  }

  async customers(id: string, page: number, pageSize: number) {
    const s = await this.prisma.segment.findUnique({ where: { id } });
    if (!s) throw new NotFoundException('Segment not found');
    return this.customersForRules(s.rules, page, pageSize);
  }

  async customersForRules(rules: unknown, page: number, pageSize: number) {
    const idsSql = await this.audience.rulesIdsSql(rules);
    const { skip, take } = skipTake(page, pageSize);
    const [rows, total] = await Promise.all([
      this.prisma.$queryRaw<{ id: string; code: string; fullName: string; mobile: string | null; district: string | null; state: string | null; orderCount: number; totalSpend: Prisma.Decimal; lastOrderAt: Date | null; reason: string }[]>`
        SELECT c.id, c.code, c."fullName", c.mobile, c.district, c.state, c."orderCount", c."totalSpend", c."lastOrderAt", e.reason
        FROM (${this.audience.eligibilitySql(idsSql)}) e JOIN customers c ON c.id = e.id
        ORDER BY c."lastOrderAt" DESC NULLS LAST, c.seq DESC OFFSET ${skip} LIMIT ${take}`,
      this.audience.count(idsSql),
    ]);
    return paged(rows.map((r) => ({ ...r, mobileDisplay: formatMobile(r.mobile), eligible: r.reason === 'ELIGIBLE' })), total, page, pageSize);
  }
}
