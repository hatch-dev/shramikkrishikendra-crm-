/** Template variable mapping and rendering (pure; unit-tested). */
import { z } from 'zod';

export const VARIABLE_SOURCES = ['customer.first_name', 'customer.full_name', 'customer.district', 'customer.state', 'customer.city', 'static', 'product_link'] as const;
export type VariableSource = (typeof VARIABLE_SOURCES)[number];

export const SOURCE_LABELS: Record<VariableSource, string> = {
  'customer.first_name': 'Customer first name',
  'customer.full_name': 'Customer full name',
  'customer.district': 'Customer district',
  'customer.state': 'Customer state',
  'customer.city': 'Customer city',
  static: 'Fixed text',
  product_link: 'Product link',
};

export const variableSpec = z.object({
  /** placeholder number: {{1}} → 1 */
  index: z.number().int().min(1).max(20),
  target: z.enum(['body', 'button']).default('body'),
  /** for target "button": position of the URL button in the template (0-based) */
  buttonIndex: z.number().int().min(0).max(9).optional(),
  source: z.enum(VARIABLE_SOURCES),
  value: z.string().max(1000).optional().nullable(),
  fallback: z.string().max(200).optional().nullable(),
});
export type VariableSpec = z.infer<typeof variableSpec>;

export interface VariableCustomer {
  fullName?: string | null;
  district?: string | null;
  state?: string | null;
  city?: string | null;
}

export function firstName(full: string | null | undefined): string {
  const parts = (full ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '';
  // Skip honorifics so "Sh. Harjit Singh" greets "Harjit".
  const skip = /^(mr|mrs|ms|dr|sh|shri|smt|sri|kumari)\.?$/i;
  return parts.find((p) => !skip.test(p)) ?? parts[0]!;
}

export function resolveValue(spec: VariableSpec, c: VariableCustomer | null): string {
  let v = '';
  switch (spec.source) {
    case 'customer.first_name':
      v = firstName(c?.fullName);
      break;
    case 'customer.full_name':
      v = (c?.fullName ?? '').trim();
      break;
    case 'customer.district':
      v = (c?.district ?? '').trim();
      break;
    case 'customer.state':
      v = (c?.state ?? '').trim();
      break;
    case 'customer.city':
      v = (c?.city ?? '').trim();
      break;
    case 'static':
    case 'product_link':
      v = (spec.value ?? '').trim();
      break;
  }
  return v || (spec.fallback ?? '').trim();
}

export interface RenderedVariables {
  body: string[];
  buttons: { index: number; text: string }[];
  /** placeholders that resolved to an empty value (no data and no fallback) */
  empty: string[];
}

/** Resolves every mapped variable for one customer. Body values come back ordered by index. */
export function renderVariables(specs: VariableSpec[], c: VariableCustomer | null, bodyVariableCount: number): RenderedVariables {
  const body: string[] = [];
  const empty: string[] = [];
  for (let i = 1; i <= bodyVariableCount; i++) {
    const spec = specs.find((s) => s.target === 'body' && s.index === i);
    const v = spec ? resolveValue(spec, c) : '';
    if (!v) empty.push(`{{${i}}}`);
    body.push(v);
  }
  const buttons = specs
    .filter((s) => s.target === 'button')
    .map((s) => {
      const text = resolveValue(s, c);
      if (!text) empty.push(`button ${s.buttonIndex ?? 0} {{${s.index}}}`);
      return { index: s.buttonIndex ?? 0, text };
    });
  return { body, buttons, empty };
}

/** Fills {{n}} placeholders; unmapped ones stay visible so the preview shows the gap. */
export function renderBody(bodyText: string, values: string[]): string {
  return bodyText.replace(/\{\{\s*(\d+)\s*\}\}/g, (m, n: string) => {
    const v = values[Number(n) - 1];
    return v ? v : m;
  });
}

export interface TemplateShape {
  variableCount: number;
  buttons: { type?: string; dynamicUrl?: boolean }[];
}

/** Problems with a mapping, in plain words. Empty array = complete. */
export function mappingProblems(specs: VariableSpec[], t: TemplateShape): string[] {
  const problems: string[] = [];
  for (let i = 1; i <= t.variableCount; i++) {
    const s = specs.find((x) => x.target === 'body' && x.index === i);
    if (!s) problems.push(`Variable {{${i}}} is not mapped.`);
    else if ((s.source === 'static' || s.source === 'product_link') && !s.value?.trim()) problems.push(`Variable {{${i}}} needs a value.`);
  }
  for (const s of specs) if (s.target === 'body' && s.index > t.variableCount) problems.push(`Variable {{${s.index}}} does not exist in this template.`);
  t.buttons.forEach((b, i) => {
    if (!b.dynamicUrl) return;
    const s = specs.find((x) => x.target === 'button' && (x.buttonIndex ?? 0) === i);
    if (!s) problems.push(`The link in button ${i + 1} needs a value.`);
    else if ((s.source === 'static' || s.source === 'product_link') && !s.value?.trim()) problems.push(`The link in button ${i + 1} needs a value.`);
  });
  return problems;
}
