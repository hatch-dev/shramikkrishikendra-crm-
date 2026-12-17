import { BadRequestException, ConflictException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { MatchingService } from './matching.service.js';
import { ExportsService } from '../exports/exports.service.js';
import { formatMobile, normaliseEmail, normaliseName, normalisePhone, normalisePincode, normaliseState } from '../../common/normalise.js';
import { csv, isoDate, pageQuery } from '../../common/zod.js';
import { paged, skipTake } from '../../common/pagination.js';
import type { Actor } from '../../common/actor.js';
import { Prisma, type ConsentStatus, type CustomerSource } from '../../generated/prisma/client.js';

export const CONSENT_STATUSES = ['OPTED_IN', 'UNVERIFIED', 'OPTED_OUT', 'NOT_GIVEN'] as const;
export const SOURCES = ['WOO_REGISTERED', 'WOO_GUEST', 'EXCEL_IMPORT', 'MANUAL'] as const;
export const SOURCE_LABELS: Record<string, string> = {
  WOO_REGISTERED: 'WooCommerce (registered)',
  WOO_GUEST: 'WooCommerce (guest)',
  EXCEL_IMPORT: 'Excel import',
  MANUAL: 'Manual entry',
};

export const customerListQuery = z.object({
  ...pageQuery,
  view: z.enum(['all', 'active', 'inactive', 'archived']).default('all'),
  q: z.string().trim().optional(),
  state: csv,
  district: csv,
  city: csv,
  source: csv,
  tag: csv,
  crop: csv,
  consent: csv,
  assignedToId: z.string().uuid().optional(),
  ids: csv,
  /** Customers created or updated by one import batch. */
  importJobId: z.string().uuid().optional(),
  sort: z.enum(['name', 'location', 'orders', 'totalSpend', 'lastPurchase', 'createdAt']).default('lastPurchase'),
  dir: z.enum(['asc', 'desc']).default('desc'),
});
export type CustomerListQuery = z.infer<typeof customerListQuery>;

const optionalText = z
  .string()
  .trim()
  .max(500)
  .optional()
  .nullable()
  .transform((v) => (v ? v : null));

export const customerInput = z
  .object({
    fullName: z.string().trim().min(1, 'Enter the customer’s full name').max(200),
    mobile: z.string().trim().min(1, 'Enter a 10-digit Indian mobile number'),
    email: optionalText,
    address: optionalText,
    city: optionalText,
    district: optionalText,
    state: z.string().trim().min(1, 'Choose a state'),
    pincode: z.string().trim().min(1, 'PIN code must have 6 digits'),
    country: z.string().trim().default('India'),
    tags: z.array(z.string().trim().min(1).max(60)).default([]),
    cropTypes: z.array(z.string().trim().min(1).max(60)).default([]),
    customFields: z.record(z.string(), z.unknown()).default({}),
    assignedToId: z.string().uuid().nullable().optional(),
    consentStatus: z.enum(CONSENT_STATUSES),
    consentSource: optionalText,
    consentAt: optionalText,
    consentEvidence: optionalText,
    note: optionalText,
    duplicateAction: z.enum(['review']).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.consentStatus === 'OPTED_IN') {
      if (!v.consentSource) ctx.addIssue({ code: 'custom', path: ['consentSource'], message: 'Consent source is required' });
      if (!v.consentAt) ctx.addIssue({ code: 'custom', path: ['consentAt'], message: 'Consent date is required' });
    }
  });
export type CustomerInput = z.infer<typeof customerInput>;

export const customerUpdate = customerInput;

export const consentInput = z.object({
  status: z.enum(CONSENT_STATUSES),
  source: optionalText,
  evidence: optionalText,
  reason: optionalText,
  date: optionalText,
});

const LIST_INCLUDE = { tags: { include: { tag: true } } } as const;

