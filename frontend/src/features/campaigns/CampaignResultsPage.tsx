import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Download, Pause, Pencil, Play, RotateCcw, XCircle } from 'lucide-react';
import { api, type Page } from '@/lib/api';
import { P, useCan } from '@/lib/auth';
import { num, pct } from '@/lib/format';
import { errorMessage } from '@/lib/utils';
import { Banner, Button, Card, CardBody, CardHeader, ConfirmDialog, EmptyState, ErrorState, KpiCard, LoadingRows, PageHeader, Pagination, SearchInput, Select, Skeleton, StatusBadge, toast } from '@/components/ui';
import { ExportRecipientsDialog, PhonePreview, ProviderBanner, eventLabel, istDateTime, useAuthedMedia, type CampaignDetail, type Preview } from './shared';

interface RecipientRow {
  id: string;
  customerId: string | null;
  customerCode: string | null;
  name: string | null;
  mobile: string;
  status: string;
  failureReason: string | null;
  retryable: boolean;
  attempts: number;
  lastUpdateAt: string;
}

const RECIPIENT_STATUSES = ['QUEUED', 'SUBMITTED', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'REJECTED', 'CANCELLED'];
const share = (n: number, of: number) => (of > 0 ? pct((n / of) * 100) : '–');

export function CampaignResultsPage() {
  const { campaignId } = useParams({ strict: false }) as { campaignId: string };
  const navigate = useNavigate();
  const qc = useQueryClient();
  const can = useCan();
  const q = useQuery({
    queryKey: ['campaign', campaignId],
    queryFn: () => api<CampaignDetail>(`/campaigns/${campaignId}`),
    refetchInterval: (s) => (s.state.data && ['SENDING', 'APPROVED'].includes(s.state.data.status) ? 4000 : false),
  });
  const c = q.data;
  const preview = useQuery({ queryKey: ['campaign-preview', 'saved', campaignId], queryFn: () => api<Preview>(`/campaigns/${campaignId}/preview`), enabled: !!c?.templateId });
  const media = useAuthedMedia(c?.mediaUrl);

  const [confirm, setConfirm] = useState<'pause' | 'cancel' | 'retry' | null>(null);
  const [exportOpen, setExportOpen] = useState(false);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['campaign', campaignId] });
    qc.invalidateQueries({ queryKey: ['campaign-recipients', campaignId] });
    qc.invalidateQueries({ queryKey: ['campaigns'] });
  };
  const act = useMutation({
    mutationFn: (action: 'pause' | 'resume' | 'cancel' | 'retry-failed') => api<CampaignDetail>(`/campaigns/${campaignId}/${action}`, { body: {} }),
    onSuccess: (d, action) => {
      qc.setQueryData(['campaign', campaignId], d);
      refresh();
      if (action === 'pause') toast.success(`Campaign paused.${d.funnel.queued ? ` ${num(d.funnel.queued)} messages not yet sent.` : ''}`);
      else if (action === 'resume') toast.success(d.status === 'SCHEDULED' ? 'Back to scheduled.' : 'Dispatch resumed.');
      else if (action === 'cancel') toast.success('Campaign cancelled. Queued messages will not be sent.');
      else toast.success('Retryable failures queued again.');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const duplicate = useMutation({
    mutationFn: () => api<CampaignDetail>(`/campaigns/${campaignId}/duplicate`, { body: {} }),
    onSuccess: (d) => {
      toast.success(`Draft “${d.name}” created`);
      qc.invalidateQueries({ queryKey: ['campaigns'] });
      navigate({ to: '/campaigns/$campaignId/edit', params: { campaignId: d.id } });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (q.isLoading) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-8 w-80" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-72 w-full" />
      </div>
    );
  }
  if (q.isError || !c) {
    return (
      <Card>
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      </Card>
    );
  }

  const allowed = (a: CampaignDetail['allowedActions'][number]) => c.allowedActions.includes(a);
  const f = c.funnel;
  const est = c.estimate ?? {};
  const eligible = (est as { atSend?: { eligible?: number } }).atSend?.eligible ?? est.eligible ?? f.total;
  const lastFailure = c.events.find((e) => ['FAILED', 'PAUSED', 'CANCELLED'].includes(e.type) && e.detail);
  const headerType = c.template?.headerType && c.template.headerType !== 'TEXT' ? c.template.headerType : null;
  const sentWindow = c.startedAt ? `Sent ${istDateTime(c.startedAt).replace(' IST', '')}${c.completedAt ? `–${istDateTime(c.completedAt).split(', ')[1]}` : ''}` : c.sendMode === 'SCHEDULED' && c.scheduledAt ? `Scheduled for ${istDateTime(c.scheduledAt)}` : 'Not sent';

  return (
    <div>
      <PageHeader
        crumbs={[{ label: 'WhatsApp campaigns', to: '/campaigns' }, { label: c.name }]}
        title={c.name}
        badges={<StatusBadge status={c.status} />}
        subtitle={[sentWindow, c.templateName ? `Template ${c.templateName}` : null, c.approvedByName ? `Approved by ${c.approvedByName}` : null].filter(Boolean).join(' · ')}
        actions={
          <>
            {allowed('edit') && can(P.CAMPAIGNS_PREPARE) && (
              <Button asChild>
                <Link to="/campaigns/$campaignId/edit" params={{ campaignId: c.id }}>
                  <Pencil />
                  {c.status === 'REJECTED' ? 'Edit and resubmit' : 'Continue editing'}
                </Link>
              </Button>
            )}
            {c.status === 'PENDING_APPROVAL' && can(P.CAMPAIGNS_APPROVE) && (
              <Button variant="primary" asChild>
                <Link to="/campaigns/approvals" search={{ id: c.id } as never}>
                  Review for approval
                </Link>
              </Button>
            )}
            {can(P.CAMPAIGNS_PREPARE) && (
              <Button onClick={() => duplicate.mutate()} loading={duplicate.isPending}>
                <Copy />
                Duplicate
              </Button>
            )}
            {f.total > 0 && can(P.DATA_EXPORT) && (
              <Button onClick={() => setExportOpen(true)}>
                <Download />
                Export recipients
              </Button>
            )}
            {allowed('retry') && can(P.CAMPAIGNS_APPROVE) && c.retryableFailed > 0 && (
              <Button onClick={() => setConfirm('retry')}>
                <RotateCcw />
                Retry failed ({num(c.retryableFailed)})
              </Button>
            )}
            {allowed('pause') && can(P.CAMPAIGNS_CANCEL) && (
              <Button onClick={() => setConfirm('pause')}>
                <Pause />
                Pause
              </Button>
            )}
            {allowed('resume') && can(P.CAMPAIGNS_APPROVE) && (
              <Button variant="primary" onClick={() => act.mutate('resume')} loading={act.isPending && act.variables === 'resume'}>
                <Play />
                Resume
              </Button>
            )}
            {allowed('cancel') && can(P.CAMPAIGNS_CANCEL) && (
              <Button variant="danger" onClick={() => setConfirm('cancel')}>
                <XCircle />
                {c.status === 'SENDING' || c.status === 'PAUSED' ? 'Cancel remaining' : 'Cancel campaign'}
              </Button>
            )}
          </>
        }
      />
      <ProviderBanner className="mb-4" />
      {c.status === 'REJECTED' && (
        <Banner tone="danger" title="Campaign rejected" className="mb-4">
          Rejected by {c.rejectedByName ?? 'an approver'}: “{c.rejectionReason}”. Edit and resubmit.
        </Banner>
      )}
      {(c.status === 'FAILED' || c.status === 'PAUSED') && lastFailure && (
        <Banner tone={c.status === 'FAILED' ? 'danger' : 'warning'} title={c.status === 'FAILED' ? 'Campaign failed' : 'Campaign paused'} className="mb-4">
          {lastFailure.detail}
        </Banner>
      )}
      {c.status === 'DRAFT' && (
        <Banner tone="info" className="mb-4">
          This campaign is a draft and has not been submitted for approval.
        </Banner>
      )}
      {(c.status === 'SENDING' || c.status === 'APPROVED') && (
        <Card className="mb-4">
          <CardBody className="flex flex-wrap items-center gap-4">
            <div className="min-w-60 flex-1">
              <p className="font-semibold">{c.status === 'APPROVED' ? 'Approved: waiting for the dispatch queue…' : 'Dispatching through queue…'}</p>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-grey-tint" role="progressbar" aria-valuemin={0} aria-valuemax={f.total || 1} aria-valuenow={f.total - f.queued}>
                <div className="h-full bg-green transition-all" style={{ width: `${f.total ? ((f.total - f.queued) / f.total) * 100 : 0}%` }} />
              </div>
              <p className="mt-1 text-[12.5px] text-muted">
                {num(f.total - f.queued)} of {num(f.total)} handed to WhatsApp. Updates every few seconds.
              </p>
            </div>
          </CardBody>
        </Card>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <KpiCard label="Eligible" value={num(eligible)} sub={f.total ? `${num(f.total)} recipients created` : 'Counted at send time'} />
        <KpiCard label="Delivered" value={num(f.delivered)} sub={share(f.delivered, eligible)} subTone="green" />
        <KpiCard label="Read" value={num(f.read)} sub={f.delivered ? `${pct(f.readRate)} of delivered` : 'Of delivered'} />
        <KpiCard label="Failed" value={num(f.failed)} sub={share(f.failed, eligible)} subTone={f.failed ? 'red' : 'muted'} />
        <KpiCard label="Rejected" value={num(f.rejected)} sub="By provider" subTone={f.rejected ? 'red' : 'muted'} />
      </div>

      <div className="mt-4 grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader title="Delivery" />
            <CardBody>
              <Funnel
                rows={[
                  ['Eligible', eligible],
                  ['Submitted', f.submitted],
                  ['Sent', f.sent],
                  ['Delivered', f.delivered],
                  ['Read', f.read],
                  ['Failed', f.failed],
                  ['Rejected by provider', f.rejected],
                  ['Opted out after send', f.optedOutAfterSend],
                  ...(f.cancelled ? ([['Cancelled before sending', f.cancelled]] as [string, number][]) : []),
                ]}
                max={Math.max(eligible, f.total, 1)}
              />
              <p className="mt-3 text-helper text-muted">Read counts depend on recipients’ read-receipt settings.</p>
              {c.failureReasons.length > 0 && (
                <div className="mt-4">
                  <p className="mb-2 text-label font-semibold">Failure reasons</p>
                  <ul className="flex flex-col gap-1 text-[13.5px]">
                    {c.failureReasons.map((r) => (
                      <li key={r.reason} className="flex justify-between gap-3 border-b border-line py-1.5 last:border-0">
                        <span>{r.reason}</span>
                        <span className="tabular-nums font-semibold">{num(r.count)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </CardBody>
          </Card>
          <Recipients campaignId={c.id} total={f.total} sending={c.status === 'SENDING'} />
        </div>

        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader title="Timeline" />
            <CardBody>
              {c.events.length === 0 ? (
                <p className="text-[13.5px] text-muted">No events yet.</p>
              ) : (
                <ol className="flex flex-col gap-3 border-l border-line pl-4">
                  {[...c.events].reverse().map((e) => (
                    <li key={e.id} className="relative text-[13.5px]">
                      <span className="absolute -left-[21px] top-1.5 size-2.5 rounded-full border-2 border-white bg-green" aria-hidden />
                      <p className="font-semibold">{eventLabel(e.type)}</p>
                      <p className="text-[12.5px] text-muted">
                        {istDateTime(e.at).replace(' IST', '')}
                        {e.userName ? ` · ${e.userName}` : ' · automatic'}
                      </p>
                      {e.detail && <p className="mt-0.5 text-[12.5px]">{e.detail}</p>}
                    </li>
                  ))}
                </ol>
              )}
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Content and audience" />
            <CardBody className="flex flex-col gap-4">
              {c.templateId ? (
                <PhonePreview
                  body={preview.data?.body ?? (preview.isError ? errorMessage(preview.error) : null)}
                  buttons={preview.data?.buttons ?? []}
                  headerType={headerType}
                  mediaSrc={headerType === 'IMAGE' || headerType === 'VIDEO' ? media : null}
                  mediaName={c.headerMediaName}
                  footer={preview.data?.footer}
                  loading={preview.isLoading}
                />
              ) : (
                <p className="text-[13.5px] text-muted">No template chosen yet.</p>
              )}
              <p className="text-[13px]">
                <span className="font-semibold">Audience:</span> {c.audienceLabel ?? 'Not chosen yet'}.
                {est.eligible !== undefined && (
                  <>
                    {' '}
                    Exclusions at {(est as { atSend?: unknown }).atSend ? 'send' : 'approval'} time: {num(est.duplicateMobiles ?? 0)} duplicates, {num(est.optedOut ?? 0)} opted out, {num(est.suppressed ?? 0)} suppressed, {num(est.unverified ?? 0)} unverified, {num(est.notGiven ?? 0)} without consent, {num(est.invalidMobile ?? 0)} invalid.
                  </>
                )}
              </p>
            </CardBody>
          </Card>
        </div>
      </div>

      <ExportRecipientsDialog open={exportOpen} onOpenChange={setExportOpen} campaignId={c.id} total={f.total} />
      <ConfirmDialog
        open={confirm === 'retry'}
        onOpenChange={(v) => !v && setConfirm(null)}
        tone="primary"
        title={`Retry ${num(f.failed)} failed messages?`}
        description="Only failures marked retryable are sent again (within the retry limit set in Settings). Numbers that are not on WhatsApp are skipped."
        confirmLabel={`Retry ${num(c.retryableFailed)} retryable`}
        onConfirm={() => act.mutateAsync('retry-failed')}
      />
      <ConfirmDialog
        open={confirm === 'pause'}
        onOpenChange={(v) => !v && setConfirm(null)}
        tone="primary"
        title="Pause this campaign?"
        description="Messages not yet handed to WhatsApp stay queued until you resume."
        confirmLabel="Pause"
        onConfirm={() => act.mutateAsync('pause')}
      />
      <ConfirmDialog
        open={confirm === 'cancel'}
        onOpenChange={(v) => !v && setConfirm(null)}
        title={`Cancel “${c.name}”?`}
        description={
          c.status === 'SCHEDULED'
            ? `It will not be sent on ${istDateTime(c.scheduledAt)}. You can duplicate it later to send again.`
            : c.startedAt
              ? 'Messages already sent cannot be recalled. Queued messages will not be sent.'
              : 'It will not be sent. You can duplicate it later to send again.'
        }
        cancelLabel="Keep campaign"
        confirmLabel="Cancel campaign"
        onConfirm={() => act.mutateAsync('cancel')}
      />
    </div>
  );
}

function Funnel({ rows, max }: { rows: [string, number][]; max: number }) {
  return (
    <ul className="flex flex-col gap-2">
      {rows.map(([label, value]) => (
        <li key={label} className="grid grid-cols-[170px_minmax(0,1fr)_70px] items-center gap-3 text-[13.5px]">
          <span>{label}</span>
          <span className="h-2.5 overflow-hidden rounded-full bg-grey-tint">
            <span className={`block h-full rounded-full ${/Failed|Rejected|Opted/.test(label) ? 'bg-danger' : 'bg-green'}`} style={{ width: `${Math.min(100, (value / max) * 100)}%` }} />
          </span>
          <span className="text-right font-semibold tabular-nums">{num(value)}</span>
        </li>
      ))}
    </ul>
  );
}

function Recipients({ campaignId, total, sending }: { campaignId: string; total: number; sending: boolean }) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  useEffect(() => {
    const t = setTimeout(() => {
      setDebounced(q.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);
  const r = useQuery({
    queryKey: ['campaign-recipients', campaignId, { q: debounced, status, page, pageSize }],
    queryFn: () => api<Page<RecipientRow>>(`/campaigns/${campaignId}/recipients`, { query: { q: debounced || undefined, status: status || undefined, page, pageSize } }),
    enabled: total > 0,
    refetchInterval: sending ? 5000 : false,
    placeholderData: (prev) => prev,
  });
  return (
    <Card>
      <CardHeader title="Recipients" />
      {total === 0 ? (
        <EmptyState title="No recipients yet">Recipients are created when sending starts, after consent and suppressions are checked again.</EmptyState>
      ) : (
        <>
          <div className="flex flex-wrap gap-2 border-b border-line px-4 pb-4">
            <SearchInput aria-label="Search recipient" placeholder="Search recipient" value={q} onChange={(e) => setQ(e.target.value)} className="w-64 max-w-full" />
            <Select
              aria-label="Status"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
              className="w-44"
            >
              <option value="">Status: Any</option>
              {RECIPIENT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s.charAt(0) + s.slice(1).toLowerCase()}
                </option>
              ))}
            </Select>
          </div>
          {r.isError ? (
            <ErrorState error={r.error} onRetry={() => r.refetch()} />
          ) : r.isLoading ? (
            <div className="p-4">
              <LoadingRows rows={5} cols={5} />
            </div>
          ) : (r.data?.items.length ?? 0) === 0 ? (
            <EmptyState title="No recipients match">Clear the search or status filter.</EmptyState>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-[13.5px]">
                <thead className="bg-[#fafaf8]">
                  <tr className="border-b border-line">
                    <th className="th h-9 px-4 text-left">Customer</th>
                    <th className="th px-3 text-left">Mobile</th>
                    <th className="th px-3 text-left">Status</th>
                    <th className="th px-3 text-left">Last update</th>
                    <th className="th px-3 text-left">Reason</th>
                    <th className="th px-4 text-right">Retries</th>
                  </tr>
                </thead>
                <tbody>
                  {r.data!.items.map((x) => (
                    <tr key={x.id} className="border-b border-line last:border-0">
                      <td className="px-4 py-2.5">
                        {x.customerId ? (
                          <Link to="/customers/$customerId" params={{ customerId: x.customerId }} className="link font-semibold">
                            {x.name ?? x.customerCode ?? 'Customer'}
                          </Link>
                        ) : (
                          (x.name ?? '–')
                        )}
                      </td>
                      <td className="px-3 py-2.5 tabular-nums">{x.mobile}</td>
                      <td className="px-3 py-2.5">
                        <StatusBadge status={x.status} />
                      </td>
                      <td className="px-3 py-2.5">{istDateTime(x.lastUpdateAt).replace(' IST', '')}</td>
                      <td className="max-w-64 px-3 py-2.5">{x.failureReason ?? '–'}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{Math.max(0, x.attempts - 1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {r.data && r.data.total > 0 && (
            <div className="border-t border-line px-4 py-3">
              <Pagination page={page} pageSize={pageSize} total={r.data.total} onPage={setPage} onPageSize={(n) => (setPageSize(n), setPage(1))} />
            </div>
          )}
        </>
      )}
    </Card>
  );
}
