/**
 * Segment rules (M5): JSON condition groups compiled to parameterised SQL.
 *
 * Shape: { combinator: 'or' | 'and', groups: [{ combinator: 'and' | 'or', conditions: [{ field, op, value }] }] }
 * Customers match when the top-level combinator over the groups is true; inside a group the
 * group combinator applies. Every value is bound as a SQL parameter (never concatenated).
 * The predicate is written against the alias `c` (table customers).
 */
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';

export const conditionSchema = z.object({
  field: z.string().min(1),
  op: z.string().min(1),
  value: z.unknown().optional(),
});
export const groupSchema = z.object({
  combinator: z.enum(['and', 'or']).default('and'),
  conditions: z.array(conditionSchema).default([]),
});
export const rulesSchema = z.object({
  combinator: z.enum(['and', 'or']).default('or'),
  groups: z.array(groupSchema).default([]),
});
export type SegmentRules = z.infer<typeof rulesSchema>;
export type Condition = z.infer<typeof conditionSchema>;

export interface RuleContext {
  salesStatuses: string[];
  inactiveDays: number;
  newCustomerDays: number;
  now?: Date;
}

export class RuleError extends Error {
  constructor(
    message: string,
    public readonly group: number,
    public readonly condition: number,
  ) {
    super(message);
  }
}

// ───────────────────────── Field catalogue ─────────────────────────

export type FieldType = 'location' | 'tags' | 'source' | 'money' | 'count' | 'choice' | 'product' | 'date' | 'activity' | 'custom' | 'boolean';

export interface OperatorDef {
  op: string;
  label: string;
  /** shape of `value` the operator expects */
  value: 'list' | 'number' | 'range' | 'period' | 'date' | 'dateRange' | 'month' | 'year' | 'choice' | 'boolean' | 'productList' | 'productListRange' | 'none' | 'customField';
}

export interface FieldDef {
  field: string;
  group: string;
  label: string;
  type: FieldType;
  operators: OperatorDef[];
  /** where the UI gets options: an endpoint or a fixed list */
  options?: { source: string } | { values: { value: string; label: string }[] };
}

const LIST_OPS: OperatorDef[] = [
  { op: 'in', label: 'is any of', value: 'list' },
  { op: 'not_in', label: 'is none of', value: 'list' },
];
const MONEY_OPS: OperatorDef[] = [
  { op: 'gt', label: 'greater than', value: 'number' },
  { op: 'lt', label: 'less than', value: 'number' },
  { op: 'between', label: 'between (min / max)', value: 'range' },
];
const COUNT_OPS: OperatorDef[] = [
  { op: 'eq', label: 'equals', value: 'number' },
  { op: 'gte', label: 'at least', value: 'number' },
  { op: 'lte', label: 'at most', value: 'number' },
  { op: 'between', label: 'between', value: 'range' },
];
const PRODUCT_OPS: OperatorDef[] = [
  { op: 'purchased', label: 'purchased', value: 'productList' },
  { op: 'not_purchased', label: 'not purchased', value: 'productList' },
  { op: 'purchased_between', label: 'purchased in date range', value: 'productListRange' },
];
const DATE_OPS: OperatorDef[] = [
  { op: 'within_last', label: 'within last', value: 'period' },
  { op: 'not_within_last', label: 'not within last', value: 'period' },
  { op: 'between', label: 'between', value: 'dateRange' },
  { op: 'in_month', label: 'in month', value: 'month' },
  { op: 'in_year', label: 'in year', value: 'year' },
  { op: 'before', label: 'before', value: 'date' },
  { op: 'after', label: 'after', value: 'date' },
];

const CONSENT_VALUES = [
  { value: 'OPTED_IN', label: 'Opted in' },
  { value: 'UNVERIFIED', label: 'Unverified' },
  { value: 'OPTED_OUT', label: 'Opted out' },
  { value: 'NOT_GIVEN', label: 'Not given' },
];
const SOURCE_VALUES = [
  { value: 'WOO_REGISTERED', label: 'WooCommerce (registered)' },
  { value: 'WOO_GUEST', label: 'WooCommerce (guest)' },
  { value: 'EXCEL_IMPORT', label: 'Excel import' },
  { value: 'MANUAL', label: 'Manual entry' },
];

