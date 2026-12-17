import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { api, downloadExport, type Page } from '@/lib/api';
import { num, plural } from '@/lib/format';
import { errorMessage } from '@/lib/utils';
import { Banner, Button, Checkbox, ConfirmDialog, Dialog, Field, Input, RadioCard, Select, StatusBadge, Textarea, toast } from '@/components/ui';

// ── Types mirroring backend/src/modules/customers ──

export type ConsentStatus = 'OPTED_IN' | 'UNVERIFIED' | 'OPTED_OUT' | 'NOT_GIVEN';
export type CustomerSource = 'WOO_REGISTERED' | 'WOO_GUEST' | 'EXCEL_IMPORT' | 'MANUAL';

export interface Lifecycle {
  state: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED' | 'MERGED';
  isNew: boolean;
  isRepeat: boolean;
}

export interface CustomerListItem {
  id: string;
  code: string;
  fullName: string;
  mobile: string | null;
  mobileDisplay: string | null;
  mobileValid: boolean;
  email: string | null;
  city: string | null;
  district: string | null;
  state: string | null;
  pincode: string | null;
  source: CustomerSource;
  sourceLabel: string;
  orderCount: number;
  totalSpend: number;
  lastOrderAt: string | null;
  tags: string[];
  cropTypes: string[];
  consentStatus: ConsentStatus;
  status: 'ACTIVE' | 'ARCHIVED' | 'MERGED';
  assignedToId: string | null;
  lifecycle: Lifecycle;
}

export interface CustomFieldDefinition {
  id: string;
  key: string;
  label: string;
  type: string;
  options: string[];
  usedInFilters?: boolean;
  sortOrder?: number;
}

export interface CustomerDetail {
  id: string;
  seq: number;
  code: string;
  fullName: string;
  mobile: string | null;
  mobileDisplay: string | null;
  mobileValid: boolean;
  email: string | null;
  address: string | null;
  city: string | null;
  district: string | null;
  state: string | null;
  pincode: string | null;
  country: string | null;
  source: CustomerSource;
  sourceLabel: string;
  wooCustomerId: number | null;
  cropTypes: string[];
  customFields: Record<string, unknown> | null;
  consentStatus: ConsentStatus;
  consentSource: string | null;
  consentAt: string | null;
  consentEvidence: string | null;
  optedOutAt: string | null;
  optOutReason: string | null;
  status: 'ACTIVE' | 'ARCHIVED' | 'MERGED';
  archivedAt: string | null;
  archiveReason: string | null;
  archivedByName: string | null;
  mergedInto: { id: string; code: string; fullName: string } | null;
  assignedTo: { id: string; name: string } | null;
  assignedToId: string | null;
  orderCount: number;
  totalSpend: number;
  maxOrderValue: number | null;
  firstOrderAt: string | null;
  lastOrderAt: string | null;
  createdAt: string;
  updatedAt: string;
  tags: string[];
  averageOrder: number;
  lifecycle: Lifecycle;
  highValue: boolean;
  suppressed: { reason: string | null; at: string } | null;
  merges: { id: string; mergedId: string; at: string; snapshot: Record<string, unknown> }[];
  customFieldDefinitions: CustomFieldDefinition[];
  counts: { notes: number; orders: number; recipients: number };
}

export interface Facets {
  states: { value: string; count: number }[];
  districts: { state: string | null; value: string; count: number }[];
  sources: { value: CustomerSource; label: string }[];
  tags: string[];
  crops: string[];
  consent: ConsentStatus[];
  customFields: CustomFieldDefinition[];
  users: { id: string; name: string; role: string; roleKey: string }[];
}

export interface Counts {
  all: number;
  active: number;
  inactive: number;
  archived: number;
  duplicates: number;
}

export const SOURCE_LABELS: Record<CustomerSource, string> = {
  WOO_REGISTERED: 'WooCommerce (registered)',
  WOO_GUEST: 'WooCommerce (guest)',
  EXCEL_IMPORT: 'Excel import',
  MANUAL: 'Manual entry',
};

/** Shorter label used in the list's Source column, as in the wireframe. */
export const SOURCE_SHORT: Record<CustomerSource, string> = {
  WOO_REGISTERED: 'WooCommerce',
  WOO_GUEST: 'WooCommerce (guest)',
  EXCEL_IMPORT: 'Excel import',
  MANUAL: 'Manual',
};

