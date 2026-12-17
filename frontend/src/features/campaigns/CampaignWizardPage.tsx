import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, ImageIcon, Plus, Send, Upload } from 'lucide-react';
import { ApiError, api, type Page } from '@/lib/api';
import { P, useCan } from '@/lib/auth';
import { num } from '@/lib/format';
import { cn, errorMessage } from '@/lib/utils';
import {
  Banner,
  Button,
  Card,
  CardBody,
  CardHeader,
  Checkbox,
  Chip,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  Input,
  PageHeader,
  RadioCard,
  Select,
  Skeleton,
  StatusBadge,
  Stepper,
  Textarea,
  toast,
} from '@/components/ui';
import {
  CheckList,
  CustomerPicker,
  PhonePreview,
  ProviderBanner,
  SOURCE_LABELS,
  SummaryRow,
  VARIABLE_SOURCES,
  audienceIsEmpty,
  fromIstParts,
  isCustomerSource,
  istDateTime,
  placeholderContext,
  toIstParts,
  todayIst,
  useAuthedMedia,
  useWaStatus,
  type Audience,
  type AudienceRules,
  type CampaignDetail,
  type Check,
  type CustomerHit,
  type Estimate,
  type Preview,
  type VariableSource,
  type VariableSpec,
  type WaTemplate,
} from './shared';

const STEPS = ['Audience', 'Message', 'Preview and test', 'Schedule and submit'];
type Mode = 'lists' | 'segments' | 'manual';

interface ListRow {
  id: string;
  name: string;
  type: 'STATIC' | 'DYNAMIC';
  memberCount: number;
}
interface SegmentRow {
  id: string;
  name: string;
  customers: number | null;
  summary: string;
}
interface TemplatesResponse {
  items: WaTemplate[];
  lastSync: { at?: string; ok?: boolean; error?: string } | null;
}

function useDebounced<T>(value: T, ms = 400) {
  const [v, setV] = useState(value);
  const key = JSON.stringify(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ms]);
  return v;
}

function parseMobiles(text: string) {
  return text
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Same rules as backend campaigns/variables.ts mappingProblems. */
function mappingProblems(specs: VariableSpec[], t: WaTemplate | null): string[] {
  if (!t) return ['Choose an approved template.'];
  const problems: string[] = [];
  for (let i = 1; i <= t.variableCount; i++) {
    const s = specs.find((x) => x.target === 'body' && x.index === i);
    if (!s) problems.push(`Variable {{${i}}} is not mapped.`);
    else if (!isCustomerSource(s.source) && !s.value?.trim()) problems.push(`Variable {{${i}}} needs a value.`);
  }
  (t.buttons ?? []).forEach((b, i) => {
    if (!b.dynamicUrl) return;
    const s = specs.find((x) => x.target === 'button' && (x.buttonIndex ?? 0) === i);
    if (!s || (!isCustomerSource(s.source) && !s.value?.trim())) problems.push(`The link in button ${i + 1} needs a value.`);
  });
  return problems;
}

function defaultVariables(t: WaTemplate): VariableSpec[] {
  const out: VariableSpec[] = [];
  for (let i = 1; i <= t.variableCount; i++) out.push({ index: i, target: 'body', source: i === 1 ? 'customer.first_name' : 'static', value: '', fallback: '' });
  (t.buttons ?? []).forEach((b, i) => {
    if (b.dynamicUrl) out.push({ index: 1, target: 'button', buttonIndex: i, source: 'product_link', value: '' });
  });
  return out;
}

const MEDIA_ACCEPT: Record<string, string> = { IMAGE: 'image/jpeg,image/png', VIDEO: 'video/mp4,video/3gpp', DOCUMENT: 'application/pdf' };
const MEDIA_HELP: Record<string, string> = { IMAGE: 'JPG or PNG, up to 5 MB.', VIDEO: 'MP4 or 3GP, up to 16 MB.', DOCUMENT: 'PDF.' };
const cap = (s: string) => s.toLowerCase().replace(/^\w/, (x) => x.toUpperCase());

export function CampaignWizardPage() {
  const params = useParams({ strict: false }) as { campaignId?: string };
  const id = params.campaignId;
  const existing = useQuery({ queryKey: ['campaign', id], queryFn: () => api<CampaignDetail>(`/campaigns/${id}`), enabled: !!id });

  if (id && existing.isLoading) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-80 w-full" />
      </div>
    );
  }
  if (id && existing.isError) {
    return (
      <Card>
        <ErrorState error={existing.error} onRetry={() => existing.refetch()} />
      </Card>
    );
  }
  const c = existing.data ?? null;
  if (c && c.status !== 'DRAFT' && c.status !== 'REJECTED') {
    return (
      <div>
        <PageHeader crumbs={[{ label: 'WhatsApp campaigns', to: '/campaigns' }, { label: c.name }]} title={c.name} badges={<StatusBadge status={c.status} />} />
        <Card>
          <EmptyState
            title="This campaign can no longer be edited"
            action={
              <Button asChild>
                <Link to="/campaigns/$campaignId" params={{ campaignId: c.id }}>
                  View campaign
                </Link>
              </Button>
            }
          >
            Only drafts and rejected campaigns can be changed. Duplicate it to send a new version.
          </EmptyState>
        </Card>
      </div>
    );
  }
  return <Wizard key={c?.id ?? 'new'} initial={c} />;
}

