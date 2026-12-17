import { describe, expect, it } from 'vitest';
import { bucketFor, changePct, combineMonthly, istEndOfDay, istMonthKey, istMonthStart, istStartOfDay, monthKeys, monthLabel, netSales, pct, topWithOther } from '../../src/modules/reports/report-math.js';

describe('IST dates', () => {
  it('buckets by India time, not UTC', () => {
    // 31 Jan 2026 20:00 UTC is 1 Feb 01:30 IST
    expect(istMonthKey(new Date('2026-01-31T20:00:00Z'))).toBe('2026-02');
    expect(istMonthKey(new Date('2026-01-31T18:00:00Z'))).toBe('2026-01');
  });
  it('gives IST day and month boundaries as UTC instants', () => {
    const d = new Date('2026-12-16T10:00:00Z');
    expect(istStartOfDay(d).toISOString()).toBe('2026-12-15T18:30:00.000Z');
    expect(istEndOfDay(d).toISOString()).toBe('2026-12-16T18:29:59.999Z');
    expect(istMonthStart(d).toISOString()).toBe('2026-11-30T18:30:00.000Z');
    expect(istMonthStart(d, 11).toISOString()).toBe('2025-12-31T18:30:00.000Z');
  });
  it('lists month keys across a year boundary', () => {
    expect(monthKeys(new Date('2025-11-10T00:00:00Z'), new Date('2026-02-01T00:00:00Z'))).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
    expect(monthLabel('2026-02')).toBe('Feb');
    expect(monthLabel('2026-02', true)).toBe('Feb 2026');
  });
});

describe('refund rule', () => {
  const keys = ['2026-01', '2026-02'];
  // A ₹10,000 order in January, refunded ₹3,000 in February.
  const orders = [{ month: '2026-01', orders: 1, gross: 10000, refundedOnThese: 3000 }];
  const refunds = [{ month: '2026-02', refunds: 3000 }];
  it('ORIGINAL_MONTH deducts from the month the order was placed', () => {
    expect(combineMonthly(keys, orders, refunds, 'ORIGINAL_MONTH').map((r) => r.sales)).toEqual([7000, 0]);
  });
  it('REFUND_MONTH deducts in the month the refund was issued', () => {
    expect(combineMonthly(keys, orders, refunds, 'REFUND_MONTH').map((r) => r.sales)).toEqual([10000, -3000]);
  });
  it('netSales follows the same rule', () => {
    expect(netSales(10000, 3000, 500, 'ORIGINAL_MONTH')).toBe(7000);
    expect(netSales(10000, 3000, 500, 'REFUND_MONTH')).toBe(9500);
  });
  it('fills months with no orders with zero', () => {
    expect(combineMonthly(['2026-03'], [], [], 'REFUND_MONTH')).toEqual([{ month: '2026-03', label: 'Mar', sales: 0, orders: 0 }]);
  });
});

describe('percentages and buckets', () => {
  it('pct and changePct', () => {
    expect(pct(2610, 2755)).toBe(94.7);
    expect(pct(1944, 2755)).toBe(70.6);
    expect(pct(1, 0)).toBe(0);
    expect(changePct(120, 100)).toBe(20);
    expect(changePct(80, 100)).toBe(-20);
    expect(changePct(5, 0)).toBeNull();
  });
  it.each([
    [0, null],
    [1, '1'],
    [3, '2-3'],
    [9, '4-9'],
    [10, '10+'],
    [250, '10+'],
  ])('bucketFor(%s) = %s', (n, b) => expect(bucketFor(n)).toBe(b));
  it('topWithOther keeps the top N and groups the rest', () => {
    const rows = [
      { label: 'Haryana', count: 30 },
      { label: 'Punjab', count: 50 },
      { label: 'Gujarat', count: 5 },
      { label: 'Rajasthan', count: 7 },
    ];
    expect(topWithOther(rows, 2)).toEqual([
      { label: 'Punjab', count: 50, other: false },
      { label: 'Haryana', count: 30, other: false },
      { label: 'Other states (2)', count: 12, other: true },
    ]);
    expect(topWithOther(rows, 10)).toHaveLength(4);
  });
});