export const CONSENT_LABELS: Record<ConsentStatus, string> = {
  OPTED_IN: 'Opted in',
  UNVERIFIED: 'Unverified',
  OPTED_OUT: 'Opted out',
  NOT_GIVEN: 'Not given / unknown',
};

export const FOUND_BY_LABELS: Record<string, string> = {
  SCAN: 'Weekly scan',
  IMPORT: 'Excel import',
  MANUAL: 'Manual entry',
  SYNC: 'Woo sync',
  WOO_GUEST: 'Woo guest order',
  WOO: 'Woo sync',
};

/** Official state and union-territory names (same list the backend normalises to). */
export const INDIAN_STATES = [
  'Andaman and Nicobar Islands',
  'Andhra Pradesh',
  'Arunachal Pradesh',
  'Assam',
  'Bihar',
  'Chandigarh',
  'Chhattisgarh',
  'Dadra and Nagar Haveli and Daman and Diu',
  'Delhi',
  'Goa',
  'Gujarat',
  'Haryana',
  'Himachal Pradesh',
  'Jammu and Kashmir',
  'Jharkhand',
  'Karnataka',
  'Kerala',
  'Ladakh',
  'Lakshadweep',
  'Madhya Pradesh',
  'Maharashtra',
  'Manipur',
  'Meghalaya',
  'Mizoram',
  'Nagaland',
  'Odisha',
  'Puducherry',
  'Punjab',
  'Rajasthan',
  'Sikkim',
  'Tamil Nadu',
  'Telangana',
  'Tripura',
  'Uttar Pradesh',
  'Uttarakhand',
  'West Bengal',
];

export const CONSENT_SOURCES = ['Verbal, at store counter', 'Phone call', 'Signed form', 'WooCommerce checkout opt-in', 'WhatsApp reply', 'Event or field visit', 'Excel import'];

/** "+91 98140 22111" → "+91 98140 22xxx" for list views. */
export function maskMobile(display: string | null | undefined) {
  if (!display) return '–';
  return display.replace(/\d{3}$/, 'xxx');
}

export function location(c: { city?: string | null; district?: string | null; state?: string | null }) {
  const place = c.district || c.city;
  return [place, c.state].filter(Boolean).join(', ') || '–';
}

export function useFacets() {
  return useQuery({ queryKey: ['customers', 'facets'], queryFn: () => api<Facets>('/customers/facets'), staleTime: 5 * 60_000 });
}

export function useCounts() {
  return useQuery({ queryKey: ['customers', 'counts'], queryFn: () => api<Counts>('/customers/counts') });
}

/** Invalidates every customers query (list, counts, facets, profiles). */
export function useInvalidateCustomers() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ['customers'] });
}

// ── Dialogs shared by the list and the profile ──

export function ArchiveDialog({ open, onOpenChange, ids, name, onDone }: { open: boolean; onOpenChange: (v: boolean) => void; ids: string[]; name?: string; onDone?: () => void }) {
  const [reason, setReason] = useState('');
  const invalidate = useInvalidateCustomers();
  useEffect(() => {
    if (open) setReason('');
  }, [open]);
  const many = ids.length > 1;
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={many ? `Archive ${num(ids.length)} customers?` : `Archive ${name ?? 'this customer'}?`}
      description={
        many
          ? 'They will be hidden from lists, segments and campaigns. Orders stay in reports. You can restore them from the Archived tab.'
          : 'The customer is hidden from lists, segments and campaigns. Orders stay in reports. You can restore from the Archived tab.'
      }
      confirmLabel={many ? `Archive ${num(ids.length)} customers` : 'Archive customer'}
      onConfirm={async () => {
        try {
          const r = await api<{ archived: number }>('/customers/archive', { body: { ids, reason: reason.trim() || null } });
          toast.success(r.archived === 1 ? 'Customer archived' : `${num(r.archived)} customers archived`);
          await invalidate();
          onDone?.();
        } catch (e) {
          toast.error(errorMessage(e));
          throw e;
        }
      }}
    >
      <Field label="Reason (optional)">{(id) => <Textarea id={id} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={2} />}</Field>
    </ConfirmDialog>
  );
}