function Wizard({ initial }: { initial: CampaignDetail | null }) {
  // The router parses numeric-looking search values as numbers: coerce.
  const raw = useSearch({ strict: false }) as Record<string, unknown>;
  const presetSegment = raw.segmentId != null && raw.segmentId !== '' ? String(raw.segmentId) : undefined;
  const presetList = raw.listId != null && raw.listId !== '' ? String(raw.listId) : undefined;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const can = useCan();
  const wa = useWaStatus();

  // ── state (initialised from the saved draft, or from ?segmentId / ?listId)
  const a0 = initial?.audience ?? {};
  const [campaignId, setCampaignId] = useState<string | null>(initial?.id ?? null);
  const [step, setStep] = useState(() => Math.min(3, Math.max(0, Number(raw.step ?? 0) || 0)));
  const [name, setName] = useState(initial?.name ?? '');
  const [mode, setMode] = useState<Mode>(() => {
    if (initial) {
      if (a0.listIds?.length) return 'lists';
      if (a0.segmentIds?.length || a0.rules?.groups?.length) return 'segments';
      if (a0.customerIds?.length || a0.mobiles?.length) return 'manual';
      return 'lists';
    }
    return presetSegment ? 'segments' : 'lists';
  });
  const [listIds, setListIds] = useState<string[]>(initial ? (a0.listIds ?? []) : presetList ? [presetList] : []);
  const [segmentIds, setSegmentIds] = useState<string[]>(initial ? (a0.segmentIds ?? []) : presetSegment ? [presetSegment] : []);
  const [rules, setRules] = useState<AudienceRules | null>((a0.rules as AudienceRules | null | undefined) ?? null);
  const [customerIds, setCustomerIds] = useState<string[]>(a0.customerIds ?? []);
  const [pickedCustomers, setPickedCustomers] = useState<CustomerHit[]>([]);
  const [mobilesText, setMobilesText] = useState((a0.mobiles ?? []).join('\n'));
  const [templateId, setTemplateId] = useState<string | null>(initial?.templateId ?? null);
  const [media, setMedia] = useState<{ key: string | null; name: string | null; size?: number; localUrl?: string; changed: boolean }>({ key: initial?.headerMediaUrl ?? null, name: initial?.headerMediaName ?? null, changed: false });
  const [variables, setVariables] = useState<VariableSpec[]>(initial?.variableMapping ?? []);
  const [sendMode, setSendMode] = useState<'NOW' | 'SCHEDULED'>(initial?.sendMode ?? 'NOW');
  const sched0 = toIstParts(initial?.scheduledAt);
  const [schedDate, setSchedDate] = useState(sched0.date);
  const [schedTime, setSchedTime] = useState(sched0.time || '09:00');
  const [contentReviewed, setContentReviewed] = useState(Boolean(initial?.checklist?.contentReviewed));
  const [audienceOk, setAudienceOk] = useState(Boolean(initial?.checklist?.contentReviewed));
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problems, setProblems] = useState<string[]>([]);
  const [previewCustomer, setPreviewCustomer] = useState<CustomerHit | null>(null);
  const [showPreviewPicker, setShowPreviewPicker] = useState(false);
  const [testCustomer, setTestCustomer] = useState<CustomerHit | null>(null);
  const [testResult, setTestResult] = useState<{ tone: 'success' | 'warning' | 'danger'; text: string } | null>(null);
  const [approveOpen, setApproveOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const mobiles = useMemo(() => parseMobiles(mobilesText), [mobilesText]);
  const audience: Audience = {
    listIds: mode === 'lists' ? listIds : [],
    segmentIds: mode === 'segments' ? segmentIds : [],
    rules: mode === 'segments' ? rules : null,
    customerIds: mode === 'manual' ? customerIds : [],
    mobiles: mode === 'manual' ? mobiles : [],
  };
  const emptyAudience = audienceIsEmpty(audience);

  // ── reference data
  const lists = useQuery({ queryKey: ['lists', 'picker'], queryFn: () => api<Page<ListRow>>('/lists', { query: { pageSize: 200 } }) });
  const segments = useQuery({ queryKey: ['segments', 'picker'], queryFn: () => api<SegmentRow[]>('/segments') });
  const templates = useQuery({ queryKey: ['wa-templates'], queryFn: () => api<TemplatesResponse>('/whatsapp/templates') });
  const savedIds = initial?.audience?.customerIds ?? [];
  const savedCustomers = useQuery({
    queryKey: ['customers', 'ids', savedIds],
    queryFn: () => api<Page<CustomerHit>>('/customers', { query: { ids: savedIds.join(','), pageSize: 200 } }),
    enabled: savedIds.length > 0,
  });
  const customerLabel = (cid: string) => pickedCustomers.find((c) => c.id === cid) ?? savedCustomers.data?.items.find((c) => c.id === cid);

  const template = templates.data?.items.find((t) => t.id === templateId) ?? (initial?.template?.id === templateId ? initial?.template : null) ?? null;
  const headerType = template?.headerType && template.headerType !== 'TEXT' ? template.headerType : null;
  const savedMediaUrl = useAuthedMedia(!media.changed && campaignId && media.key ? `/campaigns/${campaignId}/media` : null);
  const mediaSrc = media.localUrl ?? savedMediaUrl;

  // ── live audience estimate
  const estimateBody = useDebounced({ audience, templateId, variables });
  const estimate = useQuery({
    queryKey: ['campaign-estimate', estimateBody],
    queryFn: () => api<Estimate>('/campaigns/estimate', { body: estimateBody }),
    enabled: !audienceIsEmpty(estimateBody.audience),
    placeholderData: (prev) => prev,
  });
  const est = emptyAudience ? null : estimate.data;

  // ── live message preview
  const previewBody = useDebounced({ templateId, variables, customerId: previewCustomer?.id ?? null, audience });
  const preview = useQuery({
    queryKey: ['campaign-preview', previewBody],
    queryFn: () => api<Preview>('/campaigns/preview', { body: { ...previewBody, audience: audienceIsEmpty(previewBody.audience) ? undefined : previewBody.audience } }),
    enabled: !!previewBody.templateId && step >= 1,
    placeholderData: (prev) => prev,
  });

  const checks = useQuery({
    queryKey: ['campaign-checks', campaignId],
    queryFn: () => api<{ checks: Check[]; ready: boolean }>(`/campaigns/${campaignId}/checks`),
    enabled: !!campaignId && step === 3,
  });

  // ── save (create or update the draft)
  const scheduledAt = sendMode === 'SCHEDULED' ? fromIstParts(schedDate, schedTime) : null;
  const payload = () => ({
    name: name.trim(),
    templateId: templateId ?? null,
    variables,
    audience,
    sendMode,
    scheduledAt,
    checklist: { contentReviewed },
    ...(media.changed ? { headerMediaKey: media.key, headerMediaName: media.name } : {}),
  });

  const save = useMutation({
    mutationFn: async (opts: { nextStep?: number; quiet?: boolean } = {}) => {
      const body = payload();
      const saved = campaignId ? await api<CampaignDetail>(`/campaigns/${campaignId}`, { method: 'PUT', body }) : await api<CampaignDetail>('/campaigns', { body });
      return { saved, opts };
    },
    onMutate: () => setErrors({}),
    onSuccess: ({ saved, opts }) => {
      qc.setQueryData(['campaign', saved.id], saved);
      qc.invalidateQueries({ queryKey: ['campaigns'] });
      qc.invalidateQueries({ queryKey: ['campaign-checks', saved.id] });
      setMedia((m) => ({ ...m, changed: false }));
      if (!opts.quiet) toast.success('Draft saved');
      const next = opts.nextStep ?? step;
      if (!campaignId) {
        setCampaignId(saved.id);
        // Keep the URL addressable: the saved draft now has an id.
        navigate({ to: '/campaigns/$campaignId/edit', params: { campaignId: saved.id }, search: { step: next } as never, replace: true });
        return;
      }
      setStep(next);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.errors?.length) setErrors(Object.fromEntries(e.errors.map((x) => [x.path, x.message])));
      toast.error(errorMessage(e));
    },
  });

  const requireName = () => {
    if (!name.trim()) {
      setErrors({ name: 'Enter a campaign name' });
      setStep(0);
      return false;
    }
    return true;
  };

  // Problems that block leaving the Message step; re-evaluated live once shown so the banner never goes stale.
  const messageProblems = () => {
    const p = template ? mappingProblems(variables, template) : [];
    if (!template || template.status !== 'APPROVED') p.unshift('Choose an approved template.');
    if (headerType && !media.key) p.push(`This template needs a header ${headerType.toLowerCase()}. Upload one.`);
    return p;
  };
  const goNext = () => {
    if (step === 0) {
      const errs: Record<string, string> = {};
      if (!name.trim()) errs.name = 'Enter a campaign name';
      if (emptyAudience) errs.audience = 'Choose at least one audience before continuing.';
      setErrors(errs);
      if (Object.keys(errs).length) return;
    }
    if (step === 1) {
      const p = messageProblems();
      setErrors(p.length ? { message: p.join(' ') } : {});
      if (p.length) return;
    }
    if (step === 2 && (!contentReviewed || !audienceOk)) {
      setErrors({ review: 'Tick both confirmations before you continue.' });
      return;
    }
    save.mutate({ nextStep: step + 1, quiet: true });
  };

  // ── template choice
  const byName = useMemo(() => {
    const m = new Map<string, WaTemplate[]>();
    for (const t of templates.data?.items ?? []) {
      if (t.status === 'DELETED') continue;
      m.set(t.name, [...(m.get(t.name) ?? []), t]);
    }
    return m;
  }, [templates.data]);
  const chooseTemplate = (t: WaTemplate | undefined) => {
    setTemplateId(t?.id ?? null);
    setVariables(t ? defaultVariables(t) : []);
    if (!t?.headerType || t.headerType === 'TEXT') setMedia((m) => (m.key ? { key: null, name: null, changed: true } : m));
  };

  const upload = async (file: File) => {
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const r = await api<{ key: string; name: string; size: number; headerType: string }>('/campaigns/media', { body: fd });
      if (headerType && r.headerType !== headerType) toast.error(`This template expects a header ${headerType.toLowerCase()}, but the file is a ${r.headerType.toLowerCase()}.`);
      if (media.localUrl) URL.revokeObjectURL(media.localUrl);
      setMedia({ key: r.key, name: r.name, size: r.size, localUrl: URL.createObjectURL(file), changed: true });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const updateVar = (target: 'body' | 'button', key: number, patch: Partial<VariableSpec>) =>
    setVariables((vs) => vs.map((v) => (v.target === target && (target === 'body' ? v.index === key : (v.buttonIndex ?? 0) === key) ? { ...v, ...patch } : v)));

  // ── test message
  const sendTest = useMutation({
    mutationFn: async () => {
      const { saved } = await save.mutateAsync({ quiet: true });
      return api<{ ok: boolean; status: string; to: string }>(`/campaigns/${saved.id}/test`, { body: { customerId: testCustomer!.id } });
    },
    onMutate: () => setTestResult(null),
    onSuccess: (r) => {
      setTestResult({ tone: 'success', text: `Test submitted to ${r.to} at ${new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}. Delivery is confirmed when WhatsApp reports it.` });
      qc.invalidateQueries({ queryKey: ['campaign-checks'] });
    },
    onError: (e) => {
      const notConnected = e instanceof ApiError && e.code === 'PROVIDER_NOT_CONNECTED';
      setTestResult({ tone: notConnected ? 'warning' : 'danger', text: notConnected ? `Not sent: ${errorMessage(e)}` : errorMessage(e) });
    },
  });

  // ── submit / approve
  const submit = useMutation({
    mutationFn: async (andApprove: boolean) => {
      if (!consentConfirmed) throw new Error('Confirm that everyone in the audience has agreed to receive WhatsApp messages.');
      const { saved } = await save.mutateAsync({ quiet: true });
      const submitted = await api<CampaignDetail>(`/campaigns/${saved.id}/submit`, { body: { consentConfirmed: true, contentReviewed: true } });
      if (!andApprove) return { c: submitted, approved: false };
      try {
        const approved = await api<CampaignDetail>(`/campaigns/${saved.id}/approve`, { body: {} });
        return { c: approved, approved: true };
      } catch (e) {
        // Submitted but not approved: it is no longer editable here, so hand over to the approval queue.
        toast.error(`Sent for approval, but approving failed: ${errorMessage(e)}`);
        return { c: submitted, approved: false, approveFailed: true };
      }
    },
    onMutate: () => setProblems([]),
    onSuccess: ({ c, approved, ...rest }) => {
      qc.invalidateQueries({ queryKey: ['campaigns'] });
      qc.invalidateQueries({ queryKey: ['approvals-count'] });
      qc.setQueryData(['campaign', c.id], c);
      if ('approveFailed' in rest) {
        navigate({ to: '/campaigns/approvals', search: { id: c.id } as never });
        return;
      }
      toast.success(approved ? (c.status === 'SCHEDULED' ? `Approved. Scheduled for ${istDateTime(c.scheduledAt)}.` : 'Approved. Dispatch is queued; follow progress on the results page.') : 'Sent for approval. It now waits in the approval queue.');
      navigate({ to: '/campaigns/$campaignId', params: { campaignId: c.id } });
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'NOT_READY') {
        const ps = ((e.data.problems as Check[] | undefined) ?? []).map((p) => `${p.label}: ${p.detail}`);
        setProblems(ps.length ? ps : [e.message]);
      } else if (e instanceof ApiError && e.errors?.length) {
        setProblems(e.errors.map((x) => x.message));
      } else {
        setProblems([errorMessage(e)]);
      }
      qc.invalidateQueries({ queryKey: ['campaign-checks'] });
      qc.invalidateQueries({ queryKey: ['campaigns'] });
    },
  });

  const canApprove = can(P.CAMPAIGNS_APPROVE);
  const busy = save.isPending || submit.isPending;
  const eligible = est?.eligible ?? 0;
  const mapProblems = template ? mappingProblems(variables, template) : [];
  const emptyVarWarnings = (est?.emptyVariables.byVariable ?? []).filter((v) => v.customers > 0);

  return (
    <div>
      <PageHeader
        crumbs={[{ label: 'WhatsApp campaigns', to: '/campaigns' }, { label: initial ? initial.name : 'New campaign' }]}
        title={initial ? 'Edit campaign' : 'New campaign'}
        badges={initial ? <StatusBadge status={initial.status} /> : undefined}
        subtitle="Build the audience, choose an approved template, test, then submit for approval."
        actions={
          <Button onClick={() => requireName() && save.mutate({})} loading={save.isPending && !submit.isPending && !sendTest.isPending} loadingText="Saving…">
            Save draft
          </Button>
        }
      />
      <ProviderBanner className="mb-4" />
      {initial?.status === 'REJECTED' && (
        <Banner tone="danger" title="Campaign rejected" className="mb-4">
          Rejected by {initial.rejectedByName ?? 'an approver'}: “{initial.rejectionReason}”. Edit and resubmit.
        </Banner>
      )}

      <Card className="mb-4 px-4 py-3">
        <Stepper steps={STEPS} current={step} onStep={(i) => i < step && setStep(i)} />
      </Card>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Card>
          <CardHeader
            title={
              <span className="flex items-center gap-2">
                <span className="flex size-6 items-center justify-center rounded-full bg-brand text-[12px] font-bold">{step + 1}</span>
                {STEPS[step]}
              </span>
            }
            action={<span className="text-[12.5px] text-muted">Step {step + 1} of 4</span>}
          />
          <CardBody className="flex flex-col gap-5">
            {/* ───────────── step 1: audience */}
            {step === 0 && (
              <>
                <Field label="Campaign name" required error={errors.name}>
                  {(fid) => <Input id={fid} value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder="e.g. Rabi wheat seed offer – Punjab & Haryana" aria-invalid={!!errors.name} />}
                </Field>
                <fieldset className="flex flex-col gap-2.5">
                  <legend className="mb-1.5 text-label font-semibold">Send to</legend>
                  {errors.audience && emptyAudience && <Banner tone="danger">{errors.audience}</Banner>}
                  <RadioCard name="mode" value="lists" checked={mode === 'lists'} onChange={() => setMode('lists')} label="Saved lists" description="One or more lists; recipients are de-duplicated" />
                  {mode === 'lists' && (
                    <PickerChips
                      label="Add list"
                      loading={lists.isLoading}
                      options={(lists.data?.items ?? []).map((l) => ({ id: l.id, label: `${l.name} · ${num(l.memberCount)}` }))}
                      value={listIds}
                      onChange={setListIds}
                      empty={
                        <>
                          No saved lists yet.{' '}
                          <Link to="/lists" className="link">
                            Create a list
                          </Link>
                        </>
                      }
                    />
                  )}
                  <RadioCard name="mode" value="segments" checked={mode === 'segments'} onChange={() => setMode('segments')} label="Filtered customers" description="Use a saved segment, or build filters in the segment builder" />
                  {mode === 'segments' && (
                    <div className="flex flex-col gap-2 pl-7">
                      <PickerChips
                        nested
                        label="Add segment"
                        loading={segments.isLoading}
                        options={(segments.data ?? []).map((s) => ({ id: s.id, label: `${s.name}${s.customers != null ? ` · ${num(s.customers)}` : ''}` }))}
                        value={segmentIds}
                        onChange={setSegmentIds}
                        empty={
                          <>
                            No saved segments yet.{' '}
                            <Link to="/segments" className="link">
                              Build a segment
                            </Link>
                          </>
                        }
                      />
                      {rules?.groups?.length ? (
                        <div>
                          <Chip onRemove={() => setRules(null)}>Custom filters · {rules.groups.reduce((n, g) => n + g.conditions.length, 0)} conditions</Chip>
                        </div>
                      ) : null}
                      <Link to="/segments" className="link text-[13px]">
                        Build new filters in the segment builder
                      </Link>
                    </div>
                  )}
                  <RadioCard name="mode" value="manual" checked={mode === 'manual'} onChange={() => setMode('manual')} label="Manual recipients" description="Search customers or paste mobile numbers of existing customers" />
                  {mode === 'manual' && (
                    <div className="flex flex-col gap-3 pl-7">
                      <CustomerPicker
                        label="Add customer"
                        excludeIds={customerIds}
                        onPick={(c) => {
                          setPickedCustomers((p) => [...p, c]);
                          setCustomerIds((ids) => [...ids, c.id]);
                        }}
                      />
                      {customerIds.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {customerIds.map((cid) => {
                            const c = customerLabel(cid);
                            return (
                              <Chip key={cid} onRemove={() => setCustomerIds((ids) => ids.filter((x) => x !== cid))}>
                                {c ? `${c.fullName}${c.mobileDisplay ? ` · ${c.mobileDisplay}` : ''}` : 'Customer'}
                              </Chip>
                            );
                          })}
                        </div>
                      )}
                      <Field label="Or paste mobile numbers" helper="One per line or comma-separated. Only numbers that belong to existing customers are used.">
                        {(fid) => <Textarea id={fid} rows={3} value={mobilesText} onChange={(e) => setMobilesText(e.target.value)} placeholder={'98140 22111\n94160 55432'} />}
                      </Field>
                      {est && est.unknownMobiles.length > 0 && (
                        <Banner tone="warning">
                          {num(est.unknownMobiles.length)} number{est.unknownMobiles.length === 1 ? ' is' : 's are'} not an existing customer and will not receive the campaign: {est.unknownMobiles.slice(0, 5).join(', ')}
                          {est.unknownMobiles.length > 5 ? '…' : ''}
                        </Banner>
                      )}
                    </div>
                  )}
                </fieldset>
              </>
            )}

            {/* ───────────── step 2: message */}
            {step === 1 && (
              <>
                {errors.message && messageProblems().length > 0 && <Banner tone="danger">{messageProblems().join(' ')}</Banner>}
                {templates.isError ? (
                  <ErrorState error={templates.error} onRetry={() => templates.refetch()} />
                ) : !templates.isLoading && byName.size === 0 ? (
                  <EmptyState
                    title="No message templates yet"
                    action={
                      <Link to="/campaigns/templates" className="link text-[13.5px]">
                        Open templates and compliance
                      </Link>
                    }
                  >
                    Templates are created and approved in Meta Business Manager, then synced into the CRM. Connect WhatsApp in Settings and sync templates first.
                  </EmptyState>
                ) : (
                  <>
                    <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_200px]">
                      <Field label="Approved template" required helper="Only templates approved by Meta appear. Pending and rejected ones are disabled.">
                        {(fid) => (
                          <Select
                            id={fid}
                            value={template?.name ?? ''}
                            onChange={(e) => {
                              const options = byName.get(e.target.value) ?? [];
                              chooseTemplate(options.find((t) => t.usable));
                            }}
                          >
                            <option value="">Choose a template</option>
                            {[...byName.entries()].map(([n, ts]) => {
                              const usable = ts.some((t) => t.usable);
                              return (
                                <option key={n} value={n} disabled={!usable}>
                                  {n} · {cap(ts[0]!.category)} · {ts.map((t) => t.language).join(' + ')}
                                  {usable ? '' : ` (${ts[0]!.status.toLowerCase()})`}
                                </option>
                              );
                            })}
                          </Select>
                        )}
                      </Field>
                      <Field label="Language">
                        {(fid) => (
                          <Select id={fid} value={templateId ?? ''} disabled={!template} onChange={(e) => chooseTemplate(templates.data?.items.find((t) => t.id === e.target.value))}>
                            {(template ? (byName.get(template.name) ?? [template]) : []).map((t) => (
                              <option key={t.id} value={t.id} disabled={!t.usable && t.id !== templateId}>
                                {t.language}
                                {t.usable ? '' : ` (${t.status.toLowerCase()})`}
                              </option>
                            ))}
                          </Select>
                        )}
                      </Field>
                    </div>
                    {template && template.status !== 'APPROVED' && (
                      <Banner tone="danger" title={`Template ${template.status.toLowerCase()} by provider`}>
                        {template.name} is {template.status.toLowerCase()} at Meta. Pick another template.
                      </Banner>
                    )}

                    {headerType && (
                      <Field label="Header media" required helper={`${headerType === 'IMAGE' ? 'Image' : headerType === 'VIDEO' ? 'Video' : 'Document'}, as the template allows. ${MEDIA_HELP[headerType] ?? ''}`}>
                        <div className="flex flex-wrap items-center gap-3 rounded-[10px] border border-line bg-canvas px-3 py-2.5">
                          <ImageIcon className="size-4 text-muted" aria-hidden />
                          <span className="text-[13.5px]">{media.key ? `${media.name ?? 'Uploaded file'}${media.size ? ` · ${Math.round(media.size / 1024)} KB` : ''}` : 'No file uploaded'}</span>
                          <input ref={fileRef} type="file" className="sr-only" accept={MEDIA_ACCEPT[headerType]} onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} aria-label="Header media file" />
                          <Button size="sm" loading={uploading} loadingText="Uploading…" onClick={() => fileRef.current?.click()}>
                            <Upload />
                            {media.key ? 'Replace' : 'Upload'}
                          </Button>
                        </div>
                      </Field>
                    )}

                    {template && variables.length > 0 && (
                      <div>
                        <p className="mb-2 text-label font-semibold">Personalisation</p>
                        <div className="overflow-x-auto rounded-[10px] border border-line">
                          <table className="w-full min-w-[640px] text-[13.5px]">
                            <thead className="bg-[#fafaf8]">
                              <tr className="border-b border-line">
                                <th className="th h-9 px-3 text-left">Variable</th>
                                <th className="th px-3 text-left">Used in template as</th>
                                <th className="th px-3 text-left">Fill with</th>
                              </tr>
                            </thead>
                            <tbody>
                              {variables.map((v) => {
                                const key = v.target === 'body' ? v.index : (v.buttonIndex ?? 0);
                                const btn = v.target === 'button' ? template.buttons[v.buttonIndex ?? 0] : null;
                                const label = v.target === 'body' ? `Variable ${v.index}` : `Button ${(v.buttonIndex ?? 0) + 1} link`;
                                const sources: readonly VariableSource[] = v.target === 'button' ? ['product_link', 'static'] : VARIABLE_SOURCES;
                                return (
                                  <tr key={`${v.target}-${key}`} className="border-b border-line align-top last:border-0">
                                    <td className="px-3 py-2.5 font-medium">{label}</td>
                                    <td className="max-w-64 px-3 py-2.5 text-muted">{v.target === 'body' ? (placeholderContext(template.bodyText, v.index) ?? `{{${v.index}}}`) : `“${btn?.text ?? ''}” · ${btn?.url ?? ''}`}</td>
                                    <td className="px-3 py-2.5">
                                      <div className="flex flex-col gap-1.5">
                                        <Select aria-label={`${label} source`} value={v.source} onChange={(e) => updateVar(v.target, key, { source: e.target.value as VariableSource })} className="w-56">
                                          {sources.map((s) => (
                                            <option key={s} value={s}>
                                              {SOURCE_LABELS[s]}
                                            </option>
                                          ))}
                                        </Select>
                                        {isCustomerSource(v.source) ? (
                                          <Input aria-label={`${label} fallback`} placeholder="Fallback when empty, e.g. Kisan" value={v.fallback ?? ''} maxLength={200} onChange={(e) => updateVar(v.target, key, { fallback: e.target.value })} className="w-56" />
                                        ) : (
                                          <Input
                                            aria-label={`${label} value`}
                                            placeholder={v.source === 'product_link' ? (v.target === 'button' ? 'Link path, e.g. hd-3086' : 'https://…') : 'Text to insert'}
                                            value={v.value ?? ''}
                                            maxLength={1000}
                                            onChange={(e) => updateVar(v.target, key, { value: e.target.value })}
                                            className="w-56"
                                          />
                                        )}
                                      </div>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                        {mapProblems.length > 0 && <p className="mt-2 text-helper text-danger">{mapProblems.join(' ')}</p>}
                        {emptyVarWarnings.map((w) => (
                          <Banner key={w.placeholder} tone="warning" className="mt-2">
                            {w.placeholder} ({w.source}) is empty for {num(w.customers)} recipient{w.customers === 1 ? '' : 's'}. Add a fallback so they still get a complete message.
                          </Banner>
                        ))}
                      </div>
                    )}
                    {template && template.buttons.length > 0 && (
                      <p className="text-helper text-muted">
                        Buttons come from the approved template: {template.buttons.map((b) => `“${b.text}” (${b.type === 'URL' ? 'link' : b.type === 'QUICK_REPLY' ? 'quick reply' : b.type.toLowerCase().replace(/_/g, ' ')})`).join(' and ')}. A “Stop promotions” reply records an opt-out.
                      </p>
                    )}
                  </>
                )}
              </>
            )}

            {/* ───────────── step 3: preview and test */}
            {step === 2 && (
              <div className="grid gap-6 md:grid-cols-[290px_minmax(0,1fr)]">
                <PhonePreview
                  body={preview.data?.body ?? null}
                  buttons={preview.data?.buttons ?? template?.buttons ?? []}
                  headerType={headerType}
                  mediaSrc={headerType === 'IMAGE' || headerType === 'VIDEO' ? mediaSrc : null}
                  mediaName={media.name}
                  footer={preview.data?.footer}
                  loading={preview.isLoading}
                />
                <div className="flex flex-col gap-4">
                  {preview.isError ? (
                    <Banner tone="danger">{errorMessage(preview.error)}</Banner>
                  ) : (
                    <p className="text-[13.5px]">
                      {preview.data?.customer ? (
                        <>
                          Preview shows the message for <span className="font-semibold">{preview.data.customer.name}</span>.{' '}
                        </>
                      ) : (
                        'Preview uses fallbacks: no eligible recipient found. '
                      )}
                      <button type="button" className="link font-semibold" onClick={() => setShowPreviewPicker((v) => !v)}>
                        Preview another recipient
                      </button>
                    </p>
                  )}
                  {showPreviewPicker && (
                    <CustomerPicker
                      label="Preview for customer"
                      onPick={(c) => {
                        setPreviewCustomer(c);
                        setShowPreviewPicker(false);
                      }}
                    />
                  )}
                  {(preview.data?.emptyVariables.length ?? 0) > 0 && <Banner tone="warning">Empty for this recipient: {preview.data!.emptyVariables.join(', ')}. Add a fallback in the Message step.</Banner>}

                  <div className="flex flex-col gap-2">
                    <p className="text-label font-semibold">Send a test to</p>
                    {testCustomer ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <Chip onRemove={() => setTestCustomer(null)}>
                          {testCustomer.fullName} · {testCustomer.mobileDisplay ?? 'no mobile'}
                        </Chip>
                        {testCustomer.consentStatus && testCustomer.consentStatus !== 'OPTED_IN' && <span className="text-helper text-danger">Not opted in: tests go only to opted-in customers.</span>}
                      </div>
                    ) : (
                      <CustomerPicker label="Test recipient" placeholder="Search an opted-in customer (e.g. a staff number)" onPick={setTestCustomer} />
                    )}
                    <p className="text-helper text-muted">Test numbers must be opted in. Tests are not charged to the campaign total.</p>
                    <div>
                      <Button onClick={() => sendTest.mutate()} loading={sendTest.isPending} loadingText="Sending…" disabledReason={!testCustomer ? 'Choose a test recipient first' : !template ? 'Choose a template first' : undefined}>
                        <Send />
                        Send test message
                      </Button>
                    </div>
                    {testResult && <Banner tone={testResult.tone}>{testResult.text}</Banner>}
                    {!testResult && initial?.lastTestStatus && (
                      <p className="text-helper text-muted">
                        Last test: {initial.lastTestStatus.toLowerCase()} · {istDateTime(initial.lastTestAt)}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-col gap-2 border-t border-line pt-4">
                    <p className="text-label font-semibold">Before you continue</p>
                    <Checkbox checked={contentReviewed} onCheckedChange={setContentReviewed} label="Content and offer reviewed" />
                    <Checkbox checked={audienceOk} onCheckedChange={setAudienceOk} label={`Audience count looks right (${num(eligible)})`} />
                    {errors.review && (!contentReviewed || !audienceOk) && <p className="text-helper text-danger">{errors.review}</p>}
                  </div>
                </div>
              </div>
            )}

            {/* ───────────── step 4: schedule and submit */}
            {step === 3 && (
              <>
                <fieldset className="flex flex-col gap-2.5">
                  <legend className="mb-1.5 text-label font-semibold">When</legend>
                  <RadioCard name="when" value="NOW" checked={sendMode === 'NOW'} onChange={() => setSendMode('NOW')} label="Send as soon as approved" />
                  <RadioCard name="when" value="SCHEDULED" checked={sendMode === 'SCHEDULED'} onChange={() => { setSendMode('SCHEDULED'); if (!schedDate) setSchedDate(toIstParts(new Date(Date.now() + 86400000).toISOString()).date); }} label="Schedule" />
                  {sendMode === 'SCHEDULED' && (
                    <div className="flex flex-wrap gap-3 pl-7">
                      <Field label="Date" required error={errors.scheduledAt ?? (!schedDate ? 'Choose a date' : undefined)}>
                        {(fid) => <Input id={fid} type="date" min={todayIst()} value={schedDate} onChange={(e) => setSchedDate(e.target.value)} className="w-44" />}
                      </Field>
                      <Field label="Time (IST)">{(fid) => <Input id={fid} type="time" value={schedTime} onChange={(e) => setSchedTime(e.target.value)} className="w-32" />}</Field>
                    </div>
                  )}
                </fieldset>
                <div className="rounded-[10px] border border-line px-4">
                  <SummaryRow label="Messages to send" value={est ? num(est.eligible) : '–'} />
                  <SummaryRow label="Template category" value={template ? cap(template.category) : '–'} />
                  <SummaryRow label="Dispatch" value={<span className="font-normal">Queued · within provider rate limits</span>} />
                  <SummaryRow label="Send time" value={<span className="font-normal">{sendMode === 'SCHEDULED' ? istDateTime(scheduledAt) : 'As soon as approved'}</span>} />
                </div>
                <p className="text-helper text-muted">Marketing messages are charged per delivered message by Meta / the provider. Charges are outside this CRM.</p>
                <div>
                  <p className="mb-2 text-label font-semibold">Pre-send checks</p>
                  {checks.isLoading || save.isPending ? (
                    <Skeleton className="h-24 w-full" />
                  ) : checks.isError ? (
                    <Banner tone="danger">{errorMessage(checks.error)}</Banner>
                  ) : (
                    <CheckList checks={checks.data?.checks.filter((c) => c.key !== 'consent') ?? []} />
                  )}
                  <p className="mt-2 text-helper text-muted">Checks reflect the last saved draft and run again at approval and at send time.</p>
                </div>
                <Checkbox
                  checked={consentConfirmed}
                  onCheckedChange={setConsentConfirmed}
                  label="Everyone in this audience has agreed to receive WhatsApp marketing messages"
                  description="Opted-out, suppressed and unverified contacts are excluded automatically; this confirms the consent behind the rest."
                />
                {problems.length > 0 && (
                  <Banner tone="danger" title="Not ready to submit">
                    <ul className="list-disc pl-4">
                      {problems.map((p) => (
                        <li key={p}>{p}</li>
                      ))}
                    </ul>
                  </Banner>
                )}
              </>
            )}

            {/* ───────────── footer */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
              <div>
                {step > 0 && (
                  <Button onClick={() => setStep(step - 1)} disabled={busy}>
                    <ArrowLeft />
                    Back
                  </Button>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {step < 3 ? (
                  <Button variant="primary" onClick={goNext} loading={save.isPending} loadingText="Saving…">
                    Next
                    <ArrowRight />
                  </Button>
                ) : (
                  <>
                    <Button onClick={() => save.mutate({})} disabled={busy}>
                      Save draft
                    </Button>
                    <Button
                      variant={canApprove ? 'secondary' : 'primary'}
                      onClick={() => submit.mutate(false)}
                      loading={submit.isPending && !approveOpen}
                      loadingText="Submitting…"
                      disabledReason={!consentConfirmed ? 'Tick the consent confirmation first' : undefined}
                    >
                      Submit for approval
                    </Button>
                    {canApprove && (
                      <Button
                        variant="primary"
                        onClick={() => setApproveOpen(true)}
                        disabled={busy}
                        disabledReason={!consentConfirmed ? 'Tick the consent confirmation first' : eligible === 0 ? 'Nobody in this audience can receive the message' : undefined}
                      >
                        {sendMode === 'SCHEDULED' ? 'Approve and schedule' : 'Approve and send'}
                      </Button>
                    )}
                  </>
                )}
              </div>
            </div>
          </CardBody>
        </Card>

        {/* ───────────── audience summary */}
        <Card className="lg:sticky lg:top-4">
          <CardHeader title="Audience summary" subtitle="Re-checked at send time" />
          <CardBody>
            {emptyAudience ? (
              <p className="text-[13.5px] text-muted">Choose lists, segments or customers to see who will receive the message.</p>
            ) : estimate.isError ? (
              <Banner tone="danger">{errorMessage(estimate.error)}</Banner>
            ) : !est ? (
              <div className="flex flex-col gap-2">
                {Array.from({ length: 6 }).map((_, i) => (
                  <Skeleton key={i} className="h-5 w-full" />
                ))}
              </div>
            ) : (
              <div className={cn(estimate.isFetching && 'opacity-60')} aria-busy={estimate.isFetching} data-testid="audience-summary">
                <SummaryRow label="Selected recipients" value={num(est.selected)} />
                {est.overlapRemoved > 0 && <SummaryRow label="In more than one source" value={est.overlapRemoved ? `−${num(est.overlapRemoved)}` : '0'} />}
                <SummaryRow label="Duplicate mobiles removed" value={est.duplicateMobiles ? `−${num(est.duplicateMobiles)}` : '0'} />
                <SummaryRow label="Opted out" value={est.optedOut ? `−${num(est.optedOut)}` : '0'} />
                <SummaryRow label="Suppressed" value={est.suppressed ? `−${num(est.suppressed)}` : '0'} />
                <SummaryRow label="Consent unverified (imported)" value={est.unverified ? `−${num(est.unverified)}` : '0'} />
                <SummaryRow label="No consent given" value={est.notGiven ? `−${num(est.notGiven)}` : '0'} />
                <SummaryRow label="Invalid mobile" value={est.invalidMobile ? `−${num(est.invalidMobile)}` : '0'} />
                <SummaryRow label="Eligible recipients" value={num(est.eligible)} tone="green" strong />
                {est.eligible === 0 && (
                  <Banner tone="warning" title="Nothing to send" className="mt-3">
                    No recipients are eligible after exclusions. Check consent for imported contacts.
                  </Banner>
                )}
                {est.sources.length > 0 && (
                  <ul className="mt-3 flex flex-col gap-1 text-[12.5px] text-muted">
                    {est.sources.map((s, i) => (
                      <li key={`${s.kind}-${s.id ?? i}`}>
                        {s.label}: {num(s.count)}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {wa.data && !wa.data.connected && <p className="mt-3 text-helper text-muted">WhatsApp is not connected, so nothing can be sent yet.</p>}
          </CardBody>
        </Card>
      </div>

      <ConfirmDialog
        open={approveOpen}
        onOpenChange={setApproveOpen}
        tone="success"
        title={sendMode === 'SCHEDULED' ? 'Approve and schedule?' : 'Approve and send?'}
        description={`${num(eligible)} marketing message${eligible === 1 ? '' : 's'} will be sent ${sendMode === 'SCHEDULED' ? `on ${istDateTime(scheduledAt)}` : 'as soon as you approve'}. Provider charges apply per delivered message.`}
        confirmLabel="Approve"
        onConfirm={() => submit.mutateAsync(true)}
      >
        <p className="text-[13.5px] text-muted">You can approve your own campaign (Super Administrator); it skips the approval queue and is recorded in the audit log.</p>
        {wa.data && !wa.data.connected && (
          <Banner tone="warning" className="mt-3">
            WhatsApp is not connected. The campaign will be approved, but dispatch will stop with “provider not connected” and nothing will be sent.
          </Banner>
        )}
      </ConfirmDialog>
    </div>
  );
}

/** Chips for the chosen items plus an "Add …" select for the rest. */
function PickerChips({
  label,
  options,
  value,
  onChange,
  loading,
  empty,
  nested,
}: {
  label: string;
  options: { id: string; label: string }[];
  value: string[];
  onChange: (v: string[]) => void;
  loading?: boolean;
  empty: ReactNode;
  nested?: boolean;
}) {
  const remaining = options.filter((o) => !value.includes(o.id));
  return (
    <div className={cn('flex flex-wrap items-center gap-2', !nested && 'pl-7')}>
      {value.map((id) => (
        <Chip key={id} onRemove={() => onChange(value.filter((x) => x !== id))}>
          {options.find((o) => o.id === id)?.label ?? (loading ? 'Loading…' : 'Unavailable')}
        </Chip>
      ))}
      {loading ? (
        <Skeleton className="h-8 w-40" />
      ) : options.length === 0 ? (
        <span className="text-[13px] text-muted">{empty}</span>
      ) : remaining.length > 0 ? (
        <label className="inline-flex items-center gap-1 rounded-[var(--radius-control)] px-1 text-[13px] font-semibold hover:bg-canvas">
          <Plus className="size-4" aria-hidden />
          <select aria-label={label} value="" onChange={(e) => e.target.value && onChange([...value, e.target.value])} className="cursor-pointer appearance-none bg-transparent py-1 pr-1 font-semibold text-text focus:outline-none">
            <option value="">{label}</option>
            {remaining.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}
    </div>
  );
}
