/**
 * Pure helpers for sales and customer reports. Months are calendar months in India time (IST, UTC+5:30).
 */

const IST_MS = 330 * 60000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** YYYY-MM of a UTC instant in IST. */
export function istMonthKey(d: Date): string {
  const x = new Date(d.getTime() + IST_MS);
  return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** All YYYY-MM keys from the month of `from` to the month of `to`, inclusive (IST). */
export function monthKeys(from: Date, to: Date): string[] {
  const out: string[] = [];
  const a = new Date(from.getTime() + IST_MS);
  const b = new Date(to.getTime() + IST_MS);
  let y = a.getUTCFullYear();
  let m = a.getUTCMonth();
  const endY = b.getUTCFullYear();
  const endM = b.getUTCMonth();
  while (y < endY || (y === endY && m <= endM)) {
    out.push(`${y}-${String(m + 1).padStart(2, '0')}`);
    m++;
    if (m > 11) {
      m = 0;
      y++;
    }
    if (out.length > 240) break;
  }
  return out;
}

export function monthLabel(key: string, withYear = false): string {
  const [y, m] = key.split('-');
  const label = MONTHS[Number(m) - 1] ?? key;
  return withYear ? `${label} ${y}` : label;
}

/** Start of the IST day containing `d`, as a UTC instant. */
export function istStartOfDay(d: Date): Date {
  const x = new Date(d.getTime() + IST_MS);
  return new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate()) - IST_MS);
}

/** End of the IST day containing `d` (last millisecond), as a UTC instant. */
export function istEndOfDay(d: Date): Date {
  return new Date(istStartOfDay(d).getTime() + 86400000 - 1);
}

/** Start of the IST month `monthsBack` months before the month of `d`. */
export function istMonthStart(d: Date, monthsBack = 0): Date {
  const x = new Date(d.getTime() + IST_MS);
  return new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() - monthsBack, 1) - IST_MS);
}

export type RefundMode = 'REFUND_MONTH' | 'ORIGINAL_MONTH';

export interface MonthOrders {
  month: string;
  orders: number;
  gross: number; // sum of order totals placed in the month
  refundedOnThese: number; // refunds recorded against orders placed in the month
}
export interface MonthRefunds {
  month: string;
  refunds: number; // refunds issued during the month
}

/**
 * Net sales per month under the agreed refund rule:
 * ORIGINAL_MONTH deducts a refund from the month the order was placed;
 * REFUND_MONTH deducts it in the month the refund happened.
 */
export function combineMonthly(keys: string[], orders: MonthOrders[], refunds: MonthRefunds[], mode: RefundMode) {
  const o = new Map(orders.map((r) => [r.month, r]));
  const rf = new Map(refunds.map((r) => [r.month, r.refunds]));
  return keys.map((k) => {
    const row = o.get(k);
    const gross = row?.gross ?? 0;
    const deduction = mode === 'ORIGINAL_MONTH' ? (row?.refundedOnThese ?? 0) : (rf.get(k) ?? 0);
    return { month: k, label: monthLabel(k), sales: round2(gross - deduction), orders: row?.orders ?? 0 };
  });
}

export function netSales(gross: number, refundedOnPeriodOrders: number, refundsIssuedInPeriod: number, mode: RefundMode) {
  return round2(gross - (mode === 'ORIGINAL_MONTH' ? refundedOnPeriodOrders : refundsIssuedInPeriod));
}

export function pct(part: number, whole: number, digits = 1): number {
  if (!whole) return 0;
  const f = 10 ** digits;
  return Math.round((part / whole) * 100 * f) / f;
}

export function round2(n: number) {
  return Math.round(n * 100) / 100;
}

/** Percentage change from previous to current; null when there is no previous value. */
export function changePct(current: number, previous: number): number | null {
  if (!previous) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

export const ORDER_BUCKETS = [
  { key: '1', label: '1 order', min: 1, max: 1 },
  { key: '2-3', label: '2–3 orders', min: 2, max: 3 },
  { key: '4-9', label: '4–9 orders', min: 4, max: 9 },
  { key: '10+', label: '10+ orders', min: 10, max: Number.MAX_SAFE_INTEGER },
] as const;

export function bucketFor(orderCount: number): string | null {
  return ORDER_BUCKETS.find((b) => orderCount >= b.min && orderCount <= b.max)?.key ?? null;
}

/** Splits states into the top N plus one "Other states (n)" row. */
export function topWithOther<T extends { label: string; count: number }>(rows: T[], top: number) {
  const sorted = [...rows].sort((a, b) => b.count - a.count);
  const head = sorted.slice(0, top).map((r) => ({ label: r.label, count: r.count, other: false }));
  const rest = sorted.slice(top);
  if (rest.length) head.push({ label: `Other states (${rest.length})`, count: rest.reduce((n, r) => n + r.count, 0), other: true });
  return head;
}