/** DPDP right to erasure. Irreversible: the admin types the customer code to confirm. */
export function EraseDialog({ open, onOpenChange, customer }: { open: boolean; onOpenChange: (v: boolean) => void; customer: Pick<CustomerDetail, 'id' | 'code' | 'fullName'> }) {
  const [code, setCode] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();
  useEffect(() => {
    if (open) {
      setCode('');
      setReason('');
      setError(null);
    }
  }, [open]);
  const m = useMutation({
    mutationFn: () => api<{ message: string; orders: number; recipients: number; notes: number; importRows: number }>(`/customers/${customer.id}/erase`, { body: { confirmCode: code.trim(), reason: reason.trim() || null } }),
    onSuccess: (r) => {
      toast.success(`${r.message} ${plural(r.orders, 'order')} anonymised.`);
      qc.invalidateQueries({ queryKey: ['customers'] });
      qc.invalidateQueries({ queryKey: ['lists'] });
      onOpenChange(false);
    },
    onError: (e) => {
      const fe = (e as { errors?: { path: string; message: string }[] }).errors?.find((x) => x.path === 'confirmCode');
      if (fe) setError(fe.message);
      else toast.error(errorMessage(e));
    },
  });
  const matches = code.trim().toUpperCase() === customer.code.toUpperCase();
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => !m.isPending && onOpenChange(v)}
      icon="danger"
      title={`Erase ${customer.fullName}’s personal data?`}
      description="Use this when the customer asks for their data to be erased. This cannot be undone."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)} disabled={m.isPending}>
            Cancel
          </Button>
          <Button variant="danger" loading={m.isPending} disabled={!matches} onClick={() => m.mutate()}>
            Erase personal data
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 text-[13.5px]">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-[10px] border border-line p-3">
            <p className="mb-1 font-semibold">Removed</p>
            <ul className="list-disc pl-4 text-muted">
              <li>Name, mobile, email and address</li>
              <li>Tags, crops, custom fields and notes</li>
              <li>List memberships and consent evidence</li>
              <li>Personal fields on orders, campaign recipients and import rows</li>
            </ul>
          </div>
          <div className="rounded-[10px] border border-line p-3">
            <p className="mb-1 font-semibold">Kept</p>
            <ul className="list-disc pl-4 text-muted">
              <li>Orders: amounts, dates, products and state, for sales reports</li>
              <li>The opt-out suppression, so the number is never messaged again</li>
              <li>Audit log entries, until the audit retention period</li>
            </ul>
          </div>
        </div>
        <p>The profile stays as “Erased customer {customer.code}” and is archived.</p>
        <Field label={`Type ${customer.code} to confirm`} required error={error}>
          {(id) => (
            <Input
              id={id}
              autoComplete="off"
              value={code}
              aria-invalid={Boolean(error)}
              onChange={(e) => {
                setCode(e.target.value);
                setError(null);
              }}
              placeholder={customer.code}
            />
          )}
        </Field>
        <Field label="Reason (optional)" helper="For example, the date and channel of the customer’s request.">
          {(id) => <Textarea id={id} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />}
        </Field>
      </div>
    </Dialog>
  );
}

export function AddNoteDialog({ open, onOpenChange, customerId, name }: { open: boolean; onOpenChange: (v: boolean) => void; customerId: string; name?: string }) {
  const [body, setBody] = useState('');
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: () => api(`/customers/${customerId}/notes`, { body: { body } }),
    onSuccess: () => {
      toast.success('Note added');
      qc.invalidateQueries({ queryKey: ['customers', customerId] });
      onOpenChange(false);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  useEffect(() => {
    if (open) setBody('');
  }, [open]);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={name ? `Add note for ${name}` : 'Add note'}
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" loading={m.isPending} disabled={!body.trim()} onClick={() => m.mutate()}>
            Save note
          </Button>
        </>
      }
    >
      <Field label="Internal note" helper="Visible to staff only. Customers never see notes.">
        {(id) => <Textarea id={id} autoFocus value={body} onChange={(e) => setBody(e.target.value)} maxLength={4000} rows={4} />}
      </Field>
    </Dialog>
  );
}

interface ListSummary {
  id: string;
  name: string;
  type: 'STATIC' | 'DYNAMIC';
  memberCount: number;
}

