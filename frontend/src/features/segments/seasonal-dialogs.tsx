import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { P, useCan } from '@/lib/auth';
import { MONTH_NAMES } from '@/lib/format';
import { cn, errorMessage } from '@/lib/utils';
import { Banner, Button, Dialog, Field, Input, RadioCard, Select, TagInput, Textarea, toast } from '@/components/ui';
import { ChipPicker, useCategories, useProducts } from './rule-editor';

export const INDIA_STATES = [
  'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala',
  'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana',
  'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal', 'Andaman and Nicobar Islands', 'Chandigarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Delhi',
  'Jammu and Kashmir', 'Ladakh', 'Lakshadweep', 'Puducherry',
];
export const SEASON_SUGGESTIONS = ['Rabi', 'Kharif', 'Zaid', 'Cotton season'];

export interface CalendarEntry {
  id: string;
  state: string;
  crop: string;
  season: string | null;
  seasonStartMonth: number | null;
  seasonEndMonth: number | null;
  seasonMonths: number[];
  promoMonths: number[];
  linkedProductIds: string[];
  linkedCategoryIds: string[];
  linkedProducts: { id: string; name: string }[];
  linkedCategories: { id: string; name: string }[];
  approvalStatus: 'AWAITING' | 'APPROVED';
  approvedByName: string | null;
  approvedAt: string | null;
  notes: string | null;
}

export interface Association {
  id: string;
  kind: 'Product' | 'Category';
  productId: string | null;
  categoryId: string | null;
  name: string;
  productCount: number | null;
  seasons: string[];
  purpose: string;
  states: string[];
}

function errorMap(e: unknown) {
  return e instanceof ApiError && e.errors?.length ? Object.fromEntries(e.errors.map((x) => [x.path, x.message])) : {};
}

// ───────────────────────── Calendar entry ─────────────────────────

