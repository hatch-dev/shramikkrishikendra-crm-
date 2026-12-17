import * as Popover from '@radix-ui/react-popover';
import { useQuery } from '@tanstack/react-query';
import { AlertCircle, ChevronDown, Plus, Trash2, X } from 'lucide-react';
import { createContext, useContext, useMemo, useState } from 'react';
import { api, type Page } from '@/lib/api';
import { MONTH_NAMES } from '@/lib/format';
import { cn } from '@/lib/utils';
import { Button, Checkbox, Input, Segmented, Select, TagInput } from '@/components/ui';
import { newCondition, newGroup, type Condition, type FieldCatalogue, type FieldDef, type Group, type OperatorDef, type Rules } from './types';

// ───────────────────────── Option sources ─────────────────────────

interface Facets {
  states: { value: string; count: number }[];
  districts: { state: string | null; value: string; count: number }[];
  tags: string[];
  crops: string[];
  customFields: { key: string; label: string; type: string; options: string[] }[];
}
interface ProductLite {
  id: string;
  name: string;
  sku: string | null;
  categories: { id: string; name: string }[];
}
interface CategoryLite {
  id: string;
  name: string;
  productCount: number;
}

export function useFieldCatalogue() {
  return useQuery({ queryKey: ['segments', 'fields'], queryFn: () => api<FieldCatalogue>('/segments/fields'), staleTime: Infinity });
}
export function useFacets() {
  return useQuery({ queryKey: ['customers', 'facets'], queryFn: () => api<Facets>('/customers/facets'), staleTime: 5 * 60_000 });
}
export function useProducts() {
  return useQuery({ queryKey: ['products', 'picker'], queryFn: () => api<Page<ProductLite>>('/products', { query: { pageSize: 200, sort: 'name' } }), staleTime: 5 * 60_000 });
}
export function useCategories() {
  return useQuery({ queryKey: ['products', 'categories'], queryFn: () => api<CategoryLite[]>('/products/categories'), staleTime: 5 * 60_000 });
}

export interface Opt {
  value: string;
  label: string;
  hint?: string;
}

// ───────────────────────── Chip picker ─────────────────────────

/** Labels for ids not (yet) in the option list, e.g. a product name passed in the URL. */
export const ExtraLabelsContext = createContext<Record<string, string>>({});

