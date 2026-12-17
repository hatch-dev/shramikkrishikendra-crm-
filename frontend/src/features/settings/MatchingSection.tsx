import { useEffect } from 'react';
import { Controller, useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Plus } from 'lucide-react';
import { api } from '@/lib/api';
import { ago } from '@/lib/format';
import { Button, Card, CardBody, CardHeader, Checkbox, ErrorState, Field, LoadingRows, MultiSelect, Select } from '@/components/ui';
import { fieldErrorsTo, useSaveSection, useSection, type MatchingSettings, type MatchKey } from './api';

const MATCH_LABEL: Record<MatchKey, string> = {
  mobile: 'Mobile is identical (after normalising to +91)',
  email: 'Email is identical',
  name_pin: 'Name similar and PIN code identical',
};

const FIELD_LABELS: Record<string, string> = {
  fullName: 'Full name',
  email: 'Email',
  address: 'Address',
  city: 'City / village',
  district: 'District',
  state: 'State',
  pincode: 'PIN code',
  country: 'Country',
  cropTypes: 'Crop type',
  tags: 'Tags',
};

const schema = z
  .object({
    rules: z.array(z.object({ priority: z.number(), match: z.enum(['mobile', 'email', 'name_pin']), action: z.enum(['LINK', 'REVIEW']), enabled: z.boolean() })),
    importDefaultAction: z.enum(['SKIP', 'FILL_EMPTY', 'UPDATE_SELECTED', 'REVIEW']),
    importOverwriteFields: z.array(z.string()),
  })
  .superRefine((v, ctx) => {
    if (v.importDefaultAction === 'UPDATE_SELECTED' && v.importOverwriteFields.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['importOverwriteFields'], message: 'Choose the fields imports may overwrite, or pick another default action' });
    }
    if (!v.rules.some((r) => r.enabled)) ctx.addIssue({ code: 'custom', path: ['rules'], message: 'Keep at least one rule switched on' });
  });
type Form = z.infer<typeof schema>;