export function CalendarEntryDialog({ open, onOpenChange, entry, onEditExisting }: { open: boolean; onOpenChange: (v: boolean) => void; entry?: CalendarEntry | null; onEditExisting: (id: string) => void }) {
  const qc = useQueryClient();
  const can = useCan();
  const canApprove = can(P.CALENDAR_APPROVE);
  const products = useProducts();
  const categories = useCategories();
  const [state, setState] = useState('');
  const [crop, setCrop] = useState('');
  const [season, setSeason] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [promo, setPromo] = useState<number[]>([]);
  const [productIds, setProductIds] = useState<string[]>([]);
  const [categoryIds, setCategoryIds] = useState<string[]>([]);
  const [approval, setApproval] = useState<'AWAITING' | 'APPROVED'>('AWAITING');
  const [notes, setNotes] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [overlap, setOverlap] = useState<{ message: string; existingId?: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    setState(entry?.state ?? '');
    setCrop(entry?.crop ?? '');
    setSeason(entry?.season ?? '');
    setStart(entry?.seasonStartMonth ? String(entry.seasonStartMonth) : '');
    setEnd(entry?.seasonEndMonth ? String(entry.seasonEndMonth) : '');
    setPromo(entry?.promoMonths ?? []);
    setProductIds(entry?.linkedProductIds ?? []);
    setCategoryIds(entry?.linkedCategoryIds ?? []);
    setApproval(entry?.approvalStatus ?? 'AWAITING');
    setNotes(entry?.notes ?? '');
    setErrors({});
    setOverlap(null);
  }, [open, entry]);

  const save = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = {
        state,
        crop: crop.trim(),
        season: season.trim() || null,
        seasonStartMonth: start ? Number(start) : null,
        seasonEndMonth: end ? Number(end) : null,
        promoMonths: promo,
        linkedProductIds: productIds,
        linkedCategoryIds: categoryIds,
        notes: notes.trim() || null,
      };
      if (canApprove || !entry) body.approvalStatus = canApprove ? approval : 'AWAITING';
      return entry ? api(`/seasonal/calendar/${entry.id}`, { method: 'PUT', body }) : api('/seasonal/calendar', { body });
    },
    onSuccess: () => {
      toast.success(entry ? 'Calendar entry saved' : 'Calendar entry added');
      qc.invalidateQueries({ queryKey: ['seasonal'] });
      onOpenChange(false);
    },
    onError: (e) => {
      setErrors(errorMap(e));
      if (e instanceof ApiError && e.code === 'CALENDAR_OVERLAP') setOverlap({ message: e.message, existingId: e.data.existingId as string | undefined });
      else if (!(e instanceof ApiError && e.errors?.length)) toast.error(errorMessage(e));
    },
  });

  const submit = () => {
    const errs: Record<string, string> = {};
    if (!state) errs.state = 'Choose a state';
    if (!crop.trim()) errs.crop = 'Enter a crop';
    if (Boolean(start) !== Boolean(end)) errs.seasonStartMonth = 'Pick start and end month';
    setErrors(errs);
    setOverlap(null);
    if (!Object.keys(errs).length) save.mutate();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={entry ? 'Edit calendar entry' : 'Add calendar entry'}
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" loading={save.isPending} onClick={submit}>
            Save entry
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {overlap && (
          <Banner
            tone="danger"
            title="Validation"
            action={
              overlap.existingId ? (
                <Button size="sm" onClick={() => (onOpenChange(false), onEditExisting(overlap.existingId!))}>
                  Edit that entry
                </Button>
              ) : undefined
            }
          >
            {overlap.message}
          </Banner>
        )}
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="State" required error={errors.state}>
            {(id) => (
              <Select id={id} value={state} onChange={(e) => setState(e.target.value)} aria-invalid={Boolean(errors.state)}>
                <option value="">Choose…</option>
                {INDIA_STATES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Crop" required error={errors.crop}>
            {(id) => <Input id={id} value={crop} onChange={(e) => setCrop(e.target.value)} maxLength={80} placeholder="e.g. Wheat" aria-invalid={Boolean(errors.crop)} />}
          </Field>
          <Field label="Season">
            {(id) => (
              <>
                <Input id={id} list="season-suggestions" value={season} onChange={(e) => setSeason(e.target.value)} maxLength={80} placeholder="e.g. Rabi" />
                <datalist id="season-suggestions">
                  {SEASON_SUGGESTIONS.map((s) => (
                    <option key={s} value={s} />
                  ))}
                </datalist>
              </>
            )}
          </Field>
        </div>
        <Field label="Season months" helper="Pick start and end month (the window can run over the year end, e.g. Oct–Mar)." error={errors.seasonStartMonth}>
          {() => (
            <div className="flex items-center gap-2">
              <Select aria-label="Season start month" value={start} onChange={(e) => setStart(e.target.value)} className="w-36">
                <option value="">Start…</option>
                {MONTH_NAMES.map((m, i) => (
                  <option key={m} value={i + 1}>
                    {m}
                  </option>
                ))}
              </Select>
              <span className="text-muted">to</span>
              <Select aria-label="Season end month" value={end} onChange={(e) => setEnd(e.target.value)} className="w-36">
                <option value="">End…</option>
                {MONTH_NAMES.map((m, i) => (
                  <option key={m} value={i + 1}>
                    {m}
                  </option>
                ))}
              </Select>
            </div>
          )}
        </Field>
        <fieldset>
          <legend className="mb-1.5 text-label font-semibold">Promotional months</legend>
          <div className="grid grid-cols-6 gap-1.5 sm:grid-cols-12">
            {MONTH_NAMES.map((m, i) => {
              const on = promo.includes(i + 1);
              return (
                <button
                  key={m}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setPromo((p) => (on ? p.filter((x) => x !== i + 1) : [...p, i + 1].sort((a, b) => a - b)))}
                  className={cn('h-8 rounded-md border text-[12.5px] font-semibold', on ? 'border-brand bg-brand text-text' : 'border-line bg-white hover:bg-canvas', errors.promoMonths && 'border-danger')}
                >
                  {m}
                </button>
              );
            })}
          </div>
          {errors.promoMonths && <p className="mt-1 text-[12.5px] text-danger">{errors.promoMonths}</p>}
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Linked categories">
            {() => <ChipPicker ariaLabel="Linked categories" options={(categories.data ?? []).map((c) => ({ value: c.id, label: c.name, hint: `${c.productCount} products` }))} value={categoryIds} onChange={setCategoryIds} />}
          </Field>
          <Field label="Linked products">
            {() => <ChipPicker ariaLabel="Linked products" options={(products.data?.items ?? []).map((p) => ({ value: p.id, label: p.name }))} value={productIds} onChange={setProductIds} />}
          </Field>
        </div>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-label font-semibold">Approval status</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            <RadioCard name="approval" value="AWAITING" checked={approval === 'AWAITING'} onChange={() => setApproval('AWAITING')} label="Awaiting client approval" disabled={!canApprove} />
            <RadioCard name="approval" value="APPROVED" checked={approval === 'APPROVED'} onChange={() => setApproval('APPROVED')} label="Approved by client" disabled={!canApprove} />
          </div>
          <p className="text-helper text-muted">Only Super administrators and Managers can mark as approved.</p>
        </fieldset>
        <Field label="Notes">{(id) => <Textarea id={id} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} placeholder="Source of the calendar, client sign-off reference" />}</Field>
      </div>
    </Dialog>
  );
}

