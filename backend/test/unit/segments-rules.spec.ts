import { describe, expect, it } from 'vitest';
import { FIELDS, RuleError, compileRules, describeRules, periodCutoff, referencedIds, summariseRules } from '../../src/modules/segments/rules.js';

const ctx = { salesStatuses: ['completed', 'processing'], inactiveDays: 180, newCustomerDays: 30, now: new Date('2026-12-16T06:30:00Z') };
const rules = (...conditions: { field: string; op: string; value?: unknown }[]) => ({ combinator: 'or', groups: [{ combinator: 'and', conditions }] });
const compile = (r: unknown) => compileRules(r, ctx);

describe('compileRules', () => {
  it('returns TRUE for empty rules (all active customers)', () => {
    expect(compile({ groups: [] }).sql.trim()).toBe('TRUE');
  });

  it('compiles state as a case-insensitive list with bound values', () => {
    const s = compile(rules({ field: 'geo.state', op: 'in', value: ['Punjab', 'Haryana'] }));
    expect(s.sql).toMatch(/lower\(/i);
    expect(s.values).toContainEqual(['punjab', 'haryana']);
    expect(s.sql).not.toContain('Punjab'); // values are parameters, never inlined
  });

  it('joins groups with the top-level combinator and conditions with the group combinator', () => {
    const s = compile({
      combinator: 'and',
      groups: [
        { combinator: 'or', conditions: [{ field: 'geo.state', op: 'in', value: ['Punjab'] }, { field: 'geo.state', op: 'in', value: ['Haryana'] }] },
        { combinator: 'and', conditions: [{ field: 'frequency.order_count', op: 'gte', value: 2 }] },
      ],
    });
    expect(s.sql).toMatch(/\) AND \(/);
    expect(s.sql).toMatch(/ OR /);
    expect(s.values).toContain(2);
  });

  it('uses sales statuses for product conditions', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const s = compile(rules({ field: 'products.product', op: 'purchased', value: [id] }));
    expect(s.sql).toMatch(/EXISTS/);
    expect(s.values).toContainEqual(['completed', 'processing']);
    expect(JSON.stringify(s.values)).toContain(id);
  });

  it('supports between for spend with array or object values', () => {
    expect(compile(rules({ field: 'value.total_spend', op: 'between', value: [1000, 5000] })).values).toEqual(expect.arrayContaining([1000, 5000]));
    expect(compile(rules({ field: 'value.total_spend', op: 'between', value: { min: 10, max: 20 } })).values).toEqual(expect.arrayContaining([10, 20]));
  });

  it('treats a date-only "before" as midnight IST', () => {
    const s = compile(rules({ field: 'dates.last_purchase', op: 'before', value: '2026-04-01' }));
    const d = s.values.find((v) => v instanceof Date) as Date;
    expect(d.toISOString()).toBe('2026-03-31T18:30:00.000Z');
  });

  it('custom fields bind the key and value', () => {
    const s = compile(rules({ field: 'class.custom_field', op: 'eq', value: { key: 'dealer', value: 'Ludhiana' } }));
    expect(s.values).toEqual(expect.arrayContaining(['dealer']));
  });

  it('throws a readable RuleError for a condition without a value', () => {
    expect(() => compile(rules({ field: 'geo.state', op: 'in', value: [] }))).toThrow(RuleError);
    expect(() => compile(rules({ field: 'geo.state', op: 'in', value: [] }))).toThrow('Condition 1 (group 1) needs a value.');
  });

  it('rejects unknown fields and operators', () => {
    expect(() => compile(rules({ field: 'geo.planet', op: 'in', value: ['x'] }))).toThrow();
    expect(() => compile(rules({ field: 'geo.state', op: 'gt', value: 3 }))).toThrow();
  });

  it('every catalogued field/operator pair has a compiler', () => {
    for (const f of FIELDS) for (const o of f.operators) {
      try {
        compileRules(rules({ field: f.field, op: o.op, value: undefined }), ctx);
      } catch (e) {
        expect(e).toBeInstanceOf(RuleError);
        expect((e as Error).message).not.toMatch(/unknown|not supported/i);
      }
    }
  });
});

describe('periodCutoff', () => {
  const now = new Date('2026-12-16T00:00:00Z');
  it('handles days, months and years', () => {
    expect(periodCutoff({ n: 10, unit: 'days' }, now).toISOString()).toBe('2026-12-06T00:00:00.000Z');
    expect(periodCutoff({ n: 6, unit: 'months' }, now).toISOString().slice(0, 7)).toBe('2026-06');
    expect(periodCutoff({ n: 1, unit: 'years' }, now).toISOString().slice(0, 4)).toBe('2025');
    expect(periodCutoff(30, now).toISOString()).toBe('2026-11-16T00:00:00.000Z');
  });
  it('rejects zero or negative periods', () => expect(() => periodCutoff({ n: 0 }, now)).toThrow());
});

describe('summaries', () => {
  it('summarises counts', () => {
    expect(summariseRules({ groups: [] })).toBe('All active customers');
    expect(summariseRules(rules({ field: 'geo.state', op: 'in', value: ['Punjab'] }))).toBe('1 condition · 1 group');
  });
  it('describes rules in plain words and lists referenced ids', () => {
    const id = '22222222-2222-4222-8222-222222222222';
    const r = rules({ field: 'geo.state', op: 'in', value: ['Punjab', 'Haryana'] }, { field: 'products.category', op: 'purchased', value: [id] });
    const lines = describeRules(r, { [id]: 'Wheat seeds' });
    expect(lines.join(' ')).toContain('Punjab');
    expect(lines.join(' ')).toContain('Wheat seeds');
    expect(referencedIds(r)).toEqual([id]);
  });
});
