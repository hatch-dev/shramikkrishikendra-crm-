import { useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, RefreshCw } from 'lucide-react';
import { ApiError, api, type Page } from '@/lib/api';
import { P, useCan } from '@/lib/auth';
import { date, num } from '@/lib/format';
import { errorMessage } from '@/lib/utils';
import { Banner, Button, Card, CardBody, CardHeader, DefinitionList, Dialog, EmptyState, ErrorState, Field, Input, LoadingRows, PageHeader, Pagination, SearchInput, Select, SidePanel, StatusBadge, Textarea, toast } from '@/components/ui';
import { PhonePreview, ProviderBanner, istDateTime, type WaTemplate } from './shared';

interface TemplatesResponse {
  items: WaTemplate[];
  lastSync: { at?: string; ok?: boolean; error?: string; by?: string; created?: number; updated?: number } | null;
}
interface SuppressionRow {
  id: string;
  mobile: string;
  mobileDisplay: string;
  customerId: string | null;
  customer: { id: string; code: string; fullName: string } | null;
  reason: string;
  source: 'MANUAL' | 'SYSTEM';
  addedBy: string | null;
  createdAt: string;
}
interface ConsentPending {
  total: number;
  batches: { importId: string | null; batchNo: number | null; fileName: string; importedAt: string | null; unverified: number }[];
}

const cap = (s: string) => s.toLowerCase().replace(/^\w/, (x) => x.toUpperCase());
const EVIDENCE_TYPES = ['Signed paper form', 'Shop counter register', 'Kisan Mela registration sheet', 'Recorded phone call', 'Online form submission', 'WhatsApp opt-in message', 'Other'];