@Injectable()
export class CustomersService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly matching: MatchingService,
    private readonly exportsService: ExportsService,
  ) {}

  onModuleInit() {
    this.exportsService.registerSource('CUSTOMERS', async (params) => {
      const q = customerListQuery.parse({ ...(params.filters as object), page: 1, pageSize: 200 });
      const includeConsent = params.includeConsent !== false;
      const where = await this.buildWhere(q);
      const rows: Record<string, unknown>[] = [];
      let cursor: string | undefined;
      for (;;) {
        const batch = await this.prisma.customer.findMany({ where, include: LIST_INCLUDE, orderBy: { id: 'asc' }, take: 2000, ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}) });
        if (!batch.length) break;
        for (const c of batch) {
          rows.push({
            code: c.code,
            fullName: c.fullName,
            mobile: c.mobile,
            email: c.email,
            source: SOURCE_LABELS[c.source],
            address: c.address,
            city: c.city,
            district: c.district,
            state: c.state,
            pincode: c.pincode,
            orders: c.orderCount,
            totalSpend: Number(c.totalSpend),
            firstPurchase: c.firstOrderAt?.toISOString().slice(0, 10),
            lastPurchase: c.lastOrderAt?.toISOString().slice(0, 10),
            tags: c.tags.map((t) => t.tag.name),
            cropTypes: c.cropTypes,
            ...(includeConsent ? { consent: c.consentStatus, consentSource: c.consentSource, consentAt: c.consentAt?.toISOString().slice(0, 10) } : {}),
          });
        }
        cursor = batch[batch.length - 1]!.id;
      }
      const columns = [
        { key: 'code', header: 'Customer ID' },
        { key: 'fullName', header: 'Name', width: 24 },
        { key: 'mobile', header: 'Mobile', width: 16 },
        { key: 'email', header: 'Email', width: 26 },
        { key: 'source', header: 'Source', width: 22 },
        { key: 'address', header: 'Address', width: 30 },
        { key: 'city', header: 'City / village' },
        { key: 'district', header: 'District' },
        { key: 'state', header: 'State' },
        { key: 'pincode', header: 'PIN code' },
        { key: 'orders', header: 'Orders' },
        { key: 'totalSpend', header: 'Total spend (₹)' },
        { key: 'firstPurchase', header: 'First purchase' },
        { key: 'lastPurchase', header: 'Last purchase' },
        { key: 'tags', header: 'Tags', width: 24 },
        { key: 'cropTypes', header: 'Crop type', width: 20 },
        ...(includeConsent
          ? [
              { key: 'consent', header: 'Marketing consent' },
              { key: 'consentSource', header: 'Consent source', width: 24 },
              { key: 'consentAt', header: 'Consent date' },
            ]
          : []),
      ];
      return [{ name: 'Customers', columns, rows }];
    });
  }

  async inactiveCutoff() {
    const { inactiveDays } = await this.settings.get('reports');
    return new Date(Date.now() - inactiveDays * 86400000);
  }

  async buildWhere(q: CustomerListQuery): Promise<Prisma.CustomerWhereInput> {
    const and: Prisma.CustomerWhereInput[] = [];
    const cutoff = await this.inactiveCutoff();
    if (q.view === 'archived') and.push({ status: 'ARCHIVED' });
    else and.push({ status: 'ACTIVE' });
    if (q.view === 'inactive') and.push({ OR: [{ lastOrderAt: { lt: cutoff } }, { lastOrderAt: null, createdAt: { lt: cutoff } }] });
    if (q.view === 'active') and.push({ OR: [{ lastOrderAt: { gte: cutoff } }, { lastOrderAt: null, createdAt: { gte: cutoff } }] });

    if (q.q) {
      const term = q.q;
      const digits = term.replace(/\D/g, '');
      const or: Prisma.CustomerWhereInput[] = [
        { fullName: { contains: term, mode: 'insensitive' } },
        { email: { contains: term, mode: 'insensitive' } },
        { code: { equals: term.toUpperCase() } },
      ];
      if (digits.length >= 3) or.push({ mobile: { contains: digits.length > 10 ? digits.slice(-10) : digits } });
      if (/^\d{6}$/.test(term)) or.push({ pincode: term });
      and.push({ OR: or });
    }
    if (q.state?.length) and.push({ state: { in: q.state } });
    if (q.district?.length) and.push({ district: { in: q.district, mode: 'insensitive' } });
    if (q.city?.length) and.push({ city: { in: q.city, mode: 'insensitive' } });
    if (q.source?.length) and.push({ source: { in: q.source as CustomerSource[] } });
    if (q.consent?.length) and.push({ consentStatus: { in: q.consent as ConsentStatus[] } });
    if (q.tag?.length) and.push({ tags: { some: { tag: { name: { in: q.tag } } } } });
    if (q.crop?.length) and.push({ cropTypes: { hasSome: q.crop } });
    if (q.assignedToId) and.push({ assignedToId: q.assignedToId });
    if (q.ids?.length) and.push({ id: { in: q.ids } });
    if (q.importJobId) {
      const rows = await this.prisma.importRow.findMany({ where: { jobId: q.importJobId, result: { in: ['CREATED', 'UPDATED'] }, matchedCustomerId: { not: null } }, select: { matchedCustomerId: true } });
      and.push({ OR: [{ importJobId: q.importJobId }, { id: { in: rows.map((r) => r.matchedCustomerId!) } }] });
    }
    return { AND: and };
  }

  async list(q: CustomerListQuery) {
    const where = await this.buildWhere(q);
    const dir = q.dir;
    const orderBy: Prisma.CustomerOrderByWithRelationInput[] =
      q.sort === 'name'
        ? [{ fullName: dir }]
        : q.sort === 'location'
          ? [{ state: { sort: dir, nulls: 'last' } }, { district: { sort: dir, nulls: 'last' } }]
          : q.sort === 'orders'
            ? [{ orderCount: dir }]
            : q.sort === 'totalSpend'
              ? [{ totalSpend: dir }]
              : q.sort === 'createdAt'
                ? [{ createdAt: dir }]
                : [{ lastOrderAt: { sort: dir, nulls: 'last' } }];
    orderBy.push({ seq: 'desc' });
    const [items, total] = await Promise.all([
      this.prisma.customer.findMany({ where, include: LIST_INCLUDE, orderBy, ...skipTake(q.page, q.pageSize) }),
      this.prisma.customer.count({ where }),
    ]);
    const cutoff = await this.inactiveCutoff();
    return paged(items.map((c) => this.listItem(c, cutoff)), total, q.page, q.pageSize);
  }

  async counts() {
    const cutoff = await this.inactiveCutoff();
    const [all, inactive, archived, duplicates] = await Promise.all([
      this.prisma.customer.count({ where: { status: 'ACTIVE' } }),
      this.prisma.customer.count({ where: { status: 'ACTIVE', OR: [{ lastOrderAt: { lt: cutoff } }, { lastOrderAt: null, createdAt: { lt: cutoff } }] } }),
      this.prisma.customer.count({ where: { status: 'ARCHIVED' } }),
      this.prisma.duplicatePair.count({ where: { status: 'OPEN' } }),
    ]);
    return { all, active: all - inactive, inactive, archived, duplicates };
  }

  async facets() {
    const [states, districts, tags, crops, fields, users] = await Promise.all([
      this.prisma.customer.groupBy({ by: ['state'], where: { status: { not: 'MERGED' }, state: { not: null } }, _count: true, orderBy: { state: 'asc' } }),
      this.prisma.customer.groupBy({ by: ['state', 'district'], where: { status: { not: 'MERGED' }, district: { not: null } }, _count: true, orderBy: { district: 'asc' } }),
      this.prisma.tag.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.$queryRaw<{ crop: string }[]>`SELECT DISTINCT unnest("cropTypes") AS crop FROM customers ORDER BY 1`,
      this.prisma.customFieldDefinition.findMany({ orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }] }),
      this.prisma.user.findMany({ where: { status: 'ACTIVE' }, select: { id: true, name: true, role: { select: { key: true, name: true } } }, orderBy: { name: 'asc' } }),
    ]);
    const cropField = fields.find((f) => f.key === 'crop_type');
    const cropSet = new Set([...crops.map((c) => c.crop), ...(cropField?.options ?? [])]);
    return {
      states: states.map((s) => ({ value: s.state!, count: s._count })),
      districts: districts.map((d) => ({ state: d.state, value: d.district!, count: d._count })),
      sources: SOURCES.map((s) => ({ value: s, label: SOURCE_LABELS[s] })),
      tags: tags.map((t) => t.name),
      crops: [...cropSet].sort(),
      consent: CONSENT_STATUSES,
      customFields: fields,
      users: users.map((u) => ({ id: u.id, name: u.name, role: u.role.name, roleKey: u.role.key })),
    };
  }

  listItem(
    c: Prisma.CustomerGetPayload<{ include: typeof LIST_INCLUDE }>,
    cutoff: Date,
  ) {
    return {
      id: c.id,
      code: c.code,
      fullName: c.fullName,
      mobile: c.mobile,
      mobileDisplay: formatMobile(c.mobile),
      mobileValid: c.mobileValid,
      email: c.email,
      city: c.city,
      district: c.district,
      state: c.state,
      pincode: c.pincode,
      source: c.source,
      sourceLabel: SOURCE_LABELS[c.source],
      orderCount: c.orderCount,
      totalSpend: c.totalSpend,
      lastOrderAt: c.lastOrderAt,
      tags: c.tags.map((t) => t.tag.name),
      cropTypes: c.cropTypes,
      consentStatus: c.consentStatus,
      status: c.status,
      assignedToId: c.assignedToId,
      lifecycle: this.lifecycle(c, cutoff),
    };
  }

  lifecycle(c: { status: string; lastOrderAt: Date | null; createdAt: Date; firstOrderAt: Date | null; orderCount: number }, cutoff: Date, newDays = 30) {
    const ref = c.lastOrderAt ?? c.createdAt;
    return {
      state: c.status === 'ARCHIVED' ? 'ARCHIVED' : c.status === 'MERGED' ? 'MERGED' : ref < cutoff ? 'INACTIVE' : 'ACTIVE',
      isNew: Boolean(c.firstOrderAt && c.firstOrderAt > new Date(Date.now() - newDays * 86400000)),
      isRepeat: c.orderCount >= 2,
    };
  }

  async get(id: string) {
    const c = await this.prisma.customer.findUnique({
      where: { id },
      include: {
        tags: { include: { tag: true } },
        assignedTo: { select: { id: true, name: true } },
        mergedInto: { select: { id: true, code: true, fullName: true } },
        _count: { select: { notes: true, orders: true, recipients: true } },
      },
    });
    if (!c) throw new NotFoundException('Customer not found');
    const [rules, mergedFrom, fields] = await Promise.all([
      this.settings.get('reports'),
      this.prisma.mergeRecord.findMany({ where: { survivorId: id }, orderBy: { createdAt: 'desc' } }),
      this.prisma.customFieldDefinition.findMany({ orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }] }),
    ]);
    const suppressed = c.mobile ? await this.prisma.suppression.findUnique({ where: { mobile: c.mobile } }) : null;
    let archivedBy: string | null = null;
    if (c.archivedById) archivedBy = (await this.prisma.user.findUnique({ where: { id: c.archivedById }, select: { name: true } }))?.name ?? null;
    const cutoff = new Date(Date.now() - rules.inactiveDays * 86400000);
    const avg = c.orderCount ? Number(c.totalSpend) / c.orderCount : 0;
    return {
      ...c,
      mobileDisplay: formatMobile(c.mobile),
      sourceLabel: SOURCE_LABELS[c.source],
      tags: c.tags.map((t) => t.tag.name),
      averageOrder: Math.round(avg),
      lifecycle: this.lifecycle(c, cutoff, rules.newCustomerDays),
      highValue: Number(c.totalSpend) >= rules.highValueThreshold,
      suppressed: suppressed ? { reason: suppressed.reason, at: suppressed.createdAt } : null,
      archivedByName: archivedBy,
      merges: mergedFrom.map((m) => ({ id: m.id, mergedId: m.mergedId, at: m.createdAt, snapshot: m.mergedSnapshot })),
      customFieldDefinitions: fields,
      counts: c._count,
    };
  }

  /** Validates and normalises an input; returns data ready for Prisma plus field errors. */
  normalise(input: CustomerInput) {
    const errors: { path: string; message: string }[] = [];
    const phone = normalisePhone(input.mobile);
    if (!phone.valid) errors.push({ path: 'mobile', message: 'Enter a 10-digit Indian mobile number' });
    const email = normaliseEmail(input.email);
    if (email.error) errors.push({ path: 'email', message: email.error });
    const state = normaliseState(input.state);
    if (!state) errors.push({ path: 'state', message: 'Choose a state from the list' });
    const pin = normalisePincode(input.pincode);
    if (!pin.value) errors.push({ path: 'pincode', message: 'PIN code must have 6 digits' });
    let consentAt: Date | null = null;
    if (input.consentAt) {
      consentAt = new Date(input.consentAt);
      if (Number.isNaN(consentAt.getTime())) errors.push({ path: 'consentAt', message: 'Enter a valid date' });
      else if (consentAt > new Date(Date.now() + 86400000)) errors.push({ path: 'consentAt', message: 'Consent date cannot be in the future' });
    }
    if (errors.length) throw new BadRequestException({ message: `${errors.length} field${errors.length > 1 ? 's need' : ' needs'} attention before you can save.`, errors });
    return {
      fullName: normaliseName(input.fullName)!,
      mobile: phone.value,
      mobileValid: phone.valid,
      email: email.value,
      address: input.address,
      city: input.city,
      district: input.district,
      state,
      pincode: pin.value,
      country: input.country || 'India',
      cropTypes: [...new Set(input.cropTypes)],
      customFields: input.customFields as Prisma.InputJsonValue,
      assignedToId: input.assignedToId ?? null,
      consentStatus: input.consentStatus,
      consentSource: input.consentSource,
      consentAt,
      consentEvidence: input.consentEvidence,
    };
  }

  async allocateSeqs(n: number, db: Prisma.TransactionClient | PrismaService = this.prisma): Promise<number[]> {
    if (n <= 0) return [];
    const rows = await db.$queryRaw<{ v: bigint }[]>`SELECT nextval(pg_get_serial_sequence('customers', 'seq')) AS v FROM generate_series(1, ${n})`;
    return rows.map((r) => Number(r.v));
  }

  static codeFor(seq: number) {
    return `CUST-${String(seq).padStart(5, '0')}`;
  }

  async ensureTags(names: string[], db: Prisma.TransactionClient | PrismaService = this.prisma) {
    const unique = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
    const out: { id: string; name: string }[] = [];
    for (const name of unique) {
      const existing = await db.tag.findFirst({ where: { name: { equals: name, mode: 'insensitive' } } });
      out.push(existing ?? (await db.tag.create({ data: { name } })));
    }
    return out;
  }

  async create(input: CustomerInput, actor: Actor) {
    const data = this.normalise(input);
    const match = await this.matching.find({ mobile: data.mobile, email: data.email, fullName: data.fullName, pincode: data.pincode });
    if (match && input.duplicateAction !== 'review') {
      throw new ConflictException({
        message: `A customer with ${match.matchedOn.toLowerCase().startsWith('mobile') ? `mobile ${formatMobile(data.mobile)}` : match.matchedOn.toLowerCase()} already exists: ${match.customer.fullName} (${match.customer.code}${match.customer.district ? `, ${match.customer.district}` : ''}). Saving would create a duplicate.`,
        code: 'POSSIBLE_DUPLICATE',
        existing: match.customer,
        matchedOn: match.matchedOn,
      });
    }
    const created = await this.prisma.$transaction(async (tx) => {
      const [seq] = await this.allocateSeqs(1, tx);
      const tags = await this.ensureTags(input.tags, tx);
      const c = await tx.customer.create({
        data: { ...data, seq: seq!, code: CustomersService.codeFor(seq!), source: 'MANUAL', tags: { create: tags.map((t) => ({ tagId: t.id })) } },
      });
      await tx.consentRecord.create({
        data: { customerId: c.id, status: data.consentStatus, source: data.consentSource ?? 'Manual entry', evidence: data.consentEvidence, recordedById: actor.id, recordedAt: data.consentAt ?? new Date() },
      });
      if (input.note) await tx.customerNote.create({ data: { customerId: c.id, authorId: actor.id, body: input.note } });
      if (match) await this.matching.flagPair(match.customer.id, c.id, match.matchedOn, 'MANUAL', tx);
      await this.audit.log(actor, { action: 'Customer created', module: 'Customers', recordType: 'Customer', recordId: c.id, recordLabel: `${c.code} ${c.fullName}`, after: data }, tx);
      return c;
    });
    return this.get(created.id);
  }

  async update(id: string, input: CustomerInput, actor: Actor) {
    const before = await this.prisma.customer.findUnique({ where: { id }, include: { tags: { include: { tag: true } } } });
    if (!before) throw new NotFoundException('Customer not found');
    if (before.status === 'MERGED') throw new BadRequestException('This profile was merged into another and cannot be edited.');
    const data = this.normalise(input);
    if (data.mobile !== before.mobile || data.email !== before.email) {
      const match = await this.matching.find({ mobile: data.mobile, email: data.email }, { excludeIds: [id] });
      // Already queued for duplicate review with this profile: don't block the save again.
      const [a, b] = match ? [match.customer.id, id].sort() : [];
      const alreadyFlagged = match ? await this.prisma.duplicatePair.findFirst({ where: { customerAId: a, customerBId: b, status: 'OPEN' } }) : null;
      if (match && match.action !== 'REVIEW' && input.duplicateAction !== 'review' && !alreadyFlagged) {
        throw new ConflictException({
          message: `${match.matchedOn} matches ${match.customer.fullName} (${match.customer.code}). Saving would create a duplicate.`,
          code: 'POSSIBLE_DUPLICATE',
          existing: match.customer,
          matchedOn: match.matchedOn,
        });
      }
      if (match) await this.matching.flagPair(match.customer.id, id, match.matchedOn, 'MANUAL');
    }
    const consentChanged = before.consentStatus !== data.consentStatus;
    await this.prisma.$transaction(async (tx) => {
      const tags = await this.ensureTags(input.tags, tx);
      await tx.customerTag.deleteMany({ where: { customerId: id, tagId: { notIn: tags.map((t) => t.id) } } });
      for (const t of tags) await tx.customerTag.upsert({ where: { customerId_tagId: { customerId: id, tagId: t.id } }, create: { customerId: id, tagId: t.id }, update: {} });
      await tx.customer.update({
        where: { id },
        data: {
          ...data,
          optedOutAt: data.consentStatus === 'OPTED_OUT' ? (before.optedOutAt ?? new Date()) : null,
        },
      });
      if (consentChanged) {
        await tx.consentRecord.create({ data: { customerId: id, status: data.consentStatus, source: data.consentSource ?? 'Manual update', evidence: data.consentEvidence, recordedById: actor.id } });
      }
      if (input.note) await tx.customerNote.create({ data: { customerId: id, authorId: actor.id, body: input.note } });
      const changes = diff(
        { ...pick(before, Object.keys(data)), tags: before.tags.map((t) => t.tag.name).sort() },
        { ...data, tags: tags.map((t) => t.name).sort() },
      );
      await this.audit.log(actor, { action: 'Customer edited', module: 'Customers', recordType: 'Customer', recordId: id, recordLabel: `${before.code} ${before.fullName}`, details: Object.keys(changes.after).join(', ') || 'No changes', before: changes.before, after: changes.after }, tx);
    });
    return this.get(id);
  }

  async archive(ids: string[], reason: string | null, actor: Actor) {
    const targets = await this.prisma.customer.findMany({ where: { id: { in: ids }, status: 'ACTIVE' }, select: { id: true, code: true, fullName: true } });
    if (!targets.length) throw new BadRequestException('No active customers to archive.');
    await this.prisma.customer.updateMany({ where: { id: { in: targets.map((t) => t.id) } }, data: { status: 'ARCHIVED', archivedAt: new Date(), archivedById: actor.id, archiveReason: reason } });
    for (const t of targets) {
      await this.audit.log(actor, { action: 'Customer archived', module: 'Customers', recordType: 'Customer', recordId: t.id, recordLabel: `${t.code} ${t.fullName}`, details: reason ?? undefined });
    }
    return { archived: targets.length };
  }

  async restore(id: string, actor: Actor) {
    const c = await this.prisma.customer.findUnique({ where: { id } });
    if (!c || c.status !== 'ARCHIVED') throw new BadRequestException('Only archived customers can be restored.');
    if (c.archiveReason === 'Personal data erased') throw new BadRequestException('Personal data for this customer was erased. The profile cannot be restored.');
    await this.prisma.customer.update({ where: { id }, data: { status: 'ACTIVE', archivedAt: null, archivedById: null, archiveReason: null } });
    await this.audit.log(actor, { action: 'Customer restored', module: 'Customers', recordType: 'Customer', recordId: id, recordLabel: `${c.code} ${c.fullName}` });
    return this.get(id);
  }

  async addTag(ids: string[], tagName: string, actor: Actor) {
    const [tag] = await this.ensureTags([tagName]);
    const res = await this.prisma.customerTag.createMany({ data: ids.map((customerId) => ({ customerId, tagId: tag!.id })), skipDuplicates: true });
    if (ids.length <= 50) {
      // Recorded per customer so it shows on each profile's Activity tab.
      const customers = await this.prisma.customer.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, fullName: true } });
      for (const c of customers) {
        await this.audit.log(actor, { action: 'Tag added', module: 'Customers', recordType: 'Customer', recordId: c.id, recordLabel: `${c.code} ${c.fullName}`, details: tag!.name });
      }
    } else {
      await this.audit.log(actor, { action: 'Tag added', module: 'Customers', recordType: 'Tag', recordId: tag!.id, recordLabel: tag!.name, details: `Added to ${ids.length} customer(s)` });
    }
    return { tag: tag!.name, added: res.count };
  }

  async removeTag(id: string, tagName: string, actor: Actor) {
    const tag = await this.prisma.tag.findFirst({ where: { name: { equals: tagName, mode: 'insensitive' } } });
    if (!tag) return { removed: 0 };
    const res = await this.prisma.customerTag.deleteMany({ where: { customerId: id, tagId: tag.id } });
    const c = await this.prisma.customer.findUnique({ where: { id }, select: { code: true, fullName: true } });
    await this.audit.log(actor, { action: 'Tag removed', module: 'Customers', recordType: 'Customer', recordId: id, recordLabel: c ? `${c.code} ${c.fullName}` : tag.name, details: tag.name });
    return { removed: res.count };
  }

  async assign(ids: string[], userId: string | null, actor: Actor) {
    if (userId) {
      const u = await this.prisma.user.findUnique({ where: { id: userId } });
      if (!u || u.status !== 'ACTIVE') throw new BadRequestException('Choose an active user.');
    }
    const res = await this.prisma.customer.updateMany({ where: { id: { in: ids } }, data: { assignedToId: userId } });
    await this.audit.log(actor, { action: 'Customers assigned', module: 'Customers', recordType: 'User', recordId: userId ?? undefined, details: `${res.count} customer(s) ${userId ? 'assigned' : 'unassigned'}` });
    return { updated: res.count };
  }

  async addNote(id: string, body: string, actor: Actor) {
    const c = await this.prisma.customer.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Customer not found');
    const note = await this.prisma.customerNote.create({ data: { customerId: id, authorId: actor.id, body }, include: { author: { select: { name: true } } } });
    return note;
  }

  async notes(id: string) {
    return this.prisma.customerNote.findMany({ where: { customerId: id }, orderBy: { createdAt: 'desc' }, include: { author: { select: { name: true } } } });
  }

  async setConsent(id: string, input: z.infer<typeof consentInput>, actor: Actor) {
    const c = await this.prisma.customer.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Customer not found');
    if (input.status === 'OPTED_IN' && !input.source) throw new BadRequestException({ message: 'Consent source is required', errors: [{ path: 'source', message: 'Consent source is required' }] });
    const at = input.date ? new Date(input.date) : new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.customer.update({
        where: { id },
        data: {
          consentStatus: input.status,
          consentSource: input.status === 'OPTED_OUT' ? c.consentSource : input.source,
          consentAt: input.status === 'OPTED_OUT' ? c.consentAt : at,
          consentEvidence: input.status === 'OPTED_OUT' ? c.consentEvidence : input.evidence,
          optedOutAt: input.status === 'OPTED_OUT' ? at : null,
          optOutReason: input.status === 'OPTED_OUT' ? (input.reason ?? input.source) : null,
        },
      });
      await tx.consentRecord.create({ data: { customerId: id, status: input.status, source: input.source, evidence: input.evidence, reason: input.reason, recordedById: actor.id, recordedAt: at } });
      await this.audit.log(
        actor,
        { action: input.status === 'OPTED_OUT' ? 'Opt-out recorded' : 'Consent updated', module: 'Customers', recordType: 'Customer', recordId: id, recordLabel: `${c.code} ${c.fullName}`, before: { consent: c.consentStatus }, after: { consent: input.status, source: input.source, evidence: input.evidence, reason: input.reason } },
        tx,
      );
    });
    return this.get(id);
  }

  async orders(id: string, page: number, pageSize: number) {
    const where = { customerId: id };
    const [items, total] = await Promise.all([
      this.prisma.order.findMany({ where, orderBy: { placedAt: 'desc' }, include: { items: { select: { name: true, quantity: true, variationLabel: true } } }, ...skipTake(page, pageSize) }),
      this.prisma.order.count({ where }),
    ]);
    return paged(
      items.map((o) => ({
        id: o.id,
        number: o.number,
        wooOrderId: o.wooOrderId,
        placedAt: o.placedAt,
        status: o.status,
        total: o.total,
        refundTotal: o.refundTotal,
        quantity: o.items.reduce((n, i) => n + i.quantity, 0),
        products: o.items.map((i) => (i.quantity > 1 ? `${i.name} × ${i.quantity}` : i.name)).join(', '),
      })),
      total,
      page,
      pageSize,
    );
  }

  async campaignHistory(id: string) {
    const rows = await this.prisma.campaignRecipient.findMany({
      where: { customerId: id },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { campaign: { select: { id: true, name: true, templateName: true, startedAt: true } } },
    });
    return rows.map((r) => ({
      campaignId: r.campaign.id,
      campaign: r.campaign.name,
      template: r.campaign.templateName,
      sentAt: r.campaign.startedAt ?? r.createdAt,
      status: r.status,
      failureReason: r.failureReason,
    }));
  }

  async activity(id: string) {
    const [audit, consents] = await Promise.all([
      this.prisma.auditLog.findMany({ where: { recordId: id }, orderBy: { at: 'desc' }, take: 100 }),
      this.prisma.consentRecord.findMany({ where: { customerId: id }, orderBy: { recordedAt: 'desc' } }),
    ]);
    return {
      events: audit.map((a) => ({ at: a.at, action: a.action, by: a.userName, details: a.details })),
      consents,
    };
  }
}

function pick(o: Record<string, unknown>, keys: string[]) {
  return Object.fromEntries(keys.map((k) => [k, o[k]]));
}

function diff(before: Record<string, unknown>, after: Record<string, unknown>) {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const k of Object.keys(after)) {
    const bv = before[k] instanceof Date ? (before[k] as Date).toISOString() : before[k];
    const av = after[k] instanceof Date ? (after[k] as Date).toISOString() : after[k];
    if (JSON.stringify(bv ?? null) !== JSON.stringify(av ?? null)) {
      b[k] = bv ?? null;
      a[k] = av ?? null;
    }
  }
  return { before: b, after: a };
}