// ───────────────────────── Product-to-season association ─────────────────────────

export function AssociationDialog({ open, onOpenChange, association }: { open: boolean; onOpenChange: (v: boolean) => void; association?: Association | null }) {
  const qc = useQueryClient();
  const products = useProducts();
  const categories = useCategories();
  const [kind, setKind] = useState<'category' | 'product'>('category');
  const [targetId, setTargetId] = useState('');
  const [seasons, setSeasons] = useState<string[]>([]);
  const [purpose, setPurpose] = useState('');
  const [states, setStates] = useState<string[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    setKind(association?.productId ? 'product' : 'category');
    setTargetId(association?.productId ?? association?.categoryId ?? '');
    setSeasons(association?.seasons ?? []);
    setPurpose(association?.purpose ?? '');
    setStates(association?.states ?? []);
    setErrors({});
  }, [open, association]);

  const save = useMutation({
    mutationFn: () => {
      const body = { productId: kind === 'product' ? targetId : null, categoryId: kind === 'category' ? targetId : null, seasons, purpose: purpose.trim(), states };
      return association ? api(`/seasonal/associations/${association.id}`, { method: 'PUT', body }) : api('/seasonal/associations', { body });
    },
    onSuccess: () => {
      toast.success(association ? 'Association saved' : 'Association added');
      qc.invalidateQueries({ queryKey: ['seasonal'] });
      onOpenChange(false);
    },
    onError: (e) => {
      const m = errorMap(e);
      setErrors(m);
      if (!Object.keys(m).length) toast.error(errorMessage(e));
    },
  });

  const submit = () => {
    const errs: Record<string, string> = {};
    if (!targetId) errs.productId = kind === 'product' ? 'Choose a product' : 'Choose a category';
    if (!seasons.length) errs.seasons = 'Choose at least one season';
    if (!purpose.trim()) errs.purpose = 'Enter the purpose';
    setErrors(errs);
    if (!Object.keys(errs).length) save.mutate();
  };

  const options = kind === 'product' ? (products.data?.items ?? []).map((p) => ({ value: p.id, label: p.name })) : (categories.data ?? []).map((c) => ({ value: c.id, label: `${c.name} (${c.productCount} products)` }));
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={association ? 'Edit association' : 'Add association'}
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" loading={save.isPending} onClick={submit}>
            Save association
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="grid gap-2 sm:grid-cols-2">
          <RadioCard name="assoc-kind" value="category" checked={kind === 'category'} onChange={() => (setKind('category'), setTargetId(''))} label="Category" />
          <RadioCard name="assoc-kind" value="product" checked={kind === 'product'} onChange={() => (setKind('product'), setTargetId(''))} label="Product" />
        </div>
        <Field label={kind === 'product' ? 'Which product' : 'Which category'} required error={errors.productId}>
          {(id) => (
            <Select id={id} value={targetId} onChange={(e) => setTargetId(e.target.value)} aria-invalid={Boolean(errors.productId)}>
              <option value="">Choose…</option>
              {options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Season" required error={errors.seasons} helper="Type a season and press Enter, e.g. Rabi, Kharif, Cotton season.">
          {(id) => <TagInput id={id} value={seasons} onChange={setSeasons} suggestions={SEASON_SUGGESTIONS} placeholder="Add a season" />}
        </Field>
        <Field label="Purpose" required error={errors.purpose}>
          {(id) => <Input id={id} value={purpose} onChange={(e) => setPurpose(e.target.value)} maxLength={200} placeholder="e.g. Seasonal promotion, Replenishment, Cross-sell after Bt Cotton Seed" aria-invalid={Boolean(errors.purpose)} />}
        </Field>
        <Field label="States" helper="Leave empty for all states.">
          {() => <ChipPicker ariaLabel="States" options={INDIA_STATES.map((s) => ({ value: s, label: s }))} value={states} onChange={setStates} placeholder="All states" />}
        </Field>
      </div>
    </Dialog>
  );
}