export function MatchingSection() {
  const q = useSection<MatchingSettings>('matching');
  const fields = useQuery({ queryKey: ['imports', 'fields'], queryFn: () => api<{ updatableFields: string[] }>('/imports/fields'), staleTime: 300_000 });
  const form = useForm<Form>({ resolver: zodResolver(schema), defaultValues: { rules: [], importDefaultAction: 'FILL_EMPTY', importOverwriteFields: [] } });
  const { control, handleSubmit, reset, setError, formState, watch } = form;
  const rules = useFieldArray({ control, name: 'rules' });
  const save = useSaveSection<MatchingSettings>('matching', fieldErrorsTo(setError));

  const v = q.data?.value;
  useEffect(() => {
    if (v) reset({ rules: [...v.rules].sort((a, b) => a.priority - b.priority), importDefaultAction: v.importDefaultAction, importOverwriteFields: v.importOverwriteFields });
  }, [v, reset]);

  const current = watch('rules');
  const missing = (['mobile', 'email', 'name_pin'] as MatchKey[]).filter((m) => !current.some((r) => r.match === m));
  const updatable = fields.data?.updatableFields ?? Object.keys(FIELD_LABELS);

  const onSubmit = async (f: Form) => {
    try {
      await save.mutateAsync({ ...f, rules: f.rules.map((r, i) => ({ ...r, priority: i + 1 })) });
    } catch {
      /* shown by the mutation */
    }
  };

  return (
    <Card id="matching" className="scroll-mt-20">
      <CardHeader
        title="Duplicate matching rules"
        subtitle={`Used by imports, WooCommerce sync and the weekly duplicate scan. Exact rules to be agreed in discovery.${q.data?.updatedAt ? ` Last saved ${ago(q.data.updatedAt)}.` : ''}`}
      />
      <CardBody>
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !q.data ? (
          <LoadingRows rows={3} cols={3} />
        ) : (
          <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
            <div className="overflow-x-auto rounded-[10px] border border-line">
              <table className="w-full min-w-[620px] text-[13.5px]">
                <thead className="bg-[#fafaf8]">
                  <tr className="border-b border-line">
                    <th className="th h-9 w-20 px-3 text-right">Priority</th>
                    <th className="th px-3 text-left">Match when</th>
                    <th className="th px-3 text-left">Then</th>
                    <th className="th px-3 text-left">On</th>
                    <th className="th w-24 px-3">
                      <span className="sr-only">Order</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rules.fields.map((r, i) => (
                    <tr key={r.id} className="border-b border-line last:border-0">
                      <td className="px-3 py-2 text-right tabular-nums">{i + 1}</td>
                      <td className="px-3 py-2">{MATCH_LABEL[r.match]}</td>
                      <td className="px-3 py-2">
                        <Controller
                          control={control}
                          name={`rules.${i}.action`}
                          render={({ field }) => (
                            <Select aria-label={`Action for rule ${i + 1}`} value={field.value} onChange={(e) => field.onChange(e.target.value)} className="w-56">
                              <option value="LINK">Link automatically</option>
                              <option value="REVIEW">Send to duplicate review</option>
                            </Select>
                          )}
                        />
                      </td>
                      <td className="px-3 py-2">
                        <Controller control={control} name={`rules.${i}.enabled`} render={({ field }) => <Checkbox checked={field.value} onCheckedChange={field.onChange} aria-label={`Rule ${i + 1} switched on`} />} />
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex justify-end gap-1">
                          <Button type="button" size="icon-sm" variant="ghost" aria-label={`Move rule ${i + 1} up`} disabled={i === 0} onClick={() => rules.move(i, i - 1)}>
                            <ArrowUp />
                          </Button>
                          <Button type="button" size="icon-sm" variant="ghost" aria-label={`Move rule ${i + 1} down`} disabled={i === rules.fields.length - 1} onClick={() => rules.move(i, i + 1)}>
                            <ArrowDown />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {formState.errors.rules?.message && <p className="text-[12.5px] text-danger">{formState.errors.rules.message}</p>}
            <p className="text-[12.5px] text-muted">The first rule that matches decides. Matching a WooCommerce customer ID always comes first.</p>

            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Default action for imports">
                {(id) => (
                  <Controller
                    control={control}
                    name="importDefaultAction"
                    render={({ field }) => (
                      <Select id={id} value={field.value} onChange={(e) => field.onChange(e.target.value)}>
                        <option value="FILL_EMPTY">Fill empty fields only</option>
                        <option value="SKIP">Skip matching rows</option>
                        <option value="UPDATE_SELECTED">Update the selected fields</option>
                        <option value="REVIEW">Send matches to duplicate review</option>
                      </Select>
                    )}
                  />
                )}
              </Field>
              <Field label="Fields imports may overwrite" helper="Must match the agreed update rules" error={formState.errors.importOverwriteFields?.message}>
                <Controller
                  control={control}
                  name="importOverwriteFields"
                  render={({ field }) => (
                    <MultiSelect
                      label="Fields"
                      placeholder="None"
                      searchable={false}
                      options={updatable.map((k) => ({ value: k, label: FIELD_LABELS[k] ?? k }))}
                      value={field.value}
                      onChange={field.onChange}
                      className="w-full"
                    />
                  )}
                />
              </Field>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                onClick={() => rules.append({ priority: rules.fields.length + 1, match: missing[0]!, action: missing[0] === 'name_pin' ? 'REVIEW' : 'LINK', enabled: true })}
                disabledReason={missing.length === 0 ? 'All supported match types already have a rule. Change the action or order instead.' : undefined}
              >
                <Plus />
                Add rule
              </Button>
              <Button type="submit" variant="primary" loading={save.isPending} loadingText="Saving…" disabledReason={!formState.isDirty ? 'No changes to save.' : undefined}>
                Save
              </Button>
              {formState.isDirty && <span className="text-[12.5px] text-muted">Unsaved changes</span>}
            </div>
          </form>
        )}
      </CardBody>
    </Card>
  );
}
