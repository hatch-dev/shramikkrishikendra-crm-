import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { normalisePhone } from '../../common/normalise.js';
import { Prisma } from '../../generated/prisma/client.js';
import { compileRules, RuleError, rulesSchema, type RuleContext } from './rules.js';

const sql = Prisma.sql;

export const audienceSchema = z.object({
  listIds: z.array(z.string().uuid()).default([]),
  segmentIds: z.array(z.string().uuid()).default([]),
  rules: rulesSchema.optional().nullable(),
  customerIds: z.array(z.string().uuid()).default([]),
  mobiles: z.array(z.string()).default([]),
});
export type AudienceSpec = z.infer<typeof audienceSchema>;

export const ELIGIBILITY_REASONS = ['ELIGIBLE', 'INVALID_MOBILE', 'DUPLICATE', 'SUPPRESSED', 'OPTED_OUT', 'UNVERIFIED', 'NOT_GIVEN'] as const;
export type EligibilityReason = (typeof ELIGIBILITY_REASONS)[number];
export const REASON_LABELS: Record<EligibilityReason, string> = {
  ELIGIBLE: '–',
  INVALID_MOBILE: 'Invalid mobile',
  DUPLICATE: 'Duplicate mobile',
  SUPPRESSED: 'Suppressed',
  OPTED_OUT: 'Opted out',
  UNVERIFIED: 'Consent unverified',
  NOT_GIVEN: 'Consent not given',
};

export interface Breakdown {
  total: number;
  eligible: number;
  optedOut: number;
  unverified: number;
  notGiven: number;
  invalidMobile: number;
  suppressed: number;
  duplicateMobiles: number;
}

export interface AudienceSource {
  kind: 'list' | 'segment' | 'rules' | 'customers' | 'mobiles';
  id?: string;
  label: string;
  count: number;
  calendarEntryIds?: string[];
}

export interface ResolvedAudience {
  /** SQL selecting the de-duplicated customer ids (active customers only) */
  idsSql: Prisma.Sql;
  sources: AudienceSource[];
  /** sum of every source's size before customer de-duplication */
  selected: number;
  uniqueCustomers: number;
  unknownMobiles: string[];
  calendarEntryIds: string[];
  label: string;
}

/**
 * Resolves audiences (saved lists, segments, ad-hoc rules, hand-picked customers or pasted mobiles)
 * to customer ids, and works out who can receive WhatsApp campaigns: opted in, valid mobile,
 * not suppressed, one message per mobile. Used by segments, lists and campaigns.
 */
