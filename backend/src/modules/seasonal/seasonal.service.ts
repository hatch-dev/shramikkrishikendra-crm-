import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { AudienceService } from '../segments/audience.service.js';
import { normaliseState } from '../../common/normalise.js';
import { PERMISSIONS } from '../../common/permissions.js';
import type { Actor } from '../../common/actor.js';
import type { SegmentRules } from '../segments/rules.js';

const month = z.coerce.number().int().min(1).max(12);
export const calendarInput = z.object({
  state: z.string().trim().min(1, 'Choose a state'),
  crop: z.string().trim().min(1, 'Enter a crop').max(80),
  season: z.string().trim().max(80).optional().nullable(),
  seasonStartMonth: month.optional().nullable(),
  seasonEndMonth: month.optional().nullable(),
  promoMonths: z.array(month).default([]),
  linkedProductIds: z.array(z.string().uuid()).default([]),
  linkedCategoryIds: z.array(z.string().uuid()).default([]),
  approvalStatus: z.enum(['AWAITING', 'APPROVED']).default('AWAITING'),
  notes: z.string().trim().max(1000).optional().nullable(),
});
export type CalendarInput = z.infer<typeof calendarInput>;
/** Same fields for PUT, but approval is kept when approvalStatus is left out. */
export const calendarUpdate = calendarInput.extend({ approvalStatus: z.enum(['AWAITING', 'APPROVED']).optional() });
export type CalendarUpdate = z.infer<typeof calendarUpdate>;

export const associationInput = z
  .object({
    productId: z.string().uuid().optional().nullable(),
    categoryId: z.string().uuid().optional().nullable(),
    seasons: z.array(z.string().trim().min(1)).min(1, 'Choose at least one season'),
    purpose: z.string().trim().min(1, 'Enter the purpose').max(200),
    states: z.array(z.string().trim()).default([]),
  })
  .refine((v) => Boolean(v.productId) !== Boolean(v.categoryId), { message: 'Choose a product or a category', path: ['productId'] });