/** Multi-select shown as chips inside a field-like box (as in the wireframe). */
export function ChipPicker({ options, value, onChange, placeholder = 'Choose values', ariaLabel, invalid, single }: { options: Opt[]; value: string[]; onChange: (v: string[]) => void; placeholder?: string; ariaLabel: string; invalid?: boolean; single?: boolean }) {
  const [q, setQ] = useState('');
  const extra = useContext(ExtraLabelsContext);
  const labelOf = (v: string) => options.find((o) => o.value === v)?.label ?? extra[v] ?? v;
  const filtered = useMemo(() => options.filter((o) => `${o.label} ${o.hint ?? ''}`.toLowerCase().includes(q.toLowerCase())).slice(0, 200), [options, q]);
  return (
    <Popover.Root onOpenChange={(o) => !o && setQ('')}>
      <div className={cn('flex min-h-9 w-full items-center gap-1 rounded-[var(--radius-control)] border bg-white py-1 pl-1.5 pr-1', invalid ? 'border-danger' : 'border-line')}>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
          {value.map((v) => (
            <span key={v} className="inline-flex h-6 max-w-full items-center gap-1 rounded-full bg-grey-tint pl-2.5 pr-1 text-[12px] font-medium">
              <span className="truncate">{labelOf(v)}</span>
              <button type="button" aria-label={`Remove ${labelOf(v)}`} onClick={() => onChange(value.filter((x) => x !== v))} className="rounded-full p-0.5 text-muted hover:bg-white hover:text-text">
                <X className="size-3" />
              </button>
            </span>
          ))}
          <Popover.Trigger asChild>
            <button type="button" aria-label={ariaLabel} className="h-6 min-w-16 flex-1 rounded px-1.5 text-left text-[13px] text-muted hover:text-text">
              {value.length ? (single ? 'Change' : 'Add') : placeholder}
            </button>
          </Popover.Trigger>
        </div>
        <ChevronDown className="size-4 shrink-0 text-muted" aria-hidden />
      </div>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={4} className="z-50 w-72 rounded-[10px] border border-line bg-white p-2 shadow-lg">
          {options.length > 7 && <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search options" className="mb-2 h-8 w-full rounded-md border border-line px-2.5 text-[13px] focus:border-ink focus:outline-none" />}
          <div className="max-h-64 overflow-y-auto">
            {filtered.length === 0 && <p className="px-2 py-3 text-[13px] text-muted">{options.length ? 'No matches' : 'No options available yet'}</p>}
            {filtered.map((o) => (
              <div key={o.value} className="rounded-md px-2 py-1.5 hover:bg-canvas">
                <Checkbox
                  checked={value.includes(o.value)}
                  onCheckedChange={(v) => onChange(single ? (v ? [o.value] : []) : v ? [...value, o.value] : value.filter((x) => x !== o.value))}
                  label={
                    <span className="flex w-full justify-between gap-2 text-[13px]">
                      <span>{o.label}</span>
                      {o.hint && <span className="shrink-0 text-muted">{o.hint}</span>}
                    </span>
                  }
                />
              </div>
            ))}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

// ───────────────────────── Value helpers ─────────────────────────

const asArr = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : v === undefined || v === null || v === '' ? [] : [String(v)]);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (v === undefined || v === null ? '' : String(v));
const numOrEmpty = (s: string): number | '' => (s === '' ? '' : Number(s));

/** Default value when an operator is picked (keeps compatible values). */
export function defaultValue(kind: OperatorDef['value'], prev: unknown): unknown {
  switch (kind) {
    case 'list':
    case 'productList':
      return Array.isArray(prev) ? prev : [];
    case 'productListRange':
      return { ids: Array.isArray(prev) ? prev : asArr(obj(prev).ids), from: '', to: '' };
    case 'period':
      return { n: '', unit: 'months' };
    case 'range':
      return { min: '', max: '' };
    case 'dateRange':
      return { from: '', to: '' };
    case 'month':
      return { month: '', year: '' };
    case 'customField':
      return { key: str(obj(prev).key), value: '' };
    case 'none':
      return undefined;
    default:
      return '';
  }
}

function useOptions(field: FieldDef | undefined, productIdForVariations?: string) {
  const source = field?.options && 'source' in field.options ? field.options.source : null;
  const facets = useFacets();
  const products = useProducts();
  const categories = useCategories();
  const variations = useQuery({
    queryKey: ['products', productIdForVariations, 'variations'],
    queryFn: () => api<{ variations: { id: string; label: string; sku: string | null }[] }>(`/products/${productIdForVariations}/variations`),
    enabled: field?.field === 'products.variation' && Boolean(productIdForVariations),
  });
  return useMemo<Opt[]>(() => {
    if (!field) return [];
    if (field.options && 'values' in field.options) return field.options.values.map((v) => ({ value: v.value, label: v.label }));
    const f = facets.data;
    switch (source) {
      case '/customers/facets#states':
        return (f?.states ?? []).map((s) => ({ value: s.value, label: s.value, hint: s.count.toLocaleString('en-IN') }));
      case '/customers/facets#districts': {
        const merged = new Map<string, number>();
        for (const d of f?.districts ?? []) merged.set(d.value, (merged.get(d.value) ?? 0) + d.count);
        return [...merged].map(([v, n]) => ({ value: v, label: v, hint: n.toLocaleString('en-IN') }));
      }
      case '/customers/facets#tags':
        return (f?.tags ?? []).map((t) => ({ value: t, label: t }));
      case '/customers/facets#crops':
        return (f?.crops ?? []).map((t) => ({ value: t, label: t }));
      case '/products':
        return (products.data?.items ?? []).map((p) => ({ value: p.id, label: p.name, hint: p.sku ?? undefined }));
      case '/products/categories':
        return (categories.data ?? []).map((c) => ({ value: c.id, label: c.name, hint: `${c.productCount} products` }));
      case '/products/:id/variations':
        return (variations.data?.variations ?? []).map((v) => ({ value: v.id, label: v.label, hint: v.sku ?? undefined }));
      default:
        return [];
    }
  }, [field, source, facets.data, products.data, categories.data, variations.data]);
}

// ───────────────────────── Value editor ─────────────────────────

const UNITS = [
  { value: 'days', label: 'days' },
  { value: 'months', label: 'months' },
  { value: 'years', label: 'years' },
];

export function ValueEditor({ field, operator, value, onChange, invalid }: { field: FieldDef; operator: OperatorDef; value: unknown; onChange: (v: unknown) => void; invalid?: boolean }) {
  const [variationProduct, setVariationProduct] = useState('');
  const options = useOptions(field, variationProduct);
  const productOptions = useOptions(field.field === 'products.variation' ? { ...field, options: { source: '/products' } } : undefined);
  const facets = useFacets();
  const label = `${field.label} value`;
  const inputCls = invalid ? 'border-danger' : undefined;
  const o = obj(value);

  switch (operator.value) {
    case 'none':
      return <span className="flex h-9 items-center text-[13px] text-muted">No value needed</span>;
    case 'list':
      // City and PIN code are free text; everything else picks from known values.
      if (field.options) return <ChipPicker ariaLabel={label} options={options} value={asArr(value)} onChange={onChange} invalid={invalid} />;
      break;
    case 'choice':
    case 'boolean':
      return (
        <Select aria-label={label} value={asArr(value)[0] ?? ''} onChange={(e) => onChange(e.target.value)} className={inputCls}>
          <option value="">Choose…</option>
          {options.map((x) => (
            <option key={x.value} value={x.value}>
              {x.label}
            </option>
          ))}
        </Select>
      );
    case 'number':
      return <Input aria-label={label} type="number" min={0} inputMode="numeric" value={str(value)} onChange={(e) => onChange(numOrEmpty(e.target.value))} className={inputCls} placeholder={field.type === 'money' ? '₹' : '0'} />;
    case 'range':
      return (
        <div className="flex items-center gap-1.5">
          <Input aria-label={`${field.label} minimum`} type="number" min={0} value={str(o.min)} onChange={(e) => onChange({ ...o, min: numOrEmpty(e.target.value) })} placeholder="Min" className={inputCls} />
          <span className="text-muted">–</span>
          <Input aria-label={`${field.label} maximum`} type="number" min={0} value={str(o.max)} onChange={(e) => onChange({ ...o, max: numOrEmpty(e.target.value) })} placeholder="Max" className={inputCls} />
        </div>
      );
    case 'period':
      return (
        <div className="flex items-center gap-1.5">
          <Input aria-label={`${field.label} period`} type="number" min={1} value={str(o.n)} onChange={(e) => onChange({ ...o, n: numOrEmpty(e.target.value), unit: o.unit ?? 'months' })} className={cn('w-24', inputCls)} />
          <Select aria-label={`${field.label} period unit`} value={str(o.unit) || 'months'} onChange={(e) => onChange({ ...o, unit: e.target.value })} className="w-28">
            {UNITS.map((u) => (
              <option key={u.value} value={u.value}>
                {u.label}
              </option>
            ))}
          </Select>
        </div>
      );
    case 'date':
      return <Input aria-label={label} type="date" value={str(value)} onChange={(e) => onChange(e.target.value)} className={inputCls} />;
    case 'dateRange':
      return (
        <div className="flex items-center gap-1.5">
          <Input aria-label={`${field.label} from`} type="date" value={str(o.from)} onChange={(e) => onChange({ ...o, from: e.target.value })} className={inputCls} />
          <span className="text-muted">–</span>
          <Input aria-label={`${field.label} to`} type="date" value={str(o.to)} onChange={(e) => onChange({ ...o, to: e.target.value })} className={inputCls} />
        </div>
      );
    case 'month':
      return (
        <div className="flex items-center gap-1.5">
          <Select aria-label={`${field.label} month`} value={str(o.month)} onChange={(e) => onChange({ ...o, month: numOrEmpty(e.target.value) })} className={cn('w-32', inputCls)}>
            <option value="">Month…</option>
            {MONTH_NAMES.map((m, i) => (
              <option key={m} value={i + 1}>
                {m}
              </option>
            ))}
          </Select>
          <Input aria-label={`${field.label} year (optional)`} type="number" min={2000} max={2100} value={str(o.year)} onChange={(e) => onChange({ ...o, year: numOrEmpty(e.target.value) })} placeholder="Any year" className="w-28" />
        </div>
      );
    case 'year':
      return <Input aria-label={label} type="number" min={2000} max={2100} value={str(value)} onChange={(e) => onChange(numOrEmpty(e.target.value))} placeholder="2026" className={inputCls} />;
    case 'productList':
    case 'productListRange': {
      const ids = operator.value === 'productList' ? asArr(value) : asArr(o.ids);
      const setIds = (next: string[]) => onChange(operator.value === 'productList' ? next : { ...o, ids: next });
      return (
        <div className="flex flex-col gap-1.5">
          {field.field === 'products.variation' && (
            <Select aria-label="Product for variations" value={variationProduct} onChange={(e) => setVariationProduct(e.target.value)}>
              <option value="">Choose a product to list its variations…</option>
              {productOptions.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </Select>
          )}
          <ChipPicker ariaLabel={label} options={options} value={ids} onChange={setIds} invalid={invalid} placeholder={field.field === 'products.variation' && !variationProduct && !ids.length ? 'Choose a product first' : 'Choose values'} />
          {operator.value === 'productListRange' && (
            <div className="flex items-center gap-1.5">
              <Input aria-label="Purchased from" type="date" value={str(o.from)} onChange={(e) => onChange({ ...o, ids, from: e.target.value })} />
              <span className="text-muted">–</span>
              <Input aria-label="Purchased to" type="date" value={str(o.to)} onChange={(e) => onChange({ ...o, ids, to: e.target.value })} />
            </div>
          )}
        </div>
      );
    }
    case 'customField': {
      const defs = facets.data?.customFields ?? [];
      const def = defs.find((d) => d.key === o.key);
      const needsValue = !['is_set', 'is_empty'].includes(operator.op);
      const multi = operator.op === 'in';
      return (
        <div className="flex flex-col gap-1.5 sm:flex-row">
          <Select aria-label="Custom field" value={str(o.key)} onChange={(e) => onChange({ key: e.target.value, value: multi ? [] : '' })} className={cn('sm:w-44', invalid && !o.key ? 'border-danger' : undefined)}>
            <option value="">Field…</option>
            {defs.map((d) => (
              <option key={d.key} value={d.key}>
                {d.label}
              </option>
            ))}
          </Select>
          {needsValue &&
            (def?.options?.length ? (
              multi ? (
                <ChipPicker ariaLabel={`${def.label} values`} options={def.options.map((x) => ({ value: x, label: x }))} value={asArr(o.value)} onChange={(v) => onChange({ ...o, value: v })} invalid={invalid} />
              ) : (
                <Select aria-label={`${def.label} value`} value={str(o.value)} onChange={(e) => onChange({ ...o, value: e.target.value })} className={inputCls}>
                  <option value="">Value…</option>
                  {def.options.map((x) => (
                    <option key={x} value={x}>
                      {x}
                    </option>
                  ))}
                </Select>
              )
            ) : multi ? (
              <TagInput value={asArr(o.value)} onChange={(v) => onChange({ ...o, value: v })} placeholder="Type a value and press Enter" />
            ) : (
              <Input aria-label="Custom field value" type={def?.type === 'NUMBER' || ['gt', 'lt'].includes(operator.op) ? 'number' : def?.type === 'DATE' ? 'date' : 'text'} value={str(o.value)} onChange={(e) => onChange({ ...o, value: e.target.value })} className={inputCls} />
            ))}
        </div>
      );
    }
  }
  // Free-text lists (city, PIN code) and fixed lists with no options loaded yet.
  return <TagInput value={asArr(value)} onChange={onChange} suggestions={options.map((x) => x.value)} placeholder={field.field === 'geo.pincode' ? 'Type a PIN code and press Enter' : 'Type a value and press Enter'} />;
}

// ───────────────────────── Condition row ─────────────────────────

function ConditionRow({ condition, catalogue, onChange, onRemove, error, number }: { condition: Condition; catalogue: FieldCatalogue; onChange: (c: Condition) => void; onRemove: () => void; error?: string; number: number }) {
  const fields = catalogue.groups.flatMap((g) => g.fields);
  const field = fields.find((f) => f.field === condition.field);
  const operator = field?.operators.find((o) => o.op === condition.op);
  return (
    <div className={cn('rounded-[10px] border bg-white p-2.5', error ? 'border-danger' : 'border-line')}>
      <div className="grid grid-cols-1 gap-2 md:grid-cols-[minmax(0,13rem)_minmax(0,10rem)_minmax(0,1fr)_auto] md:items-start">
        <Select
          aria-label={`Condition ${number} field`}
          value={condition.field}
          onChange={(e) => {
            const f = fields.find((x) => x.field === e.target.value);
            const op = f?.operators[0];
            onChange({ ...condition, field: e.target.value, op: op?.op ?? '', value: op ? defaultValue(op.value, undefined) : undefined });
          }}
          className={!condition.field && error ? 'border-danger' : undefined}
        >
          <option value="">Choose a field…</option>
          {catalogue.groups.map((g) => (
            <optgroup key={g.key} label={g.label}>
              {g.fields.map((f) => (
                <option key={f.field} value={f.field}>
                  {g.label} · {f.label}
                </option>
              ))}
            </optgroup>
          ))}
        </Select>
        <Select
          aria-label={`Condition ${number} operator`}
          value={condition.op}
          disabled={!field}
          onChange={(e) => {
            const op = field?.operators.find((o) => o.op === e.target.value);
            onChange({ ...condition, op: e.target.value, value: op && op.value !== operator?.value ? defaultValue(op.value, condition.value) : condition.value });
          }}
        >
          {!field && <option value="">Operator</option>}
          {field?.operators.map((o) => (
            <option key={o.op} value={o.op}>
              {o.label}
            </option>
          ))}
        </Select>
        <div className="min-w-0">{field && operator ? <ValueEditor field={field} operator={operator} value={condition.value} onChange={(v) => onChange({ ...condition, value: v })} invalid={Boolean(error)} /> : <span className="flex h-9 items-center text-[13px] text-muted">Pick a field first</span>}</div>
        <Button variant="ghost" size="icon-sm" aria-label={`Remove condition ${number}`} onClick={onRemove} className="justify-self-end">
          <X />
        </Button>
      </div>
      {error && (
        <p role="alert" className="mt-1.5 flex items-center gap-1.5 text-[12.5px] text-danger">
          <AlertCircle className="size-3.5" />
          {error}
        </p>
      )}
    </div>
  );
}

// ───────────────────────── Conditions editor ─────────────────────────

export function ConditionsEditor({ rules, onChange, catalogue, errors, readOnly }: { rules: Rules; onChange: (r: Rules) => void; catalogue: FieldCatalogue; errors: Record<string, string>; readOnly?: boolean }) {
  const setGroup = (key: string, fn: (g: Group) => Group) => onChange({ ...rules, groups: rules.groups.map((g) => (g.key === key ? fn(g) : g)) });
  const groupWord = rules.combinator === 'or' ? 'OR' : 'AND';
  let n = 0;
  const explain =
    rules.groups.length > 1
      ? `Customers match if they meet ${rules.groups.map((_, i) => `Group ${i + 1}`).join(` ${groupWord} `)}.`
      : 'Customers match if they meet Group 1.';
  return (
    <fieldset disabled={readOnly} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13px] text-muted">
          {explain} Inside a group, {rules.groups.length === 1 && rules.groups[0]?.combinator === 'or' ? 'any condition can be true' : 'set ALL or ANY per group'}.
        </p>
        {rules.groups.length > 1 && (
          <span className="flex items-center gap-2 text-[12.5px] text-muted">
            Between groups
            <Segmented
              items={[
                { value: 'or', label: 'ANY (OR)' },
                { value: 'and', label: 'ALL (AND)' },
              ]}
              value={rules.combinator}
              onChange={(v) => onChange({ ...rules, combinator: v })}
            />
          </span>
        )}
      </div>
      {rules.groups.map((g, gi) => (
        <div key={g.key}>
          {gi > 0 && (
            <div className="my-1 flex items-center gap-2" aria-hidden>
              <span className="h-px flex-1 bg-line" />
              <span className="rounded-full bg-brand-tint px-2.5 py-0.5 text-[11.5px] font-bold text-ink">{groupWord}</span>
              <span className="h-px flex-1 bg-line" />
            </div>
          )}
          <section aria-label={`Group ${gi + 1}`} className="rounded-[12px] border border-line bg-canvas p-3">
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <h4 className="text-[13.5px] font-semibold">Group {gi + 1}</h4>
                <Segmented
                  items={[
                    { value: 'and', label: 'ALL (AND)' },
                    { value: 'or', label: 'ANY (OR)' },
                  ]}
                  value={g.combinator}
                  onChange={(v) => setGroup(g.key, (x) => ({ ...x, combinator: v }))}
                />
              </div>
              {rules.groups.length > 1 && (
                <Button variant="ghost" size="icon-sm" aria-label={`Delete group ${gi + 1}`} onClick={() => onChange({ ...rules, groups: rules.groups.filter((x) => x.key !== g.key) })}>
                  <Trash2 />
                </Button>
              )}
            </div>
            <div className="flex flex-col gap-2">
              {g.conditions.map((c) => {
                n += 1;
                return (
                  <ConditionRow
                    key={c.key}
                    number={n}
                    condition={c}
                    catalogue={catalogue}
                    error={errors[c.key]}
                    onChange={(next) => setGroup(g.key, (x) => ({ ...x, conditions: x.conditions.map((y) => (y.key === c.key ? next : y)) }))}
                    onRemove={() => {
                      const rest = g.conditions.filter((y) => y.key !== c.key);
                      if (rest.length === 0 && rules.groups.length > 1) onChange({ ...rules, groups: rules.groups.filter((x) => x.key !== g.key) });
                      else setGroup(g.key, (x) => ({ ...x, conditions: rest }));
                    }}
                  />
                );
              })}
              {g.conditions.length === 0 && <p className="px-1 text-[13px] text-muted">No conditions: this group matches every active customer.</p>}
            </div>
            <Button variant="ghost" size="sm" className="mt-2" onClick={() => setGroup(g.key, (x) => ({ ...x, conditions: [...x.conditions, newCondition()] }))}>
              <Plus />
              Add condition
            </Button>
          </section>
        </div>
      ))}
      <div>
        <Button size="sm" onClick={() => onChange({ ...rules, groups: [...rules.groups, newGroup()] })}>
          <Plus />
          Add group ({groupWord})
        </Button>
      </div>
    </fieldset>
  );
}