export const FILTER_GROUPS = [
  { key: 'geography', label: 'Geography', description: 'State, district, city, PIN code' },
  { key: 'value', label: 'Order value', description: 'Total spend, single order amount, minimum / maximum' },
  { key: 'frequency', label: 'Frequency', description: 'Order count, one-time buyer, repeat buyer' },
  { key: 'products', label: 'Products', description: 'Product, category, variation · purchased / not purchased' },
  { key: 'dates', label: 'Dates', description: 'Date range, month, year, last purchase date' },
  { key: 'activity', label: 'Activity', description: 'New, active, inactive, no orders in selected period' },
  { key: 'classification', label: 'Classification', description: 'Source, tags, crop type, custom fields' },
  { key: 'marketing', label: 'Marketing', description: 'Opt-in, opt-out, valid mobile number' },
];

export const FIELDS: FieldDef[] = [
  { field: 'geo.state', group: 'geography', label: 'State', type: 'location', operators: LIST_OPS, options: { source: '/customers/facets#states' } },
  { field: 'geo.district', group: 'geography', label: 'District', type: 'location', operators: LIST_OPS, options: { source: '/customers/facets#districts' } },
  { field: 'geo.city', group: 'geography', label: 'City / village', type: 'location', operators: LIST_OPS },
  { field: 'geo.pincode', group: 'geography', label: 'PIN code', type: 'location', operators: LIST_OPS },
  { field: 'value.total_spend', group: 'value', label: 'Total spend (₹)', type: 'money', operators: MONEY_OPS },
  { field: 'value.single_order', group: 'value', label: 'Single order amount (₹)', type: 'money', operators: MONEY_OPS },
  { field: 'frequency.order_count', group: 'frequency', label: 'Order count', type: 'count', operators: COUNT_OPS },
  {
    field: 'frequency.buyer_type',
    group: 'frequency',
    label: 'Buyer type',
    type: 'choice',
    operators: [{ op: 'is', label: 'is', value: 'choice' }],
    options: { values: [{ value: 'one_time', label: 'One-time buyer' }, { value: 'repeat', label: 'Repeat buyer' }, { value: 'never', label: 'Never purchased' }] },
  },
  { field: 'products.product', group: 'products', label: 'Product', type: 'product', operators: PRODUCT_OPS, options: { source: '/products' } },
  { field: 'products.category', group: 'products', label: 'Category', type: 'product', operators: PRODUCT_OPS, options: { source: '/products/categories' } },
  { field: 'products.variation', group: 'products', label: 'Variation', type: 'product', operators: PRODUCT_OPS, options: { source: '/products/:id/variations' } },
  { field: 'dates.last_purchase', group: 'dates', label: 'Last purchase date', type: 'date', operators: DATE_OPS },
  { field: 'dates.first_purchase', group: 'dates', label: 'First purchase date', type: 'date', operators: DATE_OPS },
  { field: 'dates.order_date', group: 'dates', label: 'Has an order dated', type: 'date', operators: DATE_OPS.filter((o) => o.op !== 'not_within_last') },
  {
    field: 'activity.status',
    group: 'activity',
    label: 'Status',
    type: 'activity',
    operators: [
      { op: 'is', label: 'is', value: 'choice' },
      { op: 'no_orders_in_period', label: 'has no orders in period', value: 'period' },
    ],
    options: { values: [{ value: 'new', label: 'New' }, { value: 'active', label: 'Active' }, { value: 'inactive', label: 'Inactive' }] },
  },
  { field: 'class.source', group: 'classification', label: 'Source', type: 'source', operators: LIST_OPS, options: { values: SOURCE_VALUES } },
  { field: 'class.tags', group: 'classification', label: 'Tags', type: 'tags', operators: LIST_OPS, options: { source: '/customers/facets#tags' } },
  {
    field: 'class.crop_type',
    group: 'classification',
    label: 'Crop type',
    type: 'tags',
    operators: [
      { op: 'in', label: 'includes any of', value: 'list' },
      { op: 'not_in', label: 'includes none of', value: 'list' },
    ],
    options: { source: '/customers/facets#crops' },
  },
  {
    field: 'class.custom_field',
    group: 'classification',
    label: 'Custom field',
    type: 'custom',
    operators: [
      { op: 'eq', label: 'equals', value: 'customField' },
      { op: 'neq', label: 'does not equal', value: 'customField' },
      { op: 'in', label: 'is any of', value: 'customField' },
      { op: 'gt', label: 'greater than', value: 'customField' },
      { op: 'lt', label: 'less than', value: 'customField' },
      { op: 'contains', label: 'contains', value: 'customField' },
      { op: 'is_set', label: 'has a value', value: 'customField' },
      { op: 'is_empty', label: 'is empty', value: 'customField' },
    ],
    options: { source: '/customers/facets#customFields' },
  },
  { field: 'marketing.consent', group: 'marketing', label: 'Consent', type: 'choice', operators: [{ op: 'in', label: 'is', value: 'list' }, { op: 'not_in', label: 'is not', value: 'list' }], options: { values: CONSENT_VALUES } },
  { field: 'marketing.mobile_valid', group: 'marketing', label: 'Mobile number', type: 'boolean', operators: [{ op: 'is', label: 'is', value: 'boolean' }], options: { values: [{ value: 'true', label: 'Valid' }, { value: 'false', label: 'Invalid or missing' }] } },
  { field: 'marketing.suppressed', group: 'marketing', label: 'Suppression list', type: 'boolean', operators: [{ op: 'is', label: 'is', value: 'boolean' }], options: { values: [{ value: 'false', label: 'Not suppressed' }, { value: 'true', label: 'Suppressed' }] } },
];