export function TemplatesCompliancePage() {
  const can = useCan();
  const qc = useQueryClient();
  const templates = useQuery({ queryKey: ['wa-templates'], queryFn: () => api<TemplatesResponse>('/whatsapp/templates') });
  const [openTemplate, setOpenTemplate] = useState<WaTemplate | null>(null);
  const sync = useMutation({
    mutationFn: () => api<{ created?: number; updated?: number }>('/whatsapp/templates/sync', { body: {} }),
    onSuccess: (r) => {
      toast.success(`Templates synced${r.created !== undefined ? `: ${num(r.created)} new, ${num(r.updated ?? 0)} updated` : ''}.`);
      qc.invalidateQueries({ queryKey: ['wa-templates'] });
    },
    onError: () => qc.invalidateQueries({ queryKey: ['wa-templates'] }),
  });
  const last = templates.data?.lastSync;
  const syncError = sync.error ? errorMessage(sync.error) : last && last.ok === false ? (last.error ?? 'Template sync failed.') : null;
  const notConnected = sync.error instanceof ApiError && sync.error.code === 'PROVIDER_NOT_CONNECTED';

  return (
    <div>
      <PageHeader
        crumbs={[{ label: 'WhatsApp campaigns', to: '/campaigns' }, { label: 'Templates and compliance' }]}
        title="Templates and compliance"
        subtitle="Approved message templates, consent verification and the suppression list."
        actions={
          can(P.COMPLIANCE_MANAGE) && (
            <Button variant="primary" onClick={() => sync.mutate()} loading={sync.isPending} loadingText="Syncing…">
              <RefreshCw />
              Sync templates from provider
            </Button>
          )
        }
      />
      <ProviderBanner className="mb-4" />
      <Banner tone="info" className="mb-4">
        Templates are created and approved in Meta Business Manager or the provider’s console. The CRM only reads them. No WhatsApp Web automation is used.
      </Banner>
      {syncError && (
        <Banner tone={notConnected ? 'warning' : 'danger'} title={notConnected ? 'Templates not synced' : 'Template sync failed'} className="mb-4">
          {syncError}
          {last?.at && last.ok !== false ? '' : templates.data?.items.length ? ` Showing the list from ${istDateTime(templates.data.items[0]!.syncedAt)}.` : ''}
        </Banner>
      )}

      <Card className="mb-4">
        <CardHeader title="Message templates" subtitle={`Only Approved templates can be chosen in a campaign.${last?.ok && last.at ? ` Last synced ${istDateTime(last.at)}.` : ''}`} />
        {templates.isError ? (
          <ErrorState error={templates.error} onRetry={() => templates.refetch()} />
        ) : templates.isLoading ? (
          <div className="p-4">
            <LoadingRows rows={4} cols={6} />
          </div>
        ) : (templates.data?.items.length ?? 0) === 0 ? (
          <EmptyState title="No templates synced yet">Connect the WhatsApp Cloud API in Settings, then use “Sync templates from provider”. Templates appear here exactly as Meta reports them.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-[13.5px]">
              <thead className="bg-[#fafaf8]">
                <tr className="border-y border-line">
                  <th className="th h-9 px-4 text-left">Template</th>
                  <th className="th px-3 text-left">Category</th>
                  <th className="th px-3 text-left">Language</th>
                  <th className="th px-3 text-left">Header</th>
                  <th className="th px-3 text-left">Buttons</th>
                  <th className="th px-3 text-left">Provider status</th>
                  <th className="th px-4 text-left">Synced</th>
                </tr>
              </thead>
              <tbody>
                {templates.data!.items.map((t) => (
                  <tr key={t.id} className="cursor-pointer border-b border-line last:border-0 hover:bg-canvas" onClick={() => setOpenTemplate(t)}>
                    <td className="px-4 py-2.5">
                      <button type="button" className="link font-semibold" onClick={() => setOpenTemplate(t)}>
                        {t.name}
                      </button>
                      <div className="text-[12.5px] text-muted">
                        {t.variableCount} variable{t.variableCount === 1 ? '' : 's'}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <StatusBadge status={t.category} />
                    </td>
                    <td className="px-3 py-2.5">{t.language}</td>
                    <td className="px-3 py-2.5">{t.headerType ? cap(t.headerType) : 'None'}</td>
                    <td className="px-3 py-2.5">{t.buttons.length ? t.buttons.map((b) => (b.type === 'URL' ? 'Link' : b.type === 'QUICK_REPLY' ? `Quick reply (${b.text})` : cap(b.type.replace(/_/g, ' ')))).join(' · ') : 'None'}</td>
                    <td className="px-3 py-2.5">
                      <StatusBadge status={t.status} />
                    </td>
                    <td className="px-4 py-2.5">{istDateTime(t.syncedAt).replace(' IST', '')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <ConsentCard />
        <OptOutCard />
      </div>

      <SuppressionCard />

      <SidePanel open={!!openTemplate} onOpenChange={(v) => !v && setOpenTemplate(null)} title={openTemplate?.name ?? ''}>
        {openTemplate && (
          <div className="flex flex-col gap-5">
            <DefinitionList
              rows={[
                ['Status', <StatusBadge status={openTemplate.status} />],
                ['Category', cap(openTemplate.category)],
                ['Language', openTemplate.language],
                ['Header', openTemplate.headerType ? cap(openTemplate.headerType) : 'None'],
                ['Variables', num(openTemplate.variableCount)],
                ['Provider ID', openTemplate.providerTemplateId ?? '–'],
                ['Synced', istDateTime(openTemplate.syncedAt)],
                ['Usable in campaigns', openTemplate.usable ? 'Yes' : 'No (only approved marketing or utility templates)'],
              ]}
            />
            <div>
              <p className="mb-2 text-label font-semibold">Message as approved</p>
              <PhonePreview body={openTemplate.bodyText} buttons={openTemplate.buttons} headerType={openTemplate.headerType} />
            </div>
            {openTemplate.buttons.some((b) => b.url) && (
              <div>
                <p className="mb-1 text-label font-semibold">Button links</p>
                <ul className="text-[13px]">
                  {openTemplate.buttons
                    .filter((b) => b.url)
                    .map((b) => (
                      <li key={b.text} className="break-all">
                        {b.text}: {b.url}
                        {b.dynamicUrl ? ' (filled per campaign)' : ''}
                      </li>
                    ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </SidePanel>
    </div>
  );
}

function ConsentCard() {
  const can = useCan();
  const qc = useQueryClient();
  const pending = useQuery({ queryKey: ['consent-pending'], queryFn: () => api<ConsentPending>('/imports/consent-pending') });
  const [open, setOpen] = useState(false);
  const batches = (pending.data?.batches ?? []).filter((b) => b.importId);
  const [batch, setBatch] = useState('');
  const [evidenceType, setEvidenceType] = useState(EVIDENCE_TYPES[0]!);
  const [reference, setReference] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  useEffect(() => {
    if (open) {
      setBatch(batches[0]?.importId ?? '');
      setReference('');
      setErrors({});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const chosen = batches.find((b) => b.importId === batch);
  const verify = useMutation({
    mutationFn: () => api<{ verified: number }>(`/imports/${batch}/verify-consent`, { body: { evidenceType, evidenceReference: reference.trim() } }),
    onSuccess: (r) => {
      toast.success(`${num(r.verified)} contacts marked as opted in.`);
      setOpen(false);
      qc.invalidateQueries({ queryKey: ['consent-pending'] });
      qc.invalidateQueries({ queryKey: ['campaign-estimate'] });
    },
    onError: (e) => {
      if (e instanceof ApiError && e.errors?.length) setErrors(Object.fromEntries(e.errors.map((x) => [x.path, x.message])));
      else setErrors({ form: errorMessage(e) });
    },
  });
  return (
    <Card>
      <CardHeader title="Consent verification for imported contacts" />
      <CardBody>
        {pending.isError ? (
          <Banner tone="danger">{errorMessage(pending.error)}</Banner>
        ) : (
          <>
            <p className="kpi-value">{pending.data ? num(pending.data.total) : '–'}</p>
            <p className="mt-1 text-[13.5px] text-muted">Imported contacts with unverified marketing consent. They are excluded from every campaign until verified.</p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Link to="/import-export" className="link text-[13.5px]">
                Review by import batch
              </Link>
              {can(P.CUSTOMERS_CONSENT) && (
                <Button onClick={() => setOpen(true)} disabledReason={batches.length === 0 ? 'No import batches are waiting for verification' : undefined}>
                  Mark verified with evidence
                </Button>
              )}
            </div>
          </>
        )}
      </CardBody>
      <Dialog
        open={open}
        onOpenChange={(v) => !verify.isPending && setOpen(v)}
        title={chosen ? `Verify consent for ${num(chosen.unverified)} contacts` : 'Verify consent'}
        description="Only mark a batch as verified when you hold evidence that each contact agreed to receive WhatsApp marketing. This is recorded on every customer and in the audit log."
        footer={
          <>
            <Button onClick={() => setOpen(false)} disabled={verify.isPending}>
              Cancel
            </Button>
            <Button
              variant="success"
              loading={verify.isPending}
              onClick={() => {
                if (!reference.trim()) return setErrors({ evidenceReference: 'Evidence reference is required' });
                verify.mutate();
              }}
            >
              Mark {chosen ? num(chosen.unverified) : ''} as verified
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          {errors.form && <Banner tone="danger">{errors.form}</Banner>}
          <Field label="Import batch">
            {(fid) => (
              <Select id={fid} value={batch} onChange={(e) => setBatch(e.target.value)}>
                {batches.map((b) => (
                  <option key={b.importId} value={b.importId!}>
                    {b.batchNo ? `#${b.batchNo} · ` : ''}
                    {b.fileName} · {num(b.unverified)} unverified{b.importedAt ? ` · ${date(b.importedAt)}` : ''}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Evidence type" error={errors.evidenceType}>
            {(fid) => (
              <Select id={fid} value={evidenceType} onChange={(e) => setEvidenceType(e.target.value)}>
                {EVIDENCE_TYPES.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Evidence reference" required error={errors.evidenceReference} helper="Where the evidence is kept, e.g. “Register 2026/14, pages 3–9”.">
            {(fid) => <Input id={fid} value={reference} maxLength={500} onChange={(e) => setReference(e.target.value)} aria-invalid={!!errors.evidenceReference} />}
          </Field>
        </div>
      </Dialog>
    </Card>
  );
}

function OptOutCard() {
  const can = useCan();
  const settings = useQuery({
    queryKey: ['settings', 'whatsapp'],
    queryFn: () => api<{ value: { optOutKeywords?: string[] } }>('/settings/whatsapp'),
    enabled: can(P.SETTINGS_MANAGE),
  });
  const keywords = settings.data?.value.optOutKeywords ?? [];
  const hasStopReply = keywords.some((k) => k.trim().toLowerCase() === 'stop promotions');
  return (
    <Card>
      <CardHeader title="Opt-out handling" />
      <CardBody className="flex flex-col gap-3 text-[13.5px]">
        <p>When a customer taps the “Stop promotions” quick reply, or replies with an opt-out keyword, the CRM adds the number to the suppression list, marks the customer as opted out and records the consent change. This needs the WhatsApp webhook to be connected.</p>
        {settings.isLoading ? (
          <LoadingRows rows={1} cols={3} />
        ) : keywords.length ? (
          <p>
            <span className="font-semibold">Keywords:</span> {keywords.map((k) => `“${k}”`).join(', ')}
            {hasStopReply ? '.' : ', plus the “Stop promotions” reply.'}
          </p>
        ) : settings.isError ? (
          <p className="text-muted">Opt-out keywords are set in Settings.</p>
        ) : null}
        {can(P.SETTINGS_MANAGE) && (
          <Link to="/settings" search={{ section: 'whatsapp' } as never} className="link">
            Change keywords in Settings
          </Link>
        )}
      </CardBody>
    </Card>
  );
}

function SuppressionCard() {
  const can = useCan();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [source, setSource] = useState<'' | 'MANUAL' | 'SYSTEM'>('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [addOpen, setAddOpen] = useState(false);
  const [removing, setRemoving] = useState<SuppressionRow | null>(null);
  useEffect(() => {
    const t = setTimeout(() => {
      setDebounced(q.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);
  const list = useQuery({
    queryKey: ['suppressions', { q: debounced, source, page, pageSize }],
    queryFn: () => api<Page<SuppressionRow> & { counts: { manual: number; system: number } }>('/suppressions', { query: { q: debounced || undefined, source: source || undefined, page, pageSize } }),
    placeholderData: (prev) => prev,
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['suppressions'] });
    qc.invalidateQueries({ queryKey: ['campaign-estimate'] });
  };
  return (
    <Card>
      <CardHeader
        title="Suppression list"
        subtitle="Numbers here never receive campaigns, whatever list they are on."
        action={
          can(P.COMPLIANCE_MANAGE) && (
            <Button onClick={() => setAddOpen(true)}>
              <Plus />
              Add number
            </Button>
          )
        }
      />
      <div className="flex flex-wrap gap-2 px-4 pb-4">
        <SearchInput aria-label="Search mobile or reason" placeholder="Search mobile or reason" value={q} onChange={(e) => setQ(e.target.value)} className="w-64 max-w-full" />
        <Select
          aria-label="Source"
          value={source}
          onChange={(e) => {
            setSource(e.target.value as typeof source);
            setPage(1);
          }}
          className="w-60"
        >
          <option value="">Added by: Anyone{list.data ? ` (${num(list.data.counts.manual + list.data.counts.system)})` : ''}</option>
          <option value="MANUAL">Staff{list.data ? ` (${num(list.data.counts.manual)})` : ''}</option>
          <option value="SYSTEM">System{list.data ? ` (${num(list.data.counts.system)})` : ''}</option>
        </Select>
      </div>
      {list.isError ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : list.isLoading ? (
        <div className="px-4 pb-4">
          <LoadingRows rows={4} cols={5} />
        </div>
      ) : (list.data?.items.length ?? 0) === 0 ? (
        <EmptyState title={debounced || source ? 'No suppressed numbers match' : 'No suppressed numbers'}>Opt-outs and numbers added by staff appear here.</EmptyState>
      ) : (
        <div className="overflow-x-auto border-t border-line">
          <table className="w-full min-w-[760px] text-[13.5px]">
            <thead className="bg-[#fafaf8]">
              <tr className="border-b border-line">
                <th className="th h-9 px-4 text-left">Mobile</th>
                <th className="th px-3 text-left">Customer</th>
                <th className="th px-3 text-left">Reason</th>
                <th className="th px-3 text-left">Added</th>
                <th className="th px-3 text-left">By</th>
                <th className="th px-4 text-right" />
              </tr>
            </thead>
            <tbody>
              {list.data!.items.map((s) => (
                <tr key={s.id} className="border-b border-line last:border-0">
                  <td className="px-4 py-2.5 tabular-nums">{s.mobileDisplay}</td>
                  <td className="px-3 py-2.5">
                    {s.customer ? (
                      <Link to="/customers/$customerId" params={{ customerId: s.customer.id }} className="link">
                        {s.customer.fullName}
                      </Link>
                    ) : (
                      <span className="text-muted">Not a customer</span>
                    )}
                  </td>
                  <td className="max-w-72 px-3 py-2.5">{s.reason}</td>
                  <td className="px-3 py-2.5">{date(s.createdAt)}</td>
                  <td className="px-3 py-2.5">{s.source === 'SYSTEM' ? 'System' : (s.addedBy ?? 'Staff')}</td>
                  <td className="px-4 py-2.5 text-right">
                    {can(P.COMPLIANCE_MANAGE) && (
                      <Button size="sm" variant="ghost" onClick={() => setRemoving(s)}>
                        Remove
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.data && list.data.total > 0 && (
        <div className="border-t border-line px-4 py-3">
          <Pagination page={page} pageSize={pageSize} total={list.data.total} onPage={setPage} onPageSize={(n) => (setPageSize(n), setPage(1))} />
        </div>
      )}
      <AddSuppressionDialog open={addOpen} onOpenChange={setAddOpen} onDone={refresh} />
      <RemoveSuppressionDialog row={removing} onClose={() => setRemoving(null)} onDone={refresh} />
    </Card>
  );
}

function AddSuppressionDialog({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (v: boolean) => void; onDone: () => void }) {
  const [mobile, setMobile] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  useEffect(() => {
    if (open) {
      setMobile('');
      setReason('');
      setErrors({});
    }
  }, [open]);
  const add = useMutation({
    mutationFn: () => api<SuppressionRow>('/suppressions', { body: { mobile: mobile.trim(), reason: reason.trim() } }),
    onSuccess: (r) => {
      toast.success(`${r.mobileDisplay} suppressed`);
      onOpenChange(false);
      onDone();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.errors?.length) setErrors(Object.fromEntries(e.errors.map((x) => [x.path, x.message])));
      else if (e instanceof ApiError && (e.code === 'INVALID_MOBILE' || e.code === 'ALREADY_SUPPRESSED')) setErrors({ mobile: e.message });
      else setErrors({ form: errorMessage(e) });
    },
  });
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => !add.isPending && onOpenChange(v)}
      title="Add number to suppression list"
      description="The number is excluded from every campaign, whatever list it is on. The change is written to the audit log."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)} disabled={add.isPending}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={add.isPending}
            onClick={() => {
              const errs: Record<string, string> = {};
              if (!mobile.trim()) errs.mobile = 'Enter a mobile number';
              if (!reason.trim()) errs.reason = 'Give a reason';
              setErrors(errs);
              if (!Object.keys(errs).length) add.mutate();
            }}
          >
            Suppress number
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {errors.form && <Banner tone="danger">{errors.form}</Banner>}
        <Field label="Mobile number" required error={errors.mobile}>
          {(fid) => <Input id={fid} inputMode="tel" value={mobile} onChange={(e) => setMobile(e.target.value)} placeholder="98150 77xxx" aria-invalid={!!errors.mobile} />}
        </Field>
        <Field label="Reason" required error={errors.reason}>
          {(fid) => <Textarea id={fid} rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Asked by phone not to be contacted" aria-invalid={!!errors.reason} />}
        </Field>
      </div>
    </Dialog>
  );
}

function RemoveSuppressionDialog({ row, onClose, onDone }: { row: SuppressionRow | null; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setReason('');
    setError(null);
  }, [row]);
  const remove = useMutation({
    mutationFn: () => api(`/suppressions/${row!.id}`, { method: 'DELETE', body: { reason: reason.trim() } }),
    onSuccess: () => {
      toast.success(`${row!.mobileDisplay} removed from suppression`);
      onClose();
      onDone();
    },
    onError: (e) => setError(e instanceof ApiError ? (e.fieldError('reason') ?? e.message) : errorMessage(e)),
  });
  return (
    <Dialog
      open={!!row}
      onOpenChange={(v) => !v && !remove.isPending && onClose()}
      icon="danger"
      title={`Remove ${row?.mobileDisplay ?? ''} from suppression?`}
      description="Only do this if the person has given consent again. The change is written to the audit log."
      footer={
        <>
          <Button onClick={onClose} disabled={remove.isPending}>
            Cancel
          </Button>
          <Button
            variant="danger"
            loading={remove.isPending}
            onClick={() => {
              if (!reason.trim()) return setError('Give a reason for removing the suppression');
              remove.mutate();
            }}
          >
            Remove
          </Button>
        </>
      }
    >
      <Field label="Reason" required error={error}>
        {(fid) => <Textarea id={fid} rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Customer opted in again at the shop counter (form 2026/31)" aria-invalid={!!error} />}
      </Field>
    </Dialog>
  );
}