export type AssociationInput = z.infer<typeof associationInput>;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Seasonal segmentation (M8): crop calendars, product-to-season links and seasonal templates. */
@Injectable()
export class SeasonalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly audience: AudienceService,
  ) {}

  /** Months a season window covers (wraps over the year end, e.g. Oct–Mar). */
  static windowMonths(start?: number | null, end?: number | null): number[] {
    if (!start || !end) return [];
    const out: number[] = [];
    let m = start;
    for (let i = 0; i < 12; i++) {
      out.push(m);
      if (m === end) break;
      m = (m % 12) + 1;
    }
    return out;
  }

  async listCalendar(state?: string) {
    const entries = await this.prisma.cropCalendarEntry.findMany({ where: state ? { state } : {}, orderBy: [{ state: 'asc' }, { crop: 'asc' }] });
    const ids = [...new Set(entries.flatMap((e) => [...e.linkedProductIds, ...e.linkedCategoryIds]))];
    const [products, cats, approvers] = await Promise.all([
      this.prisma.product.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
      this.prisma.productCategory.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
      this.prisma.user.findMany({ where: { id: { in: entries.map((e) => e.approvedById).filter((x): x is string => Boolean(x)) } }, select: { id: true, name: true } }),
    ]);
    const names = new Map([...products, ...cats].map((x) => [x.id, x.name]));
    return entries.map((e) => ({
      ...e,
      seasonMonths: SeasonalService.windowMonths(e.seasonStartMonth, e.seasonEndMonth),
      linkedProducts: e.linkedProductIds.map((id) => ({ id, name: names.get(id) ?? 'Unknown product' })),
      linkedCategories: e.linkedCategoryIds.map((id) => ({ id, name: names.get(id) ?? 'Unknown category' })),
      approvedByName: approvers.find((u) => u.id === e.approvedById)?.name ?? null,
    }));
  }

  private async validate(input: CalendarInput, excludeId?: string) {
    const state = normaliseState(input.state);
    if (!state) throw new BadRequestException({ message: 'Choose a state from the list', errors: [{ path: 'state', message: 'Choose a state from the list' }] });
    if ((input.seasonStartMonth && !input.seasonEndMonth) || (!input.seasonStartMonth && input.seasonEndMonth)) {
      throw new BadRequestException({ message: 'Pick start and end month', errors: [{ path: 'seasonStartMonth', message: 'Pick start and end month' }] });
    }
    const promo = [...new Set(input.promoMonths)].sort((a, b) => a - b);
    if (promo.length) {
      const same = await this.prisma.cropCalendarEntry.findMany({ where: { state, crop: { equals: input.crop, mode: 'insensitive' }, id: excludeId ? { not: excludeId } : undefined } });
      const clash = same.find((e) => e.promoMonths.some((m) => promo.includes(m)));
      if (clash) {
        const ms = clash.promoMonths.filter((m) => promo.includes(m)).map((m) => MONTHS[m - 1]).join(', ');
        throw new BadRequestException({
          message: `Promotional months overlap an existing ${state} ${clash.crop.toLowerCase()} entry (${ms}). Edit that entry instead, or change the months.`,
          code: 'CALENDAR_OVERLAP',
          existingId: clash.id,
          errors: [{ path: 'promoMonths', message: 'Overlaps an existing entry' }],
        });
      }
    }
    return { state, promo };
  }

  async createEntry(input: CalendarInput, actor: Actor) {
    const { state, promo } = await this.validate(input);
    const approve = input.approvalStatus === 'APPROVED';
    if (approve && !actor.permissions.includes(PERMISSIONS.CALENDAR_APPROVE)) throw new ForbiddenException('Only Super administrators and Managers can mark entries as approved.');
    const e = await this.prisma.cropCalendarEntry.create({
      data: {
        state,
        crop: input.crop,
        season: input.season ?? null,
        seasonStartMonth: input.seasonStartMonth ?? null,
        seasonEndMonth: input.seasonEndMonth ?? null,
        promoMonths: promo,
        linkedProductIds: input.linkedProductIds,
        linkedCategoryIds: input.linkedCategoryIds,
        approvalStatus: input.approvalStatus,
        approvedById: approve ? actor.id : null,
        approvedAt: approve ? new Date() : null,
        notes: input.notes ?? null,
      },
    });
    await this.audit.log(actor, { action: 'Calendar entry added', module: 'Segments', recordType: 'CropCalendarEntry', recordId: e.id, recordLabel: `${e.state} · ${e.crop}`, after: input });
    return e;
  }

  async updateEntry(id: string, patch: CalendarUpdate, actor: Actor) {
    const before = await this.prisma.cropCalendarEntry.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Calendar entry not found');
    const input: CalendarInput = { ...patch, approvalStatus: patch.approvalStatus ?? (before.approvalStatus as CalendarInput['approvalStatus']) };
    const { state, promo } = await this.validate(input, id);
    const canApprove = actor.permissions.includes(PERMISSIONS.CALENDAR_APPROVE);
    if (input.approvalStatus !== before.approvalStatus && !canApprove) throw new ForbiddenException('Only Super administrators and Managers can change approval.');
    // Material changes to an approved entry need approval again unless the editor can approve.
    const material = before.state !== state || before.crop !== input.crop || JSON.stringify(before.promoMonths) !== JSON.stringify(promo) || before.seasonStartMonth !== (input.seasonStartMonth ?? null) || before.seasonEndMonth !== (input.seasonEndMonth ?? null);
    const status = !canApprove && material ? 'AWAITING' : input.approvalStatus;
    const e = await this.prisma.cropCalendarEntry.update({
      where: { id },
      data: {
        state,
        crop: input.crop,
        season: input.season ?? null,
        seasonStartMonth: input.seasonStartMonth ?? null,
        seasonEndMonth: input.seasonEndMonth ?? null,
        promoMonths: promo,
        linkedProductIds: input.linkedProductIds,
        linkedCategoryIds: input.linkedCategoryIds,
        approvalStatus: status,
        approvedById: status === 'APPROVED' ? (before.approvalStatus === 'APPROVED' ? before.approvedById : actor.id) : null,
        approvedAt: status === 'APPROVED' ? (before.approvalStatus === 'APPROVED' ? before.approvedAt : new Date()) : null,
        notes: input.notes ?? null,
      },
    });
    await this.audit.log(actor, { action: 'Calendar entry edited', module: 'Segments', recordType: 'CropCalendarEntry', recordId: id, recordLabel: `${e.state} · ${e.crop}`, before, after: e });
    return e;
  }

  async setApproval(id: string, approved: boolean, actor: Actor) {
    const e = await this.prisma.cropCalendarEntry.findUnique({ where: { id } });
    if (!e) throw new NotFoundException('Calendar entry not found');
    const updated = await this.prisma.cropCalendarEntry.update({
      where: { id },
      data: { approvalStatus: approved ? 'APPROVED' : 'AWAITING', approvedById: approved ? actor.id : null, approvedAt: approved ? new Date() : null },
    });
    await this.audit.log(actor, { action: approved ? 'Calendar entry approved' : 'Calendar approval withdrawn', module: 'Segments', recordType: 'CropCalendarEntry', recordId: id, recordLabel: `${e.state} · ${e.crop}`, details: approved ? 'Marked approved by client' : 'Back to awaiting client approval' });
    return updated;
  }

  async deleteEntry(id: string, actor: Actor) {
    const e = await this.prisma.cropCalendarEntry.findUnique({ where: { id } });
    if (!e) throw new NotFoundException('Calendar entry not found');
    const used = await this.prisma.segment.findMany({ where: { calendarEntryIds: { has: id } }, select: { name: true } });
    if (used.length) throw new BadRequestException({ message: `This entry is used by segment ${used.map((s) => s.name).join(', ')}. Edit those segments first.`, code: 'CALENDAR_ENTRY_IN_USE' });
    await this.prisma.cropCalendarEntry.delete({ where: { id } });
    await this.audit.log(actor, { action: 'Calendar entry deleted', module: 'Segments', recordType: 'CropCalendarEntry', recordId: id, recordLabel: `${e.state} · ${e.crop}` });
  }

  // ── Product-to-season associations ──
  async listAssociations() {
    const rows = await this.prisma.seasonAssociation.findMany({
      orderBy: { createdAt: 'asc' },
      include: { product: { select: { id: true, name: true } }, category: { select: { id: true, name: true, _count: { select: { products: true } } } } },
    });
    return rows.map((r) => ({
      id: r.id,
      kind: r.productId ? 'Product' : 'Category',
      productId: r.productId,
      categoryId: r.categoryId,
      name: r.product?.name ?? r.category?.name ?? 'Unknown',
      productCount: r.category?._count.products ?? null,
      seasons: r.seasons,
      purpose: r.purpose,
      states: r.states,
      createdAt: r.createdAt,
    }));
  }

  private normaliseStates(states: string[]) {
    return states.map((s) => (s.toLowerCase() === 'all' ? 'All' : normaliseState(s) ?? s)).filter(Boolean);
  }

  async createAssociation(input: AssociationInput, actor: Actor) {
    if (input.productId && !(await this.prisma.product.findUnique({ where: { id: input.productId } }))) throw new BadRequestException('Product not found');
    if (input.categoryId && !(await this.prisma.productCategory.findUnique({ where: { id: input.categoryId } }))) throw new BadRequestException('Category not found');
    const a = await this.prisma.seasonAssociation.create({
      data: { productId: input.productId ?? null, categoryId: input.categoryId ?? null, seasons: input.seasons, purpose: input.purpose, states: this.normaliseStates(input.states) },
    });
    await this.audit.log(actor, { action: 'Season association added', module: 'Segments', recordType: 'SeasonAssociation', recordId: a.id, details: `${input.seasons.join(', ')} · ${input.purpose}` });
    return a;
  }

  async updateAssociation(id: string, input: AssociationInput, actor: Actor) {
    const a = await this.prisma.seasonAssociation.update({
      where: { id },
      data: { productId: input.productId ?? null, categoryId: input.categoryId ?? null, seasons: input.seasons, purpose: input.purpose, states: this.normaliseStates(input.states) },
    });
    await this.audit.log(actor, { action: 'Season association edited', module: 'Segments', recordType: 'SeasonAssociation', recordId: id, details: `${input.seasons.join(', ')} · ${input.purpose}` });
    return a;
  }

  async deleteAssociation(id: string, actor: Actor) {
    await this.prisma.seasonAssociation.delete({ where: { id } });
    await this.audit.log(actor, { action: 'Season association deleted', module: 'Segments', recordType: 'SeasonAssociation', recordId: id });
  }

  // ── Seasonal segment templates ──
  async templates(params: { reactivationDays?: number; productA?: string; productB?: string }) {
    const [entries, assocs, reports] = await Promise.all([
      this.prisma.cropCalendarEntry.findMany(),
      this.prisma.seasonAssociation.findMany(),
      this.settings.get('reports'),
    ]);

    const seasonal = async (key: string, title: string, description: string, match: RegExp) => {
      const es = entries.filter((e) => match.test(e.season ?? '') || match.test(e.crop));
      const as = assocs.filter((a) => a.seasons.some((s) => match.test(s)));
      const states = [...new Set(es.map((e) => e.state))];
      const productIds = [...new Set([...es.flatMap((e) => e.linkedProductIds), ...as.map((a) => a.productId).filter((x): x is string => Boolean(x))])];
      const categoryIds = [...new Set([...es.flatMap((e) => e.linkedCategoryIds), ...as.map((a) => a.categoryId).filter((x): x is string => Boolean(x))])];
      const missing: string[] = [];
      if (!es.length) missing.push(`Add a ${title} crop calendar entry (state and months) in the crop calendar.`);
      if (!productIds.length && !categoryIds.length) missing.push(`Link products or categories to the ${title.split(' / ')[0]!.replace(/ season$/i, '')} season (product-to-season associations).`);
      const stateCond = { field: 'geo.state', op: 'in', value: states };
      const groups = [] as SegmentRules['groups'];
      if (categoryIds.length) groups.push({ combinator: 'and', conditions: [stateCond, { field: 'products.category', op: 'purchased', value: categoryIds }] });
      if (productIds.length) groups.push({ combinator: 'and', conditions: [stateCond, { field: 'products.product', op: 'purchased', value: productIds }] });
      const rules: SegmentRules = { combinator: 'or', groups };
      const unapproved = es.filter((e) => e.approvalStatus !== 'APPROVED');
      return {
        key,
        title,
        description,
        available: missing.length === 0,
        missing,
        rules: missing.length ? null : rules,
        count: missing.length ? null : await this.audience.count(await this.audience.rulesIdsSql(rules)),
        states,
        calendarEntryIds: es.map((e) => e.id),
        unapprovedEntries: unapproved.map((e) => ({ id: e.id, state: e.state, crop: e.crop })),
        promoMonths: [...new Set(es.flatMap((e) => e.promoMonths))].sort((a, b) => a - b),
      };
    };

    const days = params.reactivationDays ?? reports.inactiveDays;
    const reactivationRules: SegmentRules = {
      combinator: 'or',
      groups: [{ combinator: 'and', conditions: [{ field: 'frequency.order_count', op: 'gte', value: 1 }, { field: 'activity.status', op: 'no_orders_in_period', value: { n: days, unit: 'days' } }] }],
    };

    let crossSell: Record<string, unknown>;
    if (params.productA && params.productB) {
      const [a, b] = await Promise.all([
        this.prisma.product.findUnique({ where: { id: params.productA }, select: { name: true } }),
        this.prisma.product.findUnique({ where: { id: params.productB }, select: { name: true } }),
      ]);
      if (!a || !b) throw new BadRequestException('Choose product A and product B from the catalogue.');
      const rules: SegmentRules = {
        combinator: 'or',
        groups: [{ combinator: 'and', conditions: [{ field: 'products.product', op: 'purchased', value: [params.productA] }, { field: 'products.product', op: 'not_purchased', value: [params.productB] }] }],
      };
      crossSell = { available: true, missing: [], rules, count: await this.audience.count(await this.audience.rulesIdsSql(rules)), productA: a.name, productB: b.name };
    } else {
      crossSell = { available: false, missing: ['Choose product A and product B.'], rules: null, count: null };
    }

    return [
      await seasonal('rabi', 'Rabi / wheat', 'Customers in Rabi (wheat) states with wheat purchase history.', /rabi|wheat/i),
      await seasonal('kharif', 'Kharif / paddy', 'Customers in paddy regions with suitable purchase history.', /kharif|paddy|rice/i),
      await seasonal('cotton', 'Cotton season', 'Cotton-growing regions and relevant product buyers.', /cotton/i),
      {
        key: 'reactivation',
        title: 'Reactivation',
        description: `Customers who bought before but have no order in the last ${days} days.`,
        available: true,
        missing: [],
        rules: reactivationRules,
        count: await this.audience.count(await this.audience.rulesIdsSql(reactivationRules)),
        days,
        calendarEntryIds: [],
        unapprovedEntries: [],
      },
      { key: 'cross_sell', title: 'Cross-selling', description: 'Bought product A but not product B.', calendarEntryIds: [], unapprovedEntries: [], ...crossSell },
    ];
  }
}
