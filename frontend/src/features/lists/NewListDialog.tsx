import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { num } from '@/lib/format';
import { errorMessage } from '@/lib/utils';
import { Banner, Button, Dialog, Field, Input, RadioCard, Select, toast } from '@/components/ui';
import type { RulesJson, SegmentRow } from '@/features/segments/types';

export interface ListSource {
  /** Saved, unchanged segment: a dynamic list follows it. */
  segmentId?: string | null;
  /** Unsaved rules from the builder. */
  rules?: RulesJson;
  /** Customers matching right now (for the static option text). */
  count?: number | null;
  suggestedName?: string;
}

/**
 * "New list" (Lists page) and "Save as list" (segment builder).
 * Dynamic lists re-run rules on refresh; static lists keep the members matched at save time.
 */
export function NewListDialog({ open, onOpenChange, source, title = 'New list' }: { open: boolean; onOpenChange: (v: boolean) => void; source?: ListSource; title?: string }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [type, setType] = useState<'DYNAMIC' | 'STATIC'>('DYNAMIC');
  const [segmentId, setSegmentId] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const fromBuilder = Boolean(source);

  useEffect(() => {
    if (open) {
      setName(source?.suggestedName ?? '');
      setType('DYNAMIC');
      setSegmentId('');
      setErrors({});
    }
  }, [open, source?.suggestedName]);

  const segments = useQuery({ queryKey: ['segments', 'list', ''], queryFn: () => api<SegmentRow[]>('/segments'), enabled: open && !fromBuilder });

  const create = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = { name: name.trim(), type };
      if (fromBuilder) {
        if (source?.segmentId) body.segmentId = source.segmentId;
        else body.rules = source?.rules;
      } else if (segmentId) body.segmentId = segmentId;
      return api<{ id: string; memberCount: number }>('/lists', { body });
    },
    onSuccess: (l) => {
      toast.success(`List created with ${num(l.memberCount)} members`);
      qc.invalidateQueries({ queryKey: ['lists'] });
      onOpenChange(false);
      navigate({ to: '/lists/$listId', params: { listId: l.id } });
    },
    onError: (e) => {
      if (e instanceof ApiError && e.errors?.length) setErrors(Object.fromEntries(e.errors.map((x) => [x.path, x.message])));
      else toast.error(errorMessage(e));
    },
  });

  const submit = () => {
    const errs: Record<string, string> = {};
    if (!name.trim()) errs.name = 'Enter a list name';
    if (!fromBuilder && type === 'DYNAMIC' && !segmentId) errs.segmentId = 'Choose the saved segment this list follows';
    setErrors(errs);
    if (!Object.keys(errs).length) create.mutate();
  };

  const count = source?.count;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" loading={create.isPending} onClick={submit}>
            {fromBuilder ? 'Save list' : 'Create list'}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Field label="List name" required error={errors.name}>
          {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoFocus aria-invalid={Boolean(errors.name)} />}
        </Field>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-label font-semibold">Type</legend>
          <RadioCard
            name="list-type"
            value="DYNAMIC"
            checked={type === 'DYNAMIC'}
            onChange={() => setType('DYNAMIC')}
            label="Dynamic list"
            description={fromBuilder ? 'Re-runs these rules on refresh and before each campaign send' : 'Members re-calculated from a saved segment'}
          />
          <RadioCard
            name="list-type"
            value="STATIC"
            checked={type === 'STATIC'}
            onChange={() => setType('STATIC')}
            label="Static list"
            description={fromBuilder ? `Keeps the ${count === null || count === undefined ? '' : `${num(count)} `}customers matched now` : 'Members fixed when you save; add or remove by hand'}
          />
        </fieldset>
        {!fromBuilder && (
          <Field label="Build from" error={errors.segmentId} helper={type === 'STATIC' ? 'Optional. Leave empty to start with no members and add customers by hand.' : undefined}>
            {(id) => (
              <Select id={id} value={segmentId} onChange={(e) => setSegmentId(e.target.value)} aria-invalid={Boolean(errors.segmentId)}>
                <option value="">{type === 'STATIC' ? 'No segment (add customers by hand)' : 'Choose a saved segment…'}</option>
                {(segments.data ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    Segment: {s.name}
                    {s.customers !== null ? ` (${num(s.customers)})` : ''}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        {!fromBuilder && segments.data?.length === 0 && type === 'DYNAMIC' && <Banner tone="info">There are no saved segments yet. Build one in Segments first, or create a static list.</Banner>}
        {errors.rules && <Banner tone="danger">{errors.rules}</Banner>}
      </form>
    </Dialog>
  );
}
