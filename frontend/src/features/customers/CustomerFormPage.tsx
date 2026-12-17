import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useBlocker, useNavigate, useParams } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Archive } from 'lucide-react';
import { ApiError, api } from '@/lib/api';
import { P, useCan } from '@/lib/auth';
import { isoDay } from '@/lib/format';
import { Banner, Button, Card, CardBody, CardHeader, ConfirmDialog, ErrorState, Field, Input, LoadingRows, PageHeader, RadioCard, Select, TagInput, Textarea, toast } from '@/components/ui';
import { ArchiveDialog, CONSENT_SOURCES, INDIAN_STATES, SOURCE_LABELS, useFacets, type ConsentStatus, type CustomFieldDefinition, type CustomerDetail } from './shared';

const MOBILE_MSG = 'Enter a 10-digit Indian mobile number';

function mobileDigits(v: string) {
  let d = v.replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return d;
}

const schema = z
  .object({
    fullName: z.string().trim().min(1, 'Enter the customer’s full name').max(200),
    mobile: z.string().trim().refine((v) => /^[6-9]\d{9}$/.test(mobileDigits(v)), MOBILE_MSG),
    email: z
      .string()
      .trim()
      .refine((v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Enter a valid email address'),
    address: z.string().max(500),
    city: z.string().max(200),
    district: z.string().max(200),
    state: z.string().min(1, 'Choose a state'),
    pincode: z.string().trim().refine((v) => /^\d{6}$/.test(v.replace(/\s/g, '')), 'PIN code must have 6 digits'),
    country: z.string().max(100),
    tags: z.array(z.string()),
    cropTypes: z.array(z.string()),
    customFields: z.record(z.string(), z.unknown()),
    assignedToId: z.string(),
    consentStatus: z.enum(['OPTED_IN', 'UNVERIFIED', 'OPTED_OUT', 'NOT_GIVEN']),
    consentSource: z.string().max(500),
    consentAt: z.string(),
    consentEvidence: z.string().max(500),
    note: z.string().max(4000),
  })
  .superRefine((v, ctx) => {
    if (v.consentStatus === 'OPTED_IN') {
      if (!v.consentSource.trim()) ctx.addIssue({ code: 'custom', path: ['consentSource'], message: 'Consent source is required' });
      if (!v.consentAt) ctx.addIssue({ code: 'custom', path: ['consentAt'], message: 'Consent date is required' });
    }
    if (v.consentAt && v.consentAt > isoDay(new Date())) ctx.addIssue({ code: 'custom', path: ['consentAt'], message: 'Consent date cannot be in the future' });
  });
type Form = z.infer<typeof schema>;

const EMPTY: Form = {
  fullName: '',
  mobile: '',
  email: '',
  address: '',
  city: '',
  district: '',
  state: '',
  pincode: '',
  country: 'India',
  tags: [],
  cropTypes: [],
  customFields: {},
  assignedToId: '',
  consentStatus: 'NOT_GIVEN',
  consentSource: '',
  consentAt: '',
  consentEvidence: '',
  note: '',
};

function fromCustomer(c: CustomerDetail): Form {
  const digits = c.mobile ? mobileDigits(c.mobile) : '';
  return {
    fullName: c.fullName,
    mobile: digits ? `${digits.slice(0, 5)} ${digits.slice(5)}` : '',
    email: c.email ?? '',
    address: c.address ?? '',
    city: c.city ?? '',
    district: c.district ?? '',
    state: c.state ?? '',
    pincode: c.pincode ?? '',
    country: c.country ?? 'India',
    tags: c.tags,
    cropTypes: c.cropTypes,
    customFields: (c.customFields as Record<string, unknown>) ?? {},
    assignedToId: c.assignedToId ?? '',
    consentStatus: c.consentStatus,
    consentSource: c.consentSource ?? '',
    consentAt: c.consentAt ? isoDay(new Date(c.consentAt)) : '',
    consentEvidence: c.consentEvidence ?? '',
    note: '',
  };
}

interface Duplicate {
  message: string;
  existing: { id: string; code: string; fullName: string; district?: string | null };
}

const CONSENT_OPTIONS: { value: ConsentStatus; label: string; description: string }[] = [
  { value: 'OPTED_IN', label: 'Opted in', description: 'Customer agreed to receive WhatsApp promotions' },
  { value: 'NOT_GIVEN', label: 'Not given / unknown', description: 'Excluded from campaigns until consent is recorded' },
  { value: 'OPTED_OUT', label: 'Opted out', description: 'Excluded from all campaigns' },
];

export function CustomerFormPage() {
  const { customerId } = useParams({ strict: false }) as { customerId?: string };
  const isEdit = Boolean(customerId);
  const existing = useQuery({ queryKey: ['customers', customerId], queryFn: () => api<CustomerDetail>(`/customers/${customerId}`), enabled: isEdit });

  if (isEdit && existing.isError) {
    return (
      <div>
        <PageHeader title="Edit customer" crumbs={[{ label: 'Customers', to: '/customers' }, { label: 'Edit customer' }]} />
        <Card>
          <ErrorState error={existing.error} onRetry={() => existing.refetch()} />
        </Card>
      </div>
    );
  }
  if (isEdit && !existing.data) {
    return (
      <div>
        <PageHeader title="Edit customer" crumbs={[{ label: 'Customers', to: '/customers' }, { label: 'Edit customer' }]} />
        <Card>
          <LoadingRows rows={8} cols={3} />
        </Card>
      </div>
    );
  }
  return <CustomerForm key={customerId ?? 'new'} customer={existing.data} />;
}

function CustomerForm({ customer }: { customer?: CustomerDetail }) {
  const isEdit = Boolean(customer);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const can = useCan();
  const facets = useFacets();
  const [duplicate, setDuplicate] = useState<Duplicate | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const saved = useRef(false);
  const topRef = useRef<HTMLDivElement>(null);

  const form = useForm<Form>({ resolver: zodResolver(schema), defaultValues: customer ? fromCustomer(customer) : EMPTY, mode: 'onTouched' });
  const { register, control, handleSubmit, watch, setError, formState } = form;
  const { errors, isDirty, isSubmitting } = formState;
  const consentStatus = watch('consentStatus');
  const state = watch('state');

  const blocker = useBlocker({ shouldBlockFn: () => isDirty && !saved.current, withResolver: true, enableBeforeUnload: () => isDirty && !saved.current });

  const errorCount = Object.keys(errors).length;
  useEffect(() => {
    if (errorCount === 0) setSummary(null);
  }, [errorCount]);

  const definitions: CustomFieldDefinition[] = (customer?.customFieldDefinitions ?? facets.data?.customFields ?? []).filter((f) => f.key !== 'crop_type');
  const cropOptions = useMemo(() => facets.data?.crops ?? [], [facets.data]);
  const districtOptions = useMemo(() => [...new Set((facets.data?.districts ?? []).filter((d) => !state || d.state === state).map((d) => d.value))], [facets.data, state]);
  const consentOptions = consentStatus === 'UNVERIFIED' || customer?.consentStatus === 'UNVERIFIED' ? [...CONSENT_OPTIONS, { value: 'UNVERIFIED' as const, label: 'Unverified', description: 'Imported without proof of consent; excluded until verified' }] : CONSENT_OPTIONS;

  const scrollTop = () => topRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  const submit = async (v: Form, duplicateAction?: 'review') => {
    setServerError(null);
    setSummary(null);
    const body = {
      fullName: v.fullName,
      mobile: mobileDigits(v.mobile),
      email: v.email || null,
      address: v.address || null,
      city: v.city || null,
      district: v.district || null,
      state: v.state,
      pincode: v.pincode.replace(/\s/g, ''),
      country: v.country || 'India',
      tags: v.tags,
      cropTypes: v.cropTypes,
      customFields: Object.fromEntries(Object.entries(v.customFields).filter(([, x]) => x !== '' && x !== null && x !== undefined && !(Array.isArray(x) && x.length === 0))),
      assignedToId: v.assignedToId || null,
      consentStatus: v.consentStatus,
      consentSource: v.consentSource || null,
      consentAt: v.consentAt || null,
      consentEvidence: v.consentEvidence || null,
      note: v.note || null,
      ...(duplicateAction ? { duplicateAction } : {}),
    };
    try {
      const res = await api<CustomerDetail>(isEdit ? `/customers/${customer!.id}` : '/customers', { method: isEdit ? 'PUT' : 'POST', body });
      saved.current = true;
      setDuplicate(null);
      await qc.invalidateQueries({ queryKey: ['customers'] });
      toast.success(isEdit ? 'Changes saved' : duplicateAction ? 'Customer created and sent to duplicate review. Opening profile…' : 'Customer created. Opening profile…');
      navigate({ to: '/customers/$customerId', params: { customerId: res.id } });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.code === 'POSSIBLE_DUPLICATE') {
        setDuplicate({ message: e.message, existing: e.data.existing as Duplicate['existing'] });
        scrollTop();
      } else if (e instanceof ApiError && e.status === 400 && e.errors?.length) {
        for (const err of e.errors) setError(err.path as keyof Form, { type: 'server', message: err.message });
        const n = new Set(e.errors.map((x) => x.path)).size;
        setSummary(`${n} field${n === 1 ? ' needs' : 's need'} attention before you can save.`);
        scrollTop();
      } else if (e instanceof ApiError && e.status < 500) {
        setServerError(e.message);
        scrollTop();
      } else {
        setServerError('We could not save this customer. Nothing was changed. Try again in a moment.');
        scrollTop();
      }
    }
  };

  const onInvalid = (errs: Record<string, unknown>) => {
    const n = Object.keys(errs).length;
    setSummary(`${n} field${n === 1 ? ' needs' : 's need'} attention before you can save.`);
    scrollTop();
  };

  const err = (k: keyof Form) => errors[k]?.message as string | undefined;
  const title = isEdit ? 'Edit customer' : 'Add customer';
  const backTo = () => (isEdit ? navigate({ to: '/customers/$customerId', params: { customerId: customer!.id } }) : navigate({ to: '/customers' }));

  return (
    <form onSubmit={handleSubmit((v) => submit(v), onInvalid)} noValidate>
      <div ref={topRef} className="scroll-mt-20" />
      <PageHeader
        crumbs={[{ label: 'Customers', to: '/customers' }, ...(isEdit ? [{ label: customer!.fullName, to: '/customers/$customerId', params: { customerId: customer!.id } }] : []), { label: title }]}
        title={title}
        subtitle={isEdit ? `${customer!.code} · Changes stay in the CRM and are not sent to WooCommerce.` : 'Create a customer by hand. Synced and imported customers are edited here too.'}
      />

      <div className="mb-4 flex flex-col gap-3 empty:hidden">
        {summary && errorCount > 0 && <Banner tone="danger" title={summary} />}
        {serverError && (
          <Banner tone="danger" title="Save failed">
            {serverError}
          </Banner>
        )}
        {duplicate && (
          <Banner
            tone="warning"
            title="Possible duplicate"
            action={
              <div className="flex flex-wrap gap-2">
                <Button size="sm" asChild>
                  <Link to="/customers/$customerId" params={{ customerId: duplicate.existing.id }}>
                    Open existing profile
                  </Link>
                </Button>
                <Button size="sm" variant="ghost" loading={isSubmitting} onClick={handleSubmit((v) => submit(v, 'review'), onInvalid)}>
                  Save and send to duplicate review
                </Button>
              </div>
            }
          >
            {duplicate.message}
          </Banner>
        )}
      </div>

      <div className="flex flex-col gap-4">
        <Card>
          <CardHeader title="Identity" />
          <CardBody className="grid gap-4 md:grid-cols-3">
            <Field label="Full name" required error={err('fullName')}>
              {(id) => <Input id={id} autoComplete="off" aria-invalid={Boolean(errors.fullName)} {...register('fullName')} />}
            </Field>
            <Field label="Mobile number" required error={err('mobile')} helper="10 digits; +91 is added automatically">
              {(id) => <Input id={id} inputMode="tel" autoComplete="off" placeholder="98140 22111" aria-invalid={Boolean(errors.mobile)} {...register('mobile')} />}
            </Field>
            <Field label="Email" error={err('email')} helper="Optional. Used to match WooCommerce accounts.">
              {(id) => <Input id={id} type="email" autoComplete="off" placeholder="name@example.com" aria-invalid={Boolean(errors.email)} {...register('email')} />}
            </Field>
            <Field label="Customer source" helper="Set automatically for synced and imported records">
              {(id) => (
                <Select id={id} value={customer?.source ?? 'MANUAL'} disabled>
                  <option value={customer?.source ?? 'MANUAL'}>{SOURCE_LABELS[customer?.source ?? 'MANUAL']}</option>
                </Select>
              )}
            </Field>
            {customer?.wooCustomerId ? (
              <Field label="Woo customer ID" helper="Read-only. WooCommerce stays the source of orders.">
                {(id) => <Input id={id} value={`#${customer.wooCustomerId}`} readOnly disabled />}
              </Field>
            ) : null}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Location" />
          <CardBody className="grid gap-4 md:grid-cols-3">
            <Field label="Address" error={err('address')}>
              {(id) => <Input id={id} {...register('address')} />}
            </Field>
            <Field label="City / village" error={err('city')}>
              {(id) => <Input id={id} {...register('city')} />}
            </Field>
            <Field label="District" error={err('district')}>
              {(id) => (
                <>
                  <Input id={id} list="district-options" {...register('district')} />
                  <datalist id="district-options">
                    {districtOptions.map((d) => (
                      <option key={d} value={d} />
                    ))}
                  </datalist>
                </>
              )}
            </Field>
            <Field label="State" required error={err('state')}>
              {(id) => (
                <Select id={id} aria-invalid={Boolean(errors.state)} {...register('state')}>
                  <option value="">Choose a state</option>
                  {INDIAN_STATES.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="PIN code" required error={err('pincode')}>
              {(id) => <Input id={id} inputMode="numeric" maxLength={7} aria-invalid={Boolean(errors.pincode)} {...register('pincode')} />}
            </Field>
            <Field label="Country">{(id) => <Input id={id} {...register('country')} />}</Field>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Classification" subtitle="Tags and custom fields are managed in Settings." />
          <CardBody className="grid gap-4 md:grid-cols-3">
            <Field label="Tags" helper="Type to search or create a tag">
              {(id) => <Controller control={control} name="tags" render={({ field }) => <TagInput id={id} value={field.value} onChange={field.onChange} suggestions={facets.data?.tags ?? []} />} />}
            </Field>
            <Field label="Crop type" helper="Only where recorded">
              {(id) => <Controller control={control} name="cropTypes" render={({ field }) => <TagInput id={id} value={field.value} onChange={field.onChange} suggestions={cropOptions} placeholder="Type a crop" />} />}
            </Field>
            {definitions.map((f) => (
              <Field key={f.key} label={f.label}>
                {(id) => <Controller control={control} name="customFields" render={({ field }) => <CustomFieldInput id={id} def={f} value={field.value[f.key]} onChange={(x) => field.onChange({ ...field.value, [f.key]: x })} />} />}
              </Field>
            ))}
            <Field label="Assigned sales executive">
              {(id) => (
                <Select id={id} {...register('assignedToId')}>
                  <option value="">Not assigned</option>
                  {(facets.data?.users ?? []).map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Marketing" subtitle="Required by the compliance rules in the scope: consent, opt-out and suppression are tracked per customer." />
          <CardBody className="flex flex-col gap-4">
            <Field label="Marketing consent" required error={err('consentStatus')}>
              <Controller
                control={control}
                name="consentStatus"
                render={({ field }) => (
                  <div className="grid gap-2 md:grid-cols-3" role="radiogroup" aria-label="Marketing consent">
                    {consentOptions.map((o) => (
                      <RadioCard key={o.value} name="consentStatus" value={o.value} checked={field.value === o.value} onChange={(v) => field.onChange(v)} label={o.label} description={o.description} />
                    ))}
                  </div>
                )}
              />
            </Field>
            <div className="grid gap-4 md:grid-cols-3">
              <Field label="Consent source" required={consentStatus === 'OPTED_IN'} error={err('consentSource')}>
                {(id) => (
                  <>
                    <Input id={id} list="consent-source-options" placeholder="e.g. Verbal, at store counter" aria-invalid={Boolean(errors.consentSource)} {...register('consentSource')} />
                    <datalist id="consent-source-options">
                      {CONSENT_SOURCES.map((s) => (
                        <option key={s} value={s} />
                      ))}
                    </datalist>
                  </>
                )}
              </Field>
              <Field label="Consent date" required={consentStatus === 'OPTED_IN'} error={err('consentAt')}>
                {(id) => <Input id={id} type="date" max={isoDay(new Date())} aria-invalid={Boolean(errors.consentAt)} {...register('consentAt')} />}
              </Field>
              <Field label="Evidence reference" helper="Required for audits of imported contacts" error={err('consentEvidence')}>
                {(id) => <Input id={id} placeholder="Form number or file" {...register('consentEvidence')} />}
              </Field>
            </div>
            {isEdit && customer!.consentStatus !== consentStatus && <p className="text-helper text-muted">Changing consent adds an entry to this customer’s consent history.</p>}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Notes" />
          <CardBody>
            <Field label="Internal note" helper={isEdit ? 'Added to the customer’s notes when you save.' : undefined}>
              {(id) => <Textarea id={id} placeholder="Visible to staff only" maxLength={4000} {...register('note')} />}
            </Field>
          </CardBody>
        </Card>

        <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-line bg-white px-5 py-3 shadow-[0_-4px_16px_rgba(0,0,0,0.04)]">
          <p className="text-[12.5px] text-muted">
            Fields marked <span className="text-danger">*</span> are required. Changes stay in the CRM and are not sent to WooCommerce.
          </p>
          <div className="flex flex-wrap gap-2">
            {isEdit && can(P.CUSTOMERS_ARCHIVE) && customer!.status === 'ACTIVE' && (
              <Button variant="ghost" className="text-danger" onClick={() => setArchiveOpen(true)}>
                <Archive />
                Archive
              </Button>
            )}
            <Button onClick={backTo} disabled={isSubmitting}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={isSubmitting} loadingText="Saving…">
              {isEdit ? 'Save changes' : 'Save customer'}
            </Button>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={blocker.status === 'blocked'}
        onOpenChange={(v) => !v && blocker.status === 'blocked' && blocker.reset()}
        title="Leave without saving?"
        description="You have unsaved changes to this customer."
        cancelLabel="Stay"
        confirmLabel="Discard changes"
        onConfirm={() => {
          if (blocker.status === 'blocked') blocker.proceed();
        }}
      />
      {isEdit && (
        <ArchiveDialog
          open={archiveOpen}
          onOpenChange={setArchiveOpen}
          ids={[customer!.id]}
          name={customer!.fullName}
          onDone={() => {
            saved.current = true;
            navigate({ to: '/customers/$customerId', params: { customerId: customer!.id } });
          }}
        />
      )}
    </form>
  );
}

function CustomFieldInput({ id, def, value, onChange }: { id: string; def: CustomFieldDefinition; value: unknown; onChange: (v: unknown) => void }) {
  const str = value === null || value === undefined ? '' : String(value);
  switch (def.type) {
    case 'NUMBER':
      return <Input id={id} type="number" inputMode="decimal" value={str} onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))} />;
    case 'DATE':
      return <Input id={id} type="date" value={str.slice(0, 10)} onChange={(e) => onChange(e.target.value)} />;
    case 'SELECT':
      return (
        <Select id={id} value={str} onChange={(e) => onChange(e.target.value)}>
          <option value="">Not recorded</option>
          {def.options.map((o) => (
            <option key={o}>{o}</option>
          ))}
          {str && !def.options.includes(str) && <option>{str}</option>}
        </Select>
      );
    case 'MULTI_SELECT':
      return <TagInput id={id} value={Array.isArray(value) ? value.map(String) : str ? [str] : []} onChange={onChange} suggestions={def.options} placeholder="Type to choose" />;
    default:
      return <Input id={id} value={str} onChange={(e) => onChange(e.target.value)} />;
  }
}
