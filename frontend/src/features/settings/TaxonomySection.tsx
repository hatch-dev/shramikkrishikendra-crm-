import { useEffect, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { num, plural } from '@/lib/format';
import { errorMessage } from '@/lib/utils';
import { Badge, Button, Card, CardBody, CardHeader, Checkbox, ConfirmDialog, Dialog, ErrorState, Field, Input, LoadingRows, Select, TagInput, toast } from '@/components/ui';

type FieldType = 'TEXT' | 'NUMBER' | 'SELECT' | 'MULTI_SELECT' | 'DATE';
interface TagRow {
  id: string;
  name: string;
  customers: number;
}
interface FieldRow {
  id: string;
  key: string;
  label: string;
  type: FieldType;
  options: string[];
  usedInFilters: boolean;
  sortOrder: number;
  customers: number;
}
interface Taxonomy {
  tags: TagRow[];
  customFields: FieldRow[];
  crops: { name: string; customers: number }[];
}

const TYPE_LABEL: Record<FieldType, string> = { TEXT: 'Text', NUMBER: 'Number', SELECT: 'Select', MULTI_SELECT: 'Multi-select', DATE: 'Date' };
const hasOptions = (t: FieldType) => t === 'SELECT' || t === 'MULTI_SELECT';

function useTaxonomy() {
  return useQuery({ queryKey: ['taxonomy'], queryFn: () => api<Taxonomy>('/taxonomy') });
}

function summarise(options: string[], max = 3) {
  if (!options.length) return '–';
  return options.length > max ? `${options.slice(0, max).join(', ')}, …` : options.join(', ');
}

export function TaxonomySection() {
  const q = useTaxonomy();
  const [editing, setEditing] = useState<FieldRow | 'new' | null>(null);
  const [tagsOpen, setTagsOpen] = useState(false);
  const d = q.data;
  // "Crop type" is built in (customers.cropTypes). A definition with key crop_type only holds its option list.
  const cropDef = d?.customFields.find((f) => f.key === 'crop_type');
  const customFields = d?.customFields.filter((f) => f.key !== 'crop_type') ?? [];

  return (
    <Card id="taxonomy" className="scroll-mt-20">
      <CardHeader title="Tags and custom fields" subtitle="Extra customer details used on profiles, imports and segment filters." />
      <CardBody className="flex flex-col gap-4">
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !d ? (
          <LoadingRows rows={3} cols={4} />
        ) : (
          <>
            <div className="overflow-x-auto rounded-[10px] border border-line">
              <table className="w-full min-w-[620px] text-[13.5px]">
                <thead className="bg-[#fafaf8]">
                  <tr className="border-b border-line">
                    <th className="th h-9 px-3 text-left">Name</th>
                    <th className="th px-3 text-left">Type</th>
                    <th className="th px-3 text-left">Options</th>
                    <th className="th px-3 text-left">Used in filters</th>
                    <th className="th px-3 text-right">Customers</th>
                    <th className="th w-14 px-3">
                      <span className="sr-only">Edit</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b border-line">
                    <td className="px-3 py-2.5">
                      Crop type <span className="text-[12px] text-muted">(built-in)</span>
                    </td>
                    <td className="px-3 py-2.5">Multi-select</td>
                    <td className="max-w-64 px-3 py-2.5 text-muted">
                      {cropDef?.options.length ? summarise(cropDef.options) : d.crops.length ? summarise(d.crops.map((c) => c.name)) : 'Values entered on profiles and imports'}
                    </td>
                    <td className="px-3 py-2.5">
                      <Badge tone="green">Yes</Badge>
                    </td>
                    <td className="px-3 py-2.5 text-right text-muted tabular-nums">{d.crops.length ? `${plural(d.crops.length, 'crop')} in use` : '–'}</td>
                    <td className="px-3 py-2.5 text-right">
                      {cropDef ? (
                        <Button size="icon-sm" variant="ghost" aria-label="Edit crop type options" onClick={() => setEditing(cropDef)}>
                          <Pencil />
                        </Button>
                      ) : (
                        <Button size="icon-sm" variant="ghost" aria-label="Crop type is built in" disabledReason="Crop type is a built-in field. Crop names come from customer profiles and imports.">
                          <Pencil />
                        </Button>
                      )}
                    </td>
                  </tr>
                  {customFields.map((f) => (
                    <tr key={f.id} className="border-b border-line last:border-0">
                      <td className="px-3 py-2.5">{f.label}</td>
                      <td className="px-3 py-2.5">{TYPE_LABEL[f.type]}</td>
                      <td className="max-w-64 px-3 py-2.5 text-muted">{summarise(f.options)}</td>
                      <td className="px-3 py-2.5">{f.usedInFilters ? <Badge tone="green">Yes</Badge> : <Badge tone="grey">No</Badge>}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{num(f.customers)}</td>
                      <td className="px-3 py-2.5 text-right">
                        <Button size="icon-sm" variant="ghost" aria-label={`Edit ${f.label}`} onClick={() => setEditing(f)}>
                          <Pencil />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-label font-semibold">Tags</span>
              {d.tags.length === 0 ? (
                <span className="text-[13px] text-muted">No tags yet</span>
              ) : (
                d.tags.slice(0, 12).map((t) => (
                  <span key={t.id} className="inline-flex h-6 items-center rounded-full bg-grey-tint px-2.5 text-[12px] font-medium" title={`${plural(t.customers, 'customer')}`}>
                    {t.name}
                  </span>
                ))
              )}
              {d.tags.length > 12 && <span className="text-[12.5px] text-muted">+{d.tags.length - 12} more</span>}
              <button type="button" className="link ml-1 text-[13px] font-semibold" onClick={() => setTagsOpen(true)}>
                Manage tags
              </button>
            </div>

            <div>
              <Button onClick={() => setEditing('new')}>
                <Plus />
                Add custom field
              </Button>
            </div>
          </>
        )}
      </CardBody>
      {editing && <FieldDialog field={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {tagsOpen && d && <TagsDialog tags={d.tags} onClose={() => setTagsOpen(false)} />}
    </Card>
  );
}

const fieldSchema = z
  .object({
    label: z.string().trim().min(1, 'Enter a field name').max(80, 'Keep the name under 80 characters'),
    type: z.enum(['TEXT', 'NUMBER', 'SELECT', 'MULTI_SELECT', 'DATE']),
    options: z.array(z.string()),
    usedInFilters: z.boolean(),
  })
  .superRefine((v, ctx) => {
    if (hasOptions(v.type) && v.options.length === 0) ctx.addIssue({ code: 'custom', path: ['options'], message: 'Add at least one option' });
  });
type FieldForm = z.infer<typeof fieldSchema>;

function FieldDialog({ field, onClose }: { field: FieldRow | null; onClose: () => void }) {
  const builtIn = field?.key === 'crop_type';
  const qc = useQueryClient();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { register, control, handleSubmit, watch, setError, formState } = useForm<FieldForm>({
    resolver: zodResolver(fieldSchema),
    defaultValues: { label: field?.label ?? '', type: field?.type ?? 'TEXT', options: field?.options ?? [], usedInFilters: field?.usedInFilters ?? true },
  });
  const type = watch('type');
  const removed = field ? field.options.filter((o) => !watch('options').includes(o)) : [];

  const save = useMutation({
    mutationFn: (v: FieldForm) =>
      field
        ? api(`/taxonomy/custom-fields/${field.id}`, { method: 'PUT', body: { label: v.label, usedInFilters: v.usedInFilters, ...(hasOptions(field.type) ? { options: v.options } : {}) } })
        : api('/taxonomy/custom-fields', { method: 'POST', body: { ...v, options: hasOptions(v.type) ? v.options : [] } }),
    onSuccess: () => {
      toast.success(field ? 'Custom field saved' : 'Custom field added');
      void qc.invalidateQueries({ queryKey: ['taxonomy'] });
      void qc.invalidateQueries({ queryKey: ['imports', 'fields'] });
      onClose();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.errors?.length) for (const er of e.errors) setError(er.path as keyof FieldForm, { message: er.message });
      toast.error(errorMessage(e));
    },
  });

  const del = async () => {
    try {
      const r = await api<{ message: string }>(`/taxonomy/custom-fields/${field!.id}`, { method: 'DELETE' });
      toast.success(r.message);
      void qc.invalidateQueries({ queryKey: ['taxonomy'] });
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
      throw e;
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={builtIn ? 'Edit crop type options' : field ? `Edit ${field.label}` : 'Add custom field'}
      description={builtIn ? 'The options offered when crops are picked on a profile. Crops already saved on customers are kept.' : field ? `Stored on ${plural(field.customers, 'customer')}.` : 'Appears on customer profiles, the import mapping and segment filters.'}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div>
            {field && !builtIn && (
              <Button variant="ghost" className="text-danger" onClick={() => setConfirmDelete(true)}>
                <Trash2 />
                Delete field
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" loading={save.isPending} onClick={handleSubmit((v) => save.mutate(v))}>
              {field ? 'Save field' : 'Add field'}
            </Button>
          </div>
        </div>
      }
    >
      <form onSubmit={handleSubmit((v) => save.mutate(v))} noValidate className="flex flex-col gap-4">
        <Field label="Name" required error={formState.errors.label?.message}>
          {(id) => <Input id={id} autoFocus={!builtIn} readOnly={builtIn} placeholder="Land holding (acres)" aria-invalid={!!formState.errors.label} {...register('label')} />}
        </Field>
        <Field label="Type" helper={field ? 'The type cannot change once the field exists.' : undefined}>
          {(id) => (
            <Select id={id} disabled={!!field} {...register('type')}>
              {Object.entries(TYPE_LABEL).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {hasOptions(type) && (
          <Field
            label="Options"
            required
            error={formState.errors.options?.message}
            helper={removed.length ? `Removing ${removed.join(', ')} hides it from the picker; values already saved on customers are kept.` : 'Type an option and press Enter.'}
          >
            {(id) => <Controller control={control} name="options" render={({ field: f }) => <TagInput id={id} value={f.value} onChange={f.onChange} placeholder="Type an option and press Enter" />} />}
          </Field>
        )}
        <Controller control={control} name="usedInFilters" render={({ field: f }) => <Checkbox checked={f.value} onCheckedChange={f.onChange} label="Used in filters" description="Show this field in the segment builder and customer filters." />} />
        <button type="submit" hidden />
      </form>
      {field && (
        <ConfirmDialog
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title={`Delete “${field.label}”?`}
          description={
            field.customers
              ? `The value is removed from ${plural(field.customers, 'customer')}. Segments that filter on this field stop matching. This cannot be undone.`
              : 'No customer has a value for this field. Segments that filter on it stop matching.'
          }
          confirmLabel="Delete field"
          tone="danger"
          onConfirm={del}
        />
      )}
    </Dialog>
  );
}

function TagsDialog({ tags, onClose }: { tags: TagRow[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [newName, setNewName] = useState('');
  const [newError, setNewError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string; error?: string } | null>(null);
  const [deleting, setDeleting] = useState<TagRow | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['taxonomy'] });
    void qc.invalidateQueries({ queryKey: ['customers'] });
  };

  const create = useMutation({
    mutationFn: (name: string) => api<TagRow>('/taxonomy/tags', { method: 'POST', body: { name } }),
    onSuccess: (t) => {
      toast.success(`Tag “${t.name}” added`);
      setNewName('');
      refresh();
    },
    onError: (e) => setNewError(e instanceof ApiError ? (e.fieldError('name') ?? e.message) : errorMessage(e)),
  });
  const rename = useMutation({
    mutationFn: (r: { id: string; name: string }) => api<TagRow>(`/taxonomy/tags/${r.id}`, { method: 'PUT', body: { name: r.name } }),
    onSuccess: () => {
      toast.success('Tag renamed');
      setRenaming(null);
      refresh();
    },
    onError: (e) => setRenaming((r) => (r ? { ...r, error: e instanceof ApiError ? (e.fieldError('name') ?? e.message) : errorMessage(e) } : r)),
  });

  useEffect(() => setNewError(null), [newName]);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Manage tags" description="Renaming a tag updates every customer that has it." size="md" footer={<Button onClick={onClose}>Done</Button>}>
      <form
        className="flex items-start gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!newName.trim()) return setNewError('Enter a tag name');
          create.mutate(newName.trim());
        }}
      >
        <Field label="New tag" error={newError} className="flex-1">
          {(id) => <Input id={id} value={newName} maxLength={60} placeholder="Kisan Mela 2026" aria-invalid={!!newError} onChange={(e) => setNewName(e.target.value)} />}
        </Field>
        <Button type="submit" className="mt-[26px]" loading={create.isPending}>
          <Plus />
          Add
        </Button>
      </form>
      <div className="mt-4 max-h-80 overflow-y-auto rounded-[10px] border border-line">
        {tags.length === 0 ? (
          <p className="px-3 py-4 text-[13px] text-muted">No tags yet.</p>
        ) : (
          <ul>
            {tags.map((t) => (
              <li key={t.id} className="flex items-center gap-2 border-b border-line px-3 py-2 last:border-0">
                {renaming?.id === t.id ? (
                  <form
                    className="flex flex-1 flex-col gap-1"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!renaming.name.trim()) return setRenaming({ ...renaming, error: 'Enter a tag name' });
                      rename.mutate({ id: t.id, name: renaming.name.trim() });
                    }}
                  >
                    <div className="flex gap-2">
                      <Input aria-label={`New name for ${t.name}`} autoFocus value={renaming.name} maxLength={60} aria-invalid={!!renaming.error} onChange={(e) => setRenaming({ id: t.id, name: e.target.value })} />
                      <Button type="submit" size="sm" variant="primary" loading={rename.isPending}>
                        Save
                      </Button>
                      <Button type="button" size="sm" variant="ghost" onClick={() => setRenaming(null)}>
                        Cancel
                      </Button>
                    </div>
                    {renaming.error && <p className="text-[12.5px] text-danger">{renaming.error}</p>}
                  </form>
                ) : (
                  <>
                    <span className="flex-1 font-medium">{t.name}</span>
                    <span className="text-[12.5px] text-muted tabular-nums">{plural(t.customers, 'customer')}</span>
                    <Button size="icon-sm" variant="ghost" aria-label={`Rename ${t.name}`} onClick={() => setRenaming({ id: t.id, name: t.name })}>
                      <Pencil />
                    </Button>
                    <Button size="icon-sm" variant="ghost" aria-label={`Delete ${t.name}`} onClick={() => setDeleting(t)}>
                      <Trash2 />
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete tag “${deleting?.name ?? ''}”?`}
        description={
          deleting?.customers
            ? `It is removed from ${plural(deleting.customers, 'customer')}. Segments and lists that use this tag stop matching them. This cannot be undone.`
            : 'No customer has this tag.'
        }
        confirmLabel="Delete tag"
        tone="danger"
        onConfirm={async () => {
          try {
            const r = await api<{ message: string }>(`/taxonomy/tags/${deleting!.id}`, { method: 'DELETE' });
            toast.success(r.message);
            refresh();
          } catch (e) {
            toast.error(errorMessage(e));
            throw e;
          }
        }}
      />
    </Dialog>
  );
}