const FIELD_MAP = new Map(FIELDS.map((f) => [f.field, f]));

// ───────────────────────── Value helpers ─────────────────────────

const sql = Prisma.sql;

function fail(msg: string): never {
  throw new Error(msg);
}

function asList(v: unknown): string[] {
  const arr = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : v === undefined || v === null ? [] : [v];
  const out = arr.map((x) => String(x).trim()).filter(Boolean);
  if (!out.length) fail('needs a value');
  return out;
}

function asNumber(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(/[,₹\s]/g, ''));
  if (v === '' || v === null || v === undefined || !Number.isFinite(n)) fail('needs a number');
  return n;
}

function asRange(v: unknown): [number, number] {
  let a: unknown;
  let b: unknown;
  if (Array.isArray(v)) [a, b] = v;
  else if (v && typeof v === 'object') ({ min: a, max: b } = v as { min?: unknown; max?: unknown });
  else fail('needs a minimum and maximum');
  const lo = asNumber(a);
  const hi = asNumber(b);
  if (lo > hi) fail('minimum is greater than maximum');
  return [lo, hi];
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Date-only strings are read as India Standard Time days. */
function asDate(v: unknown): Date {
  const raw = String(v ?? '').trim();
  const d = DATE_ONLY.test(raw) ? new Date(`${raw}T00:00:00+05:30`) : new Date(raw);
  if (!raw || Number.isNaN(d.getTime())) fail('needs a valid date');
  return d;
}

/** End of the given day when a date-only string was passed; otherwise the exact time. */
function asDateEnd(v: unknown): Date {
  const d = asDate(v);
  return DATE_ONLY.test(String(v ?? '').trim()) ? new Date(d.getTime() + 86399999) : d;
}

function asDateRange(v: unknown): [Date, Date] {
  let a: unknown;
  let b: unknown;
  if (Array.isArray(v)) [a, b] = v;
  else if (v && typeof v === 'object') ({ from: a, to: b } = v as { from?: unknown; to?: unknown });
  else fail('needs a start and end date');
  const from = asDate(a);
  const to = asDateEnd(b);
  if (from > to) fail('start date is after end date');
  return [from, to];
}

/** {n, unit: 'days'|'months'} or a number of days → the cutoff date */
export function periodCutoff(v: unknown, now: Date): Date {
  let n: number;
  let unit = 'days';
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    n = asNumber((v as { n?: unknown }).n);
    unit = String((v as { unit?: unknown }).unit ?? 'days');
  } else {
    n = asNumber(v);
  }
  if (n <= 0) fail('needs a period greater than zero');
  const d = new Date(now);
  if (unit === 'months') d.setMonth(d.getMonth() - n);
  else if (unit === 'years') d.setFullYear(d.getFullYear() - n);
  else d.setTime(d.getTime() - n * 86400000);
  return d;
}