export function AddToListDialog({ open, onOpenChange, ids, onDone }: { open: boolean; onOpenChange: (v: boolean) => void; ids: string[]; onDone?: () => void }) {
  const [mode, setMode] = useState<'existing' | 'new'>('existing');
  const [listId, setListId] = useState('');
  const [name, setName] = useState('');
  const lists = useQuery({
    queryKey: ['lists', 'static-options'],
    queryFn: () => api<Page<ListSummary>>('/lists', { query: { type: 'STATIC', pageSize: 200 } }),
    enabled: open,
  });
  const qc = useQueryClient();
  useEffect(() => {
    if (open) {
      setListId('');
      setName('');
    }
  }, [open]);
  useEffect(() => {
    if (lists.data && lists.data.items.length === 0) setMode('new');
  }, [lists.data]);
  const m = useMutation({
    mutationFn: async () => {
      if (mode === 'new') {
        const l = await api<{ id: string; name: string }>('/lists', { body: { name: name.trim(), type: 'STATIC', customerIds: ids, sourceLabel: 'Selected from Customers' } });
        return { name: l.name, added: ids.length };
      }
      const r = await api<{ added?: number }>(`/lists/${listId}/members`, { body: { customerIds: ids } });
      return { name: lists.data?.items.find((l) => l.id === listId)?.name ?? 'list', added: r?.added ?? ids.length };
    },
    onSuccess: (r) => {
      toast.success(`${plural(r.added, 'customer')} added to “${r.name}”`);
      qc.invalidateQueries({ queryKey: ['lists'] });
      onOpenChange(false);
      onDone?.();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const canSave = mode === 'new' ? name.trim().length > 0 : Boolean(listId);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Add ${plural(ids.length, 'customer')} to a static list`}
      description="Static lists keep exactly the customers you add. Dynamic lists are built from segment rules on the Lists page."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" loading={m.isPending} disabled={!canSave} onClick={() => m.mutate()}>
            Add to list
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="grid gap-2 sm:grid-cols-2">
          <RadioCard name="list-mode" value="existing" checked={mode === 'existing'} onChange={() => setMode('existing')} label="Existing static list" disabled={lists.data?.items.length === 0} />
          <RadioCard name="list-mode" value="new" checked={mode === 'new'} onChange={() => setMode('new')} label="New static list" />
        </div>
        {mode === 'existing' ? (
          <Field label="List" error={lists.isError ? errorMessage(lists.error) : undefined}>
            {(id) => (
              <Select id={id} value={listId} onChange={(e) => setListId(e.target.value)} disabled={lists.isLoading}>
                <option value="">{lists.isLoading ? 'Loading lists…' : 'Choose a list'}</option>
                {lists.data?.items.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name} ({num(l.memberCount)})
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : (
          <Field label="List name" required>
            {(id) => <Input id={id} autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={200} placeholder="e.g. Wheat growers – Ludhiana" />}
          </Field>
        )}
      </div>
    </Dialog>
  );
}

export function AddTagDialog({ open, onOpenChange, ids, suggestions, onDone }: { open: boolean; onOpenChange: (v: boolean) => void; ids: string[]; suggestions: string[]; onDone?: () => void }) {
  const [tag, setTag] = useState('');
  const invalidate = useInvalidateCustomers();
  useEffect(() => {
    if (open) setTag('');
  }, [open]);
  const m = useMutation({
    mutationFn: () => api<{ tag: string; added: number }>('/customers/tags', { body: { ids, tag: tag.trim() } }),
    onSuccess: (r) => {
      toast.success(`Tag “${r.tag}” added to ${plural(ids.length, 'customer')}`);
      invalidate();
      onOpenChange(false);
      onDone?.();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const listId = 'tag-suggestions';
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Add tag to ${plural(ids.length, 'customer')}`}
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" loading={m.isPending} disabled={!tag.trim()} onClick={() => m.mutate()}>
            Add tag
          </Button>
        </>
      }
    >
      <Field label="Tag" helper="Choose an existing tag or type a new one.">
        {(id) => (
          <>
            <Input id={id} autoFocus list={listId} value={tag} maxLength={60} onChange={(e) => setTag(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && tag.trim() && m.mutate()} />
            <datalist id={listId}>
              {suggestions.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </>
        )}
      </Field>
    </Dialog>
  );
}

export function AssignDialog({ open, onOpenChange, ids, users, onDone }: { open: boolean; onOpenChange: (v: boolean) => void; ids: string[]; users: Facets['users']; onDone?: () => void }) {
  const [userId, setUserId] = useState('');
  const invalidate = useInvalidateCustomers();
  useEffect(() => {
    if (open) setUserId('');
  }, [open]);
  const m = useMutation({
    mutationFn: () => api<{ updated: number }>('/customers/assign', { body: { ids, userId: userId === '__none' ? null : userId } }),
    onSuccess: (r) => {
      const u = users.find((x) => x.id === userId);
      toast.success(u ? `${plural(r.updated, 'customer')} assigned to ${u.name}` : `${plural(r.updated, 'customer')} unassigned`);
      invalidate();
      onOpenChange(false);
      onDone?.();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Assign ${plural(ids.length, 'customer')}`}
      description="Sales executives see only customers assigned to them."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" loading={m.isPending} disabled={!userId} onClick={() => m.mutate()}>
            Assign
          </Button>
        </>
      }
    >
      <Field label="Sales executive">
        {(id) => (
          <Select id={id} value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">Choose a user</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name} · {u.role}
              </option>
            ))}
            <option value="__none">No one (unassign)</option>
          </Select>
        )}
      </Field>
      {users.length <= 1 && <p className="mt-2 text-helper text-muted">Only the Super Admin account exists for now. Sales executive accounts come with the additional roles.</p>}
    </Dialog>
  );
}

interface ExportJob {
  id: string;
  status: 'QUEUED' | 'RUNNING' | 'READY' | 'FAILED' | 'EXPIRED';
  error?: string | null;
  rowCount?: number | null;
}

export function ExportDialog({ open, onOpenChange, count, filters, title }: { open: boolean; onOpenChange: (v: boolean) => void; count: number; filters: Record<string, unknown>; title?: string }) {
  const [format, setFormat] = useState<'XLSX' | 'CSV'>('XLSX');
  const [includeConsent, setIncludeConsent] = useState(true);
  const [jobId, setJobId] = useState<string | null>(null);
  useEffect(() => {
    if (open) setJobId(null);
  }, [open]);
  const start = useMutation({
    mutationFn: () => api<{ id: string; message: string }>('/customers/export', { body: { filters, format, includeConsent, count } }),
    onSuccess: (r) => setJobId(r.id),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const job = useQuery({
    queryKey: ['exports', jobId],
    queryFn: () => api<ExportJob>(`/exports/${jobId}`),
    enabled: Boolean(jobId),
    refetchInterval: (q) => (q.state.data && ['READY', 'FAILED', 'EXPIRED'].includes(q.state.data.status) ? false : 1500),
  });
  const status = job.data?.status;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title ?? `Export ${plural(count, 'customer')}`}
      description="Exports contain personal data. The file link expires in 24 hours and this export is recorded in the audit log."
      footer={
        jobId ? (
          <>
            <Button onClick={() => onOpenChange(false)}>Close</Button>
            <Button
              variant="primary"
              disabled={status !== 'READY'}
              loading={!status || status === 'QUEUED' || status === 'RUNNING'}
              loadingText="Preparing file…"
              onClick={() => downloadExport(jobId).catch((e) => toast.error(errorMessage(e)))}
            >
              <Download />
              Download
            </Button>
          </>
        ) : (
          <>
            <Button onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button variant="primary" loading={start.isPending} disabled={count === 0} onClick={() => start.mutate()}>
              Start export
            </Button>
          </>
        )
      }
    >
      {jobId ? (
        <div className="flex flex-col gap-3">
          {status === 'FAILED' ? (
            <Banner tone="danger" title="Export failed">
              {job.data?.error ?? 'The file could not be built. Nothing was downloaded.'}
            </Banner>
          ) : status === 'READY' ? (
            <Banner tone="success" title="File ready">
              Download it now, or later from Import / Export › Exports.
            </Banner>
          ) : (
            <p className="flex items-center gap-2 text-[13.5px]">
              <StatusBadge status={status ?? 'QUEUED'} /> The file is being built. You can close this window; it will be in Import / Export › Exports.
            </p>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <Field label="Format">
            <div className="grid gap-2 sm:grid-cols-2">
              <RadioCard name="export-format" value="XLSX" checked={format === 'XLSX'} onChange={() => setFormat('XLSX')} label="Excel (.xlsx)" />
              <RadioCard name="export-format" value="CSV" checked={format === 'CSV'} onChange={() => setFormat('CSV')} label="CSV" />
            </div>
          </Field>
          <Checkbox checked={includeConsent} onCheckedChange={setIncludeConsent} label="Include marketing consent columns" />
        </div>
      )}
    </Dialog>
  );
}

export function ConsentDialog({
  open,
  onOpenChange,
  customer,
  mode,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  customer: Pick<CustomerDetail, 'id' | 'fullName' | 'consentStatus'>;
  mode: 'opt-out' | 'update';
}) {
  const today = new Date().toISOString().slice(0, 10);
  const [status, setStatus] = useState<ConsentStatus>('OPTED_IN');
  const [source, setSource] = useState('');
  const [evidence, setEvidence] = useState('');
  const [reason, setReason] = useState('');
  const [date, setDate] = useState(today);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const qc = useQueryClient();
  useEffect(() => {
    if (open) {
      setStatus(mode === 'opt-out' ? 'OPTED_OUT' : customer.consentStatus === 'OPTED_IN' ? 'OPTED_IN' : 'OPTED_IN');
      setSource(mode === 'opt-out' ? 'Customer asked by phone' : '');
      setEvidence('');
      setReason('');
      setDate(today);
      setErrors({});
    }
  }, [open, mode, customer.consentStatus, today]);
  const m = useMutation({
    mutationFn: () => api(`/customers/${customer.id}/consent`, { body: { status, source: source || null, evidence: evidence || null, reason: reason || null, date } }),
    onSuccess: () => {
      toast.success(status === 'OPTED_OUT' ? 'Opt-out recorded' : 'Consent updated');
      qc.invalidateQueries({ queryKey: ['customers'] });
      onOpenChange(false);
    },
    onError: (e) => {
      const err = e as { errors?: { path: string; message: string }[] };
      if (err.errors?.length) setErrors(Object.fromEntries(err.errors.map((x) => [x.path, x.message])));
      toast.error(errorMessage(e));
    },
  });
  const submit = () => {
    const errs: Record<string, string> = {};
    if (status === 'OPTED_IN' && !source.trim()) errs.source = 'Consent source is required';
    if (!date) errs.date = 'Enter a date';
    setErrors(errs);
    if (!Object.keys(errs).length) m.mutate();
  };
  const optOut = mode === 'opt-out';
  const first = customer.fullName.split(' ')[0];
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={optOut ? 'Record opt-out' : 'Update consent'}
      description={optOut ? `${first} will be excluded from all future WhatsApp campaigns, including scheduled ones that have not started.` : 'Every change is kept as consent history and written to the audit log.'}
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant={optOut ? 'danger' : 'primary'} loading={m.isPending} onClick={submit}>
            {optOut ? 'Record opt-out' : 'Save consent'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {!optOut && (
          <Field label="Marketing consent" required>
            <div className="flex flex-col gap-2">
              {(['OPTED_IN', 'NOT_GIVEN', 'UNVERIFIED', 'OPTED_OUT'] as ConsentStatus[]).map((s) => (
                <RadioCard key={s} name="consent-status" value={s} checked={status === s} onChange={() => setStatus(s)} label={CONSENT_LABELS[s]} />
              ))}
            </div>
          </Field>
        )}
        <Field label={optOut ? 'How did the customer opt out?' : 'Consent source'} required={status === 'OPTED_IN'} error={errors.source}>
          {(id) =>
            optOut ? (
              <Select id={id} value={source} onChange={(e) => setSource(e.target.value)}>
                {['Customer asked by phone', 'Replied STOP on WhatsApp', 'Asked at store counter', 'Written request', 'Other'].map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </Select>
            ) : (
              <>
                <Input id={id} list="consent-sources" value={source} onChange={(e) => setSource(e.target.value)} placeholder="e.g. Verbal, at store counter" aria-invalid={Boolean(errors.source)} />
                <datalist id="consent-sources">
                  {CONSENT_SOURCES.map((s) => (
                    <option key={s} value={s} />
                  ))}
                </datalist>
              </>
            )
          }
        </Field>
        {optOut ? (
          <Field label="Reason (optional)">{(id) => <Textarea id={id} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />}</Field>
        ) : (
          <Field label="Evidence reference" helper="Form number or file. Required for audits of imported contacts.">
            {(id) => <Input id={id} value={evidence} onChange={(e) => setEvidence(e.target.value)} maxLength={500} />}
          </Field>
        )}
        <Field label="Date" required error={errors.date}>
          {(id) => <Input id={id} type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} />}
        </Field>
      </div>
    </Dialog>
  );
}