@Injectable()
export class AudienceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  async ruleContext(): Promise<RuleContext> {
    const r = await this.settings.get('reports');
    return { salesStatuses: r.salesStatuses, inactiveDays: r.inactiveDays, newCustomerDays: r.newCustomerDays, now: new Date() };
  }

  /** Compiles rules into "SELECT c.id …" over active customers. 400 with a readable message on bad rules. */
  async rulesIdsSql(rules: unknown): Promise<Prisma.Sql> {
    let predicate: Prisma.Sql;
    try {
      predicate = compileRules(rules, await this.ruleContext());
    } catch (e) {
      if (e instanceof RuleError) throw new BadRequestException({ message: e.message, code: 'INCOMPLETE_CONDITION', group: e.group, condition: e.condition });
      if (e instanceof z.ZodError) throw new BadRequestException({ message: 'Segment rules are not valid.', code: 'INVALID_RULES' });
      throw e;
    }
    return sql`SELECT c.id FROM customers c WHERE c.status = 'ACTIVE' AND ${predicate}`;
  }

  /** Rules a list resolves to right now (dynamic lists re-evaluate; static lists use members). */
  async listIdsSql(listId: string): Promise<{ sql: Prisma.Sql; name: string; calendarEntryIds: string[] }> {
    const list = await this.prisma.list.findUnique({ where: { id: listId }, include: { segment: true } });
    if (!list) throw new NotFoundException('List not found');
    if (list.type === 'DYNAMIC') {
      const rules = list.segment?.rules ?? list.rules;
      return { sql: await this.rulesIdsSql(rules), name: list.name, calendarEntryIds: list.segment?.calendarEntryIds ?? [] };
    }
    return {
      sql: sql`SELECT lm."customerId" AS id FROM list_members lm JOIN customers c ON c.id = lm."customerId" WHERE lm."listId" = ${listId}::uuid AND c.status = 'ACTIVE'`,
      name: list.name,
      calendarEntryIds: [],
    };
  }

  async count(idsSql: Prisma.Sql): Promise<number> {
    const [r] = await this.prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM (${idsSql}) x`;
    return r?.n ?? 0;
  }

  async resolve(specInput: unknown): Promise<ResolvedAudience> {
    const spec = audienceSchema.parse(specInput ?? {});
    const parts: Prisma.Sql[] = [];
    const sources: AudienceSource[] = [];
    const calendarEntryIds = new Set<string>();

    for (const id of spec.listIds) {
      const l = await this.listIdsSql(id);
      parts.push(l.sql);
      l.calendarEntryIds.forEach((x) => calendarEntryIds.add(x));
      sources.push({ kind: 'list', id, label: l.name, count: await this.count(l.sql), calendarEntryIds: l.calendarEntryIds });
    }
    for (const id of spec.segmentIds) {
      const seg = await this.prisma.segment.findUnique({ where: { id } });
      if (!seg) throw new NotFoundException('Segment not found');
      const s = await this.rulesIdsSql(seg.rules);
      parts.push(s);
      seg.calendarEntryIds.forEach((x) => calendarEntryIds.add(x));
      sources.push({ kind: 'segment', id, label: seg.name, count: await this.count(s), calendarEntryIds: seg.calendarEntryIds });
    }
    if (spec.rules && spec.rules.groups.some((g) => g.conditions.length)) {
      const s = await this.rulesIdsSql(spec.rules);
      parts.push(s);
      sources.push({ kind: 'rules', label: 'Filtered customers', count: await this.count(s) });
    }
    if (spec.customerIds.length) {
      const s = sql`SELECT c.id FROM customers c WHERE c.status = 'ACTIVE' AND c.id = ANY(${spec.customerIds}::uuid[])`;
      parts.push(s);
      sources.push({ kind: 'customers', label: 'Hand-picked customers', count: await this.count(s) });
    }
    const unknownMobiles: string[] = [];
    if (spec.mobiles.length) {
      const normalised = spec.mobiles.map((m) => ({ raw: m, n: normalisePhone(m).value })).filter((m) => m.raw.trim());
      const values = [...new Set(normalised.map((m) => m.n).filter((x): x is string => Boolean(x)))];
      const found = values.length
        ? await this.prisma.customer.findMany({ where: { mobile: { in: values }, status: 'ACTIVE' }, select: { mobile: true } })
        : [];
      const foundSet = new Set(found.map((f) => f.mobile));
      for (const m of normalised) if (!m.n || !foundSet.has(m.n)) unknownMobiles.push(m.raw);
      const s = sql`SELECT c.id FROM customers c WHERE c.status = 'ACTIVE' AND c.mobile = ANY(${values}::text[])`;
      parts.push(s);
      sources.push({ kind: 'mobiles', label: 'Manual recipients', count: await this.count(s) });
    }

    const idsSql = parts.length ? sql`SELECT DISTINCT u.id FROM (${Prisma.join(parts, ' UNION ALL ')}) u` : sql`SELECT NULL::uuid AS id WHERE FALSE`;
    const uniqueCustomers = parts.length ? await this.count(idsSql) : 0;
    return {
      idsSql,
      sources,
      selected: sources.reduce((n, s) => n + s.count, 0),
      uniqueCustomers,
      unknownMobiles,
      calendarEntryIds: [...calendarEntryIds],
      label: audienceLabel(sources),
    };
  }

  /** Per-customer eligibility with a single exclusion reason (columns: id, reason). */
  eligibilitySql(idsSql: Prisma.Sql): Prisma.Sql {
    return sql`
      SELECT r.id, r.mobile,
        CASE
          WHEN r.mobile IS NULL OR NOT r."mobileValid" THEN 'INVALID_MOBILE'
          WHEN r.rn > 1 THEN 'DUPLICATE'
          WHEN EXISTS (SELECT 1 FROM suppressions s WHERE s.mobile = r.mobile) THEN 'SUPPRESSED'
          WHEN r.any_out THEN 'OPTED_OUT'
          WHEN r."consentStatus" = 'UNVERIFIED' THEN 'UNVERIFIED'
          WHEN r."consentStatus" = 'NOT_GIVEN' THEN 'NOT_GIVEN'
          WHEN r."consentStatus" = 'OPTED_IN' THEN 'ELIGIBLE'
          ELSE 'NOT_GIVEN'
        END AS reason
      FROM (
        SELECT b.id, b.mobile, b."mobileValid", b."consentStatus",
          row_number() OVER (PARTITION BY b.mobile ORDER BY (b."consentStatus" = 'OPTED_IN') DESC, b.seq) AS rn,
          bool_or(b."consentStatus" = 'OPTED_OUT') OVER (PARTITION BY b.mobile) AS any_out
        FROM customers b
        WHERE b.status = 'ACTIVE' AND b.id IN (${idsSql})
      ) r`;
  }

  async breakdown(idsSql: Prisma.Sql): Promise<Breakdown> {
    const rows = await this.prisma.$queryRaw<{ reason: EligibilityReason; n: number }[]>`
      SELECT e.reason, count(*)::int AS n FROM (${this.eligibilitySql(idsSql)}) e GROUP BY e.reason`;
    return breakdownFromCounts(rows);
  }

  async sample(idsSql: Prisma.Sql, limit = 5) {
    return this.prisma.$queryRaw<{ id: string; fullName: string; state: string | null; district: string | null; lastOrderAt: Date | null }[]>`
      SELECT c.id, c."fullName", c.state, c.district, c."lastOrderAt" FROM customers c
      WHERE c.id IN (${idsSql}) ORDER BY c."lastOrderAt" DESC NULLS LAST, c.seq DESC LIMIT ${limit}`;
  }

  /** Eligible customer ids (one per mobile) at this moment. */
  async eligibleCustomers(idsSql: Prisma.Sql) {
    return this.prisma.$queryRaw<{ id: string; mobile: string }[]>`
      SELECT e.id, e.mobile FROM (${this.eligibilitySql(idsSql)}) e WHERE e.reason = 'ELIGIBLE'`;
  }
}

export function breakdownFromCounts(rows: { reason: string; n: number }[]): Breakdown {
  const get = (r: string) => rows.find((x) => x.reason === r)?.n ?? 0;
  return {
    total: rows.reduce((s, r) => s + r.n, 0),
    eligible: get('ELIGIBLE'),
    optedOut: get('OPTED_OUT'),
    unverified: get('UNVERIFIED'),
    notGiven: get('NOT_GIVEN'),
    invalidMobile: get('INVALID_MOBILE'),
    suppressed: get('SUPPRESSED'),
    duplicateMobiles: get('DUPLICATE'),
  };
}

export function audienceLabel(sources: AudienceSource[]): string {
  if (!sources.length) return 'Not chosen yet';
  const named = sources.filter((s) => s.kind === 'list' || s.kind === 'segment').map((s) => s.label);
  const other = sources.filter((s) => s.kind !== 'list' && s.kind !== 'segment').map((s) => (s.kind === 'mobiles' || s.kind === 'customers' ? `${s.label} (${s.count})` : s.label));
  const all = [...named, ...other];
  return all.length > 1 ? `${all[0]} + ${all.length - 1} more` : all[0]!;
}