function asMonth(v: unknown): { month: number; year?: number } {
  if (v && typeof v === 'object') {
    const month = asNumber((v as { month?: unknown }).month);
    const y = (v as { year?: unknown }).year;
    if (month < 1 || month > 12) fail('needs a month between 1 and 12');
    return { month, year: y === undefined || y === null || y === '' ? undefined : asNumber(y) };
  }
  const month = asNumber(v);
  if (month < 1 || month > 12) fail('needs a month between 1 and 12');
  return { month };
}

function asBool(v: unknown): boolean {
  if (v === true || v === 'true' || v === 1 || v === '1') return true;
  if (v === false || v === 'false' || v === 0 || v === '0') return false;
  if (Array.isArray(v) && v.length === 1) return asBool(v[0]);
  return fail('needs yes or no');
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function asUuidList(v: unknown): string[] {
  const raw = v && typeof v === 'object' && !Array.isArray(v) ? (v as { ids?: unknown }).ids : v;
  const ids = asList(raw);
  if (ids.some((i) => !UUID.test(i))) fail('has an invalid product, category or variation id');
  return ids;
}

// ───────────────────────── Compiler ─────────────────────────

/** Column for a date field against which date operators apply. */
function datePredicate(col: Prisma.Sql, op: string, value: unknown, now: Date): Prisma.Sql {
  switch (op) {
    case 'within_last':
      return sql`${col} >= ${periodCutoff(value, now)}`;
    case 'not_within_last':
      return sql`(${col} IS NULL OR ${col} < ${periodCutoff(value, now)})`;
    case 'between': {
      const [from, to] = asDateRange(value);
      return sql`${col} BETWEEN ${from} AND ${to}`;
    }
    case 'before':
      return sql`${col} < ${asDate(value)}`;
    case 'after':
      return sql`${col} > ${asDateEnd(value)}`;
    case 'in_month': {
      const m = asMonth(value);
      return m.year
        ? sql`(EXTRACT(MONTH FROM ${col} AT TIME ZONE 'Asia/Kolkata') = ${m.month} AND EXTRACT(YEAR FROM ${col} AT TIME ZONE 'Asia/Kolkata') = ${m.year})`
        : sql`EXTRACT(MONTH FROM ${col} AT TIME ZONE 'Asia/Kolkata') = ${m.month}`;
    }
    case 'in_year':
      return sql`EXTRACT(YEAR FROM ${col} AT TIME ZONE 'Asia/Kolkata') = ${asNumber(value && typeof value === 'object' ? (value as { year?: unknown }).year : value)}`;
    default:
      return fail(`operator "${op}" is not supported for dates`);
  }
}

function moneyPredicate(col: Prisma.Sql, op: string, value: unknown): Prisma.Sql {
  switch (op) {
    case 'gt':
      return sql`${col} > ${asNumber(value)}`;
    case 'lt':
      return sql`${col} < ${asNumber(value)}`;
    case 'gte':
      return sql`${col} >= ${asNumber(value)}`;
    case 'lte':
      return sql`${col} <= ${asNumber(value)}`;
    case 'eq':
      return sql`${col} = ${asNumber(value)}`;
    case 'between': {
      const [lo, hi] = asRange(value);
      return sql`${col} BETWEEN ${lo} AND ${hi}`;
    }
    default:
      return fail(`operator "${op}" is not supported here`);
  }
}

function listPredicate(col: Prisma.Sql, op: string, value: unknown, lower = false): Prisma.Sql {
  const vals = asList(value).map((v) => (lower ? v.toLowerCase() : v));
  const expr = lower ? sql`lower(${col})` : col;
  if (op === 'in') return sql`${expr} = ANY(${vals}::text[])`;
  if (op === 'not_in') return sql`(${col} IS NULL OR NOT (${expr} = ANY(${vals}::text[])))`;
  return fail(`operator "${op}" is not supported here`);
}

function salesOrder(ctx: RuleContext) {
  return sql`o."customerId" = c.id AND o.status = ANY(${ctx.salesStatuses}::text[])`;
}

function productPredicate(field: string, op: string, value: unknown, ctx: RuleContext): Prisma.Sql {
  const ids = asUuidList(value);
  const itemMatch =
    field === 'products.product'
      ? sql`oi."productId" = ANY(${ids}::uuid[])`
      : field === 'products.category'
        ? sql`oi."productId" IN (SELECT pcl."productId" FROM product_category_links pcl WHERE pcl."categoryId" = ANY(${ids}::uuid[]))`
        : sql`oi."variationId" = ANY(${ids}::uuid[])`;
  let dateMatch = Prisma.empty;
  if (op === 'purchased_between') {
    const [from, to] = asDateRange(value && typeof value === 'object' && !Array.isArray(value) ? value : fail('needs a date range'));
    dateMatch = sql` AND o."placedAt" BETWEEN ${from} AND ${to}`;
  }
  const exists = sql`EXISTS (SELECT 1 FROM orders o JOIN order_items oi ON oi."orderId" = o.id WHERE ${salesOrder(ctx)} AND ${itemMatch}${dateMatch})`;
  if (op === 'purchased' || op === 'purchased_between') return exists;
  if (op === 'not_purchased') return sql`NOT ${exists}`;
  return fail(`operator "${op}" is not supported for products`);
}

function customFieldPredicate(op: string, value: unknown): Prisma.Sql {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('needs a custom field');
  const v = value as { key?: unknown; value?: unknown };
  const key = String(v.key ?? '').trim();
  if (!key) fail('needs a custom field');
  const text = sql`(c."customFields" ->> ${key})`;
  const json = sql`(c."customFields" -> ${key})`;
  const num = sql`(CASE WHEN ${text} ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN ${text}::numeric END)`;
  switch (op) {
    case 'is_set':
      return sql`(${text} IS NOT NULL AND ${text} <> '' AND ${json} <> '[]'::jsonb)`;
    case 'is_empty':
      return sql`(${text} IS NULL OR ${text} = '' OR ${json} = '[]'::jsonb)`;
    case 'eq':
      return sql`(lower(${text}) = lower(${String(asList(v.value)[0])}) OR ${json} ? ${String(asList(v.value)[0])})`;
    case 'neq':
      return sql`NOT (coalesce(lower(${text}) = lower(${String(asList(v.value)[0])}), false) OR coalesce(${json} ? ${String(asList(v.value)[0])}, false))`;
    case 'in':
      return sql`${json} ?| ${asList(v.value)}::text[]`;
    case 'contains':
      return sql`${text} ILIKE ${'%' + String(asList(v.value)[0]).replace(/[%_\\]/g, (m) => '\\' + m) + '%'}`;
    case 'gt':
      return sql`${num} > ${asNumber(v.value)}`;
    case 'lt':
      return sql`${num} < ${asNumber(v.value)}`;
    default:
      return fail(`operator "${op}" is not supported for custom fields`);
  }
}

export function compileCondition(cond: Condition, ctx: RuleContext): Prisma.Sql {
  const now = ctx.now ?? new Date();
  const { field, op, value } = cond;
  const def = FIELD_MAP.get(field);
  if (!def) fail(`uses an unknown field "${field}"`);
  if (!def.operators.some((o) => o.op === op)) fail(`uses operator "${op}" which "${def.label}" does not support`);

  switch (field) {
    case 'geo.state':
      return listPredicate(sql`c.state`, op, value, true);
    case 'geo.district':
      return listPredicate(sql`c.district`, op, value, true);
    case 'geo.city':
      return listPredicate(sql`c.city`, op, value, true);
    case 'geo.pincode':
      return listPredicate(sql`c.pincode`, op, value);
    case 'value.total_spend':
      return moneyPredicate(sql`c."totalSpend"`, op, value);
    case 'value.single_order':
      return sql`EXISTS (SELECT 1 FROM orders o WHERE ${salesOrder(ctx)} AND ${moneyPredicate(sql`o.total`, op, value)})`;
    case 'frequency.order_count':
      return moneyPredicate(sql`c."orderCount"`, op, value);
    case 'frequency.buyer_type': {
      const t = asList(value)[0];
      if (t === 'one_time') return sql`c."orderCount" = 1`;
      if (t === 'repeat') return sql`c."orderCount" >= 2`;
      if (t === 'never') return sql`c."orderCount" = 0`;
      return fail('needs one-time, repeat or never');
    }
    case 'products.product':
    case 'products.category':
    case 'products.variation':
      return productPredicate(field, op, value, ctx);
    case 'dates.last_purchase':
      return datePredicate(sql`c."lastOrderAt"`, op, value, now);
    case 'dates.first_purchase':
      return datePredicate(sql`c."firstOrderAt"`, op, value, now);
    case 'dates.order_date':
      return sql`EXISTS (SELECT 1 FROM orders o WHERE ${salesOrder(ctx)} AND ${datePredicate(sql`o."placedAt"`, op, value, now)})`;
    case 'activity.status': {
      if (op === 'no_orders_in_period') {
        const cutoff = periodCutoff(value, now);
        return sql`(c."lastOrderAt" IS NULL OR c."lastOrderAt" < ${cutoff})`;
      }
      const s = asList(value)[0];
      const inactiveCutoff = new Date(now.getTime() - ctx.inactiveDays * 86400000);
      if (s === 'new') return sql`c."firstOrderAt" >= ${new Date(now.getTime() - ctx.newCustomerDays * 86400000)}`;
      if (s === 'active') return sql`coalesce(c."lastOrderAt", c."createdAt") >= ${inactiveCutoff}`;
      if (s === 'inactive') return sql`coalesce(c."lastOrderAt", c."createdAt") < ${inactiveCutoff}`;
      return fail('needs new, active or inactive');
    }
    case 'class.source':
      return listPredicate(sql`c.source::text`, op, value);
    case 'class.tags': {
      const names = asList(value).map((v) => v.toLowerCase());
      const exists = sql`EXISTS (SELECT 1 FROM customer_tags ct JOIN tags t ON t.id = ct."tagId" WHERE ct."customerId" = c.id AND lower(t.name) = ANY(${names}::text[]))`;
      return op === 'in' ? exists : sql`NOT ${exists}`;
    }
    case 'class.crop_type': {
      const crops = asList(value).map((v) => v.toLowerCase());
      const exists = sql`EXISTS (SELECT 1 FROM unnest(c."cropTypes") AS crop WHERE lower(crop) = ANY(${crops}::text[]))`;
      return op === 'in' ? exists : sql`NOT ${exists}`;
    }
    case 'class.custom_field':
      return customFieldPredicate(op, value);
    case 'marketing.consent':
      return listPredicate(sql`c."consentStatus"::text`, op, value);
    case 'marketing.mobile_valid':
      return asBool(value) ? sql`(c.mobile IS NOT NULL AND c."mobileValid")` : sql`(c.mobile IS NULL OR NOT c."mobileValid")`;
    case 'marketing.suppressed': {
      const exists = sql`EXISTS (SELECT 1 FROM suppressions s WHERE s.mobile = c.mobile)`;
      return asBool(value) ? exists : sql`NOT ${exists}`;
    }
    default:
      return fail(`uses an unknown field "${field}"`);
  }
}

/**
 * Compiles rules to a boolean SQL predicate over alias `c`. Empty rules match everyone.
 * Throws RuleError naming the group and condition ("Condition 3 needs a value…").
 */
export function compileRules(input: unknown, ctx: RuleContext): Prisma.Sql {
  const rules = rulesSchema.parse(input ?? {});
  const groups: Prisma.Sql[] = [];
  let conditionNo = 0;
  rules.groups.forEach((g, gi) => {
    const parts: Prisma.Sql[] = [];
    g.conditions.forEach((cond, ci) => {
      conditionNo++;
      try {
        parts.push(compileCondition(cond, ctx));
      } catch (e) {
        throw new RuleError(`Condition ${conditionNo} (group ${gi + 1}) ${(e as Error).message}.`, gi, ci);
      }
    });
    if (parts.length) groups.push(sql`(${Prisma.join(parts, g.combinator === 'or' ? ' OR ' : ' AND ')})`);
  });
  if (!groups.length) return sql`TRUE`;
  return sql`(${Prisma.join(groups, rules.combinator === 'and' ? ' AND ' : ' OR ')})`;
}

/** Short summary for tables, e.g. "4 conditions · 2 groups". */
export function summariseRules(input: unknown): string {
  const rules = rulesSchema.safeParse(input ?? {});
  if (!rules.success) return 'Invalid rules';
  const groups = rules.data.groups.filter((g) => g.conditions.length);
  const n = groups.reduce((s, g) => s + g.conditions.length, 0);
  if (!n) return 'All active customers';
  return `${n} condition${n === 1 ? '' : 's'} · ${groups.length} group${groups.length === 1 ? '' : 's'}`;
}

/** Plain-English lines, e.g. "State is any of Punjab, Haryana". */
export function describeRules(input: unknown, names: Record<string, string> = {}): string[] {
  const rules = rulesSchema.safeParse(input ?? {});
  if (!rules.success) return [];
  return rules.data.groups
    .filter((g) => g.conditions.length)
    .map((g, i) => {
      const parts = g.conditions.map((c) => {
        const def = FIELD_MAP.get(c.field);
        const opLabel = def?.operators.find((o) => o.op === c.op)?.label ?? c.op;
        return `${def?.label ?? c.field} ${opLabel} ${describeValue(c.value, names)}`.trim();
      });
      return `Group ${i + 1}: ${parts.join(g.combinator === 'or' ? ' OR ' : ' AND ')}`;
    });
}

function describeValue(v: unknown, names: Record<string, string>): string {
  if (v === undefined || v === null) return '';
  if (Array.isArray(v)) return v.map((x) => names[String(x)] ?? String(x)).join(', ');
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if ('ids' in o) return `${describeValue(o.ids, names)}${o.from ? ` between ${String(o.from)} and ${String(o.to)}` : ''}`;
    if ('n' in o) return `${String(o.n)} ${String(o.unit ?? 'days')}`;
    if ('min' in o) return `${String(o.min)} and ${String(o.max)}`;
    if ('from' in o) return `${String(o.from)} and ${String(o.to)}`;
    if ('key' in o) return `${String(o.key)} ${describeValue(o.value, names)}`;
    if ('month' in o) return `${String(o.month)}${o.year ? `/${String(o.year)}` : ''}`;
    return JSON.stringify(o);
  }
  return String(v);
}

/** All product/category/variation ids referenced by the rules (for name lookups). */
export function referencedIds(input: unknown): string[] {
  const rules = rulesSchema.safeParse(input ?? {});
  if (!rules.success) return [];
  const out = new Set<string>();
  for (const g of rules.data.groups)
    for (const c of g.conditions)
      if (c.field.startsWith('products.')) {
        const v = c.value && typeof c.value === 'object' && !Array.isArray(c.value) ? (c.value as { ids?: unknown }).ids : c.value;
        if (Array.isArray(v)) v.forEach((x) => out.add(String(x)));
      }
  return [...out];
}
