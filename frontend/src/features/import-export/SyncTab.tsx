import { useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, RefreshCw, RotateCcw } from 'lucide-react';
import { api, type Page } from '@/lib/api';
import { P, useCan } from '@/lib/auth';
import { ago, date, dateTime, isoDay, num, time } from '@/lib/format';
import { cn, errorMessage } from '@/lib/utils';
import { Banner, Button, Card, CardBody, CardHeader, ConfirmDialog, DefinitionList, ErrorState, Field, Input, LoadingRows, Pagination, SearchInput, Select, SidePanel, Skeleton, StatusBadge, toast } from '@/components/ui';
import type { Progress, SyncEvent, SyncRun, SyncStatusFull } from './types';

const TOPICS = ['order.created', 'order.updated', 'order.deleted', 'order.restored', 'order.manual_sync', 'customer.created', 'customer.updated', 'customer.deleted', 'product.created', 'product.updated', 'product.deleted', 'reconciliation'];
const RESULTS = [
  { value: 'PROCESSED', label: 'Processed' },
  { value: 'QUEUED', label: 'Queued' },
  { value: 'RETRYING', label: 'Retrying' },
  { value: 'FAILED', label: 'Failed' },
  { value: 'DUPLICATE_IGNORED', label: 'Duplicate ignored' },
];
const SCHEDULE_TEXT: Record<string, string> = { nightly: 'Runs nightly at 3:00 am', six_hourly: 'Runs every 6 hours', off: 'Scheduled reconciliation is off' };
const RUN_LABEL: Record<string, string> = { MIGRATION: 'Historical migration', RECONCILIATION: 'Reconciliation', RANGE: 'Date range sync', ORDER: 'Single order', PRODUCTS: 'Products' };

function useInvalidateSync() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['sync-events'] });
    void qc.invalidateQueries({ queryKey: ['sync-status'] });
    void qc.invalidateQueries({ queryKey: ['sync-status-full'] });
    void qc.invalidateQueries({ queryKey: ['sync-runs'] });
  };
}

export function SyncTab() {
  const can = useCan();
  const status = useQuery({ queryKey: ['sync-status-full'], queryFn: () => api<SyncStatusFull>('/sync/status'), refetchInterval: 30_000 });
  const s = status.data;

  if (status.isError) {
    return (
      <Card>
        <ErrorState error={status.error} onRetry={() => status.refetch()} />
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {s && !s.configured && (
        <Banner tone="info" title="WooCommerce is not connected" action={can(P.SETTINGS_MANAGE) ? <Link to="/settings" search={{ section: 'woocommerce' } as never} className="link text-[13px]">Connect in Settings</Link> : undefined}>
          No orders, customers or products are syncing. Enter the store URL and read-only API keys in Settings › Integrations and run the connection test. Manual sync and migration stay unavailable until then.
        </Banner>
      )}
      {s?.configured && s.connection.status === 'error' && (
        <Banner tone="danger" title="Sync stopped" action={can(P.SETTINGS_MANAGE) ? <Link to="/settings" search={{ section: 'woocommerce' } as never} className="link text-[13px]">Check settings</Link> : undefined}>
          {s.connection.message} New orders may not be syncing.
        </Banner>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {!s ? (
          Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="card flex flex-col gap-3 p-4">
              <Skeleton className="w-20" />
              <Skeleton className="h-6 w-24" />
            </div>
          ))
        ) : (
          <>
            <Kpi label="Connection" value={{ healthy: 'Healthy', error: 'Error', untested: 'Not tested', not_configured: 'Not connected' }[s.connection.status]} sub={s.connection.status === 'healthy' ? s.connection.message.split('.')[0] : s.connection.message} tone={s.connection.status === 'healthy' ? 'green' : s.connection.status === 'error' ? 'red' : 'muted'} />
            <Kpi label="Last webhook" value={s.lastWebhook ? ago(s.lastWebhook.at) : 'None yet'} sub={s.lastWebhook ? `${s.lastWebhook.topic}${s.lastWebhook.wooId ? ` #${s.lastWebhook.wooId}` : ''}` : 'No deliveries received'} />
            <Kpi label="Queue" value={`${num(s.queueWaiting)} waiting`} sub={s.queueWaiting ? 'Events being processed' : 'Nothing waiting'} />
            <Kpi label="Failed (last 24 h)" value={num(s.failed24h)} sub={s.failed24h ? 'Need attention' : 'No failures'} tone={s.failed24h ? 'red' : 'muted'} />
            <Kpi
              label="Last reconciliation"
              value={s.lastReconciliation ? time12(s.lastReconciliation.at) : 'Never'}
              sub={
                s.lastReconciliation
                  ? s.lastReconciliation.status === 'FAILED'
                    ? `Failed ${date(s.lastReconciliation.at)}`
                    : `${num(Number(s.lastReconciliation.stats.backfilled ?? 0))} missed orders backfilled`
                  : SCHEDULE_TEXT[s.reconciliationSchedule]
              }
              tone={s.lastReconciliation?.status === 'FAILED' ? 'red' : 'muted'}
            />
          </>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <EventLog />
        <div className="flex min-w-0 flex-col gap-4">
          <MigrationCard status={s} />
          {can(P.SYNC_CONTROL) && <ManualControls status={s} />}
        </div>
      </div>
      <RunsCard />
    </div>
  );
}

function time12(v: string) {
  const d = new Date(v);
  let h = d.getHours();
  const ampm = h >= 12 ? 'pm' : 'am';
  h = h % 12 || 12;
  return `${String(h).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')} ${ampm}`;
}

function Kpi({ label, value, sub, tone = 'muted' }: { label: string; value: string; sub?: string; tone?: 'muted' | 'green' | 'red' }) {
  return (
    <div className="card flex min-w-0 flex-col gap-1 px-4 py-3.5">
      <span className="text-[13px] text-muted">{label}</span>
      <span className="truncate text-[22px] font-bold leading-tight">{value}</span>
      {sub && <span className={cn('line-clamp-2 text-[12.5px]', tone === 'green' ? 'text-green' : tone === 'red' ? 'text-danger' : 'text-muted')}>{sub}</span>}
    </div>
  );
}

function EventLog() {
  const can = useCan();
  const invalidate = useInvalidateSync();
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [result, setResult] = useState('');
  const [topic, setTopic] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [openId, setOpenId] = useState<string | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => {
      setQ(text.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [text]);

  const events = useQuery({
    queryKey: ['sync-events', q, result, topic, page, pageSize],
    queryFn: () => api<Page<SyncEvent> & { today: number; failedCount: number }>('/sync/events', { query: { q, status: result, topic, page, pageSize } }),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });
  const retry = useMutation({
    mutationFn: (id: string) => api<SyncEvent>(`/sync/events/${id}/retry`, { body: {} }),
    onSuccess: (e) => {
      if (e.status === 'PROCESSED') toast.success(`Retried: ${e.topic}${e.wooId ? ` #${e.wooId}` : ''} processed`);
      else toast.error(`Retry did not succeed: ${e.error ?? statusText(e.status)}`);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const retryAll = useMutation({
    mutationFn: () => api<{ queued: number; message: string }>('/sync/events/retry-failed', { body: {} }),
    onSuccess: (r) => {
      toast.success(r.message);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const d = events.data;
  const failed = d?.failedCount ?? 0;

  return (
    <Card className="min-w-0">
      <CardHeader title="Sync event log" subtitle="Every webhook and job, with the reason for any failure." />
      <CardBody>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <SearchInput aria-label="Search WooCommerce ID" placeholder="Search WooCommerce ID" value={text} onChange={(e) => setText(e.target.value)} className="w-full sm:w-56" />
          <Select aria-label="Result" value={result} onChange={(e) => (setResult(e.target.value), setPage(1))} className="w-44">
            <option value="">Result: All</option>
            {RESULTS.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </Select>
          <Select aria-label="Event" value={topic} onChange={(e) => (setTopic(e.target.value), setPage(1))} className="w-48">
            <option value="">Event: All</option>
            {TOPICS.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </Select>
          {can(P.SYNC_CONTROL) && (
            <Button size="sm" className="ml-auto" disabled={!failed} disabledReason={failed ? undefined : 'No failed events'} loading={retryAll.isPending} onClick={() => setConfirmAll(true)}>
              <RotateCcw />
              Retry all failed ({num(failed)})
            </Button>
          )}
        </div>
        {events.isError ? (
          <ErrorState error={events.error} onRetry={() => events.refetch()} />
        ) : !d ? (
          <LoadingRows rows={6} cols={6} />
        ) : (
          <>
            <div className="overflow-x-auto rounded-[10px] border border-line">
              <table className="w-full min-w-[760px] text-[13.5px]">
                <thead className="bg-[#fafaf8]">
                  <tr className="border-b border-line">
                    <th className="th h-10 px-3 text-left">Time</th>
                    <th className="th px-3 text-left">Event</th>
                    <th className="th px-3 text-left">WooCommerce ID</th>
                    <th className="th px-3 text-left">Result</th>
                    <th className="th px-3 text-left">Matched customer</th>
                    <th className="th px-3 text-right">Attempts</th>
                    <th className="th px-3 text-right">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {d.items.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-3 py-10 text-center text-muted">
                        {q || result || topic ? 'No events match these filters.' : 'No sync events yet. Webhook deliveries and sync jobs appear here.'}
                      </td>
                    </tr>
                  ) : (
                    d.items.map((e) => (
                      <tr key={e.id} className="border-b border-line last:border-0">
                        <td className="whitespace-nowrap px-3 py-2.5 tabular-nums" title={dateTime(e.receivedAt, true)}>
                          {isToday(e.receivedAt) ? time(e.receivedAt) : dateTime(e.receivedAt)}
                        </td>
                        <td className="px-3 py-2.5">{e.topic}</td>
                        <td className="px-3 py-2.5 tabular-nums">{e.wooId ? `#${e.wooId}` : '–'}</td>
                        <td className="px-3 py-2.5">
                          <StatusBadge status={e.status === 'PROCESSED' && e.topic === 'reconciliation' ? 'COMPLETED' : e.status} />
                        </td>
                        <td className="max-w-56 px-3 py-2.5">
                          {e.matchedCustomer ? (
                            <Link to="/customers/$customerId" params={{ customerId: e.matchedCustomer.id }} className="link">
                              {e.matchedCustomer.fullName}
                            </Link>
                          ) : (
                            <span className="text-muted">–</span>
                          )}
                          {e.note && <div className="truncate text-[12.5px] text-muted">{e.note}</div>}
                          {e.status === 'FAILED' && e.error && <div className="truncate text-[12.5px] text-danger">{e.error}</div>}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{e.attempts}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right">
                          {(e.status === 'FAILED' || e.status === 'RETRYING') && can(P.SYNC_CONTROL) && (
                            <Button size="sm" variant="ghost" loading={retry.isPending && retry.variables === e.id} onClick={() => retry.mutate(e.id)}>
                              {e.status === 'RETRYING' ? 'Retry now' : 'Retry'}
                            </Button>
                          )}
                          <Button size="sm" variant="ghost" onClick={() => setOpenId(e.id)} aria-label={`Details for ${e.topic} ${e.wooId ?? ''}`}>
                            <Eye />
                            {e.topic === 'reconciliation' ? 'Details' : 'Payload'}
                          </Button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            {d.total > 0 && <Pagination page={d.page} pageSize={d.pageSize} total={d.total} label={`${num(d.today)} event${d.today === 1 ? '' : 's'} today`} onPage={setPage} onPageSize={(n) => (setPageSize(n), setPage(1))} />}
          </>
        )}
      </CardBody>
      <EventDetail id={openId} onClose={() => setOpenId(null)} onRetried={invalidate} />
      <ConfirmDialog
        open={confirmAll}
        onOpenChange={setConfirmAll}
        tone="primary"
        title={`Retry ${num(failed)} failed event${failed === 1 ? '' : 's'}?`}
        description="Each failed event is processed again in the background. Rejected deliveries (invalid signature) have no payload and are skipped."
        confirmLabel="Retry all failed"
        onConfirm={() => retryAll.mutateAsync()}
      />
    </Card>
  );
}

function statusText(s: string) {
  return RESULTS.find((r) => r.value === s)?.label ?? s;
}

function isToday(v: string) {
  return new Date(v).toDateString() === new Date().toDateString();
}

function EventDetail({ id, onClose, onRetried }: { id: string | null; onClose: () => void; onRetried: () => void }) {
  const can = useCan();
  const q = useQuery({ queryKey: ['sync-event', id], queryFn: () => api<SyncEvent>(`/sync/events/${id}`), enabled: Boolean(id) });
  const retry = useMutation({
    mutationFn: () => api<SyncEvent>(`/sync/events/${id}/retry`, { body: {} }),
    onSuccess: (e) => {
      if (e.status === 'PROCESSED') toast.success('Event processed');
      else toast.error(`Retry did not succeed: ${e.error ?? statusText(e.status)}`);
      void q.refetch();
      onRetried();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const e = q.data;
  const duplicateHint = e?.error && /match|duplicate/i.test(e.error);
  return (
    <SidePanel
      open={Boolean(id)}
      onOpenChange={(v) => !v && onClose()}
      title={e ? `${e.topic}${e.wooId ? ` #${e.wooId}` : ''}${e.status === 'FAILED' ? ' failed' : ''}` : 'Sync event'}
      footer={
        e && (e.status === 'FAILED' || e.status === 'RETRYING') && can(P.SYNC_CONTROL) ? (
          <>
            <Button variant="primary" loading={retry.isPending} onClick={() => retry.mutate()}>
              <RotateCcw />
              Retry
            </Button>
            {duplicateHint && (
              <Button asChild>
                <Link to="/customers/duplicates">Open duplicate review</Link>
              </Button>
            )}
          </>
        ) : undefined
      }
    >
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !e ? (
        <LoadingRows rows={6} cols={2} />
      ) : (
        <div className="flex flex-col gap-5">
          {e.status === 'FAILED' && e.error && (
            <Banner tone="danger" title="Error">
              {e.error}
            </Banner>
          )}
          <DefinitionList
            rows={[
              ['Result', <StatusBadge key="s" status={e.status} />],
              ['Event', e.topic],
              ['WooCommerce ID', e.wooId ? `#${e.wooId}` : '–'],
              ['Attempts', `${e.attempts} of ${e.maxAttempts ?? 3}`],
              ['Received', dateTime(e.receivedAt, true)],
              ['Processed', e.processedAt ? dateTime(e.processedAt, true) : '–'],
              ['Delivery ID', e.deliveryId ?? '–'],
              [
                'Matched customer',
                e.matchedCustomer ? (
                  <Link key="c" to="/customers/$customerId" params={{ customerId: e.matchedCustomer.id }} className="link">
                    {e.matchedCustomer.fullName} · {e.matchedCustomer.code}
                  </Link>
                ) : (
                  '–'
                ),
              ],
              ['Note', e.note ?? '–'],
            ]}
          />
          {duplicateHint && <p className="text-[13px] text-muted">Next step: resolve the duplicate, then retry.</p>}
          <div>
            <h3 className="text-label mb-2 font-semibold">Payload</h3>
            {e.payload && Object.keys(e.payload as object).length > 0 ? (
              <pre className="max-h-[50vh] overflow-auto rounded-[10px] border border-line bg-canvas p-3 text-[12px] leading-relaxed">{JSON.stringify(e.payload, null, 2)}</pre>
            ) : (
              <p className="text-[13px] text-muted">No payload stored for this event (rejected deliveries are not kept).</p>
            )}
          </div>
        </div>
      )}
    </SidePanel>
  );
}

function ProgressRow({ label, p }: { label: string; p?: Progress }) {
  const total = p?.total ?? 0;
  const done = p?.done ?? 0;
  const pctDone = total ? Math.min(100, Math.round((done / total) * 100)) : 0;
  return (
    <div>
      <div className="mb-1 flex justify-between gap-2 text-[13px]">
        <span>{label}</span>
        <span className="font-semibold tabular-nums">{total ? `${num(done)} of ${num(total)}` : '–'}</span>
      </div>
      <div className="h-2 rounded-full bg-grey-tint" role="progressbar" aria-label={label} aria-valuenow={pctDone} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-2 rounded-full bg-green" style={{ width: `${pctDone}%` }} />
      </div>
      {p?.failed ? <p className="mt-0.5 text-[12px] text-danger">{num(p.failed)} failed</p> : null}
    </div>
  );
}

function MigrationCard({ status }: { status?: SyncStatusFull }) {
  const can = useCan();
  const invalidate = useInvalidateSync();
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState('');
  const m = status?.migration;
  const start = useMutation({
    mutationFn: () => api('/sync/migration', { body: from ? { from } : {} }),
    onSuccess: () => {
      toast.success('Historical migration started. Progress appears here.');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const running = m && (m.status === 'QUEUED' || m.status === 'RUNNING');
  useEffect(() => {
    if (!running) return;
    const t = setInterval(invalidate, 5000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running]);
  const period = m?.params?.from ?? status?.migrationFrom;

  return (
    <Card>
      <CardHeader title="Historical migration" action={m ? <StatusBadge status={m.status} /> : <StatusBadge status="NOT_SET_UP" label="Not run" />} />
      <CardBody className="flex flex-col gap-3">
        {!status ? (
          <LoadingRows rows={3} cols={2} />
        ) : m ? (
          <>
            <ProgressRow label="Customers (registered + guest)" p={m.stats.customers} />
            <ProgressRow label="Products and variations" p={m.stats.products} />
            <ProgressRow label="Orders" p={m.stats.orders} />
            <p className="text-[12.5px] text-muted">
              Migration period: {period ? date(period) : 'all history'} to {m.finishedAt ? date(m.finishedAt) : 'now'}.{' '}
              {m.status === 'COMPLETED' && m.finishedAt && `Completed ${dateTime(m.finishedAt, true)}.`}
              {running && m.stats.step && `Now importing ${m.stats.step}.`}
            </p>
            {m.error && <p className="text-[12.5px] text-danger">{m.error}</p>}
          </>
        ) : (
          <p className="text-[13.5px] text-muted">Customers, products and orders have not been imported from WooCommerce yet. Run the migration once, after the store is connected.</p>
        )}
        {can(P.SYNC_CONTROL) && !running && (
          <Button size="sm" className="self-start" onClick={() => (setFrom(status?.migrationFrom ?? ''), setOpen(true))} disabledReason={status && !status.configured ? 'Connect WooCommerce in Settings first' : undefined}>
            {m ? 'Run migration again' : 'Start migration'}
          </Button>
        )}
      </CardBody>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        tone="primary"
        title="Start historical migration?"
        description="Reads customers, then products, then orders from WooCommerce in the background. Nothing is written to the store. Orders already in the CRM are updated, not duplicated."
        confirmLabel="Start migration"
        onConfirm={() => start.mutateAsync()}
      >
        <Field label="Orders from" helper="Leave empty to use the agreed start date from Settings, or all history.">
          {(id) => <Input id={id} type="date" value={from} max={isoDay(new Date())} onChange={(e) => setFrom(e.target.value)} />}
        </Field>
      </ConfirmDialog>
    </Card>
  );
}

function ManualControls({ status }: { status?: SyncStatusFull }) {
  const invalidate = useInvalidateSync();
  const [wooId, setWooId] = useState('');
  const [rangeFrom, setRangeFrom] = useState(isoDay(new Date(Date.now() - 14 * 86400000)));
  const [rangeTo, setRangeTo] = useState(isoDay(new Date()));
  const [error, setError] = useState<string | null>(null);
  const notConfigured = status && !status.configured ? 'Connect WooCommerce in Settings first' : undefined;
  const onError = (e: unknown) => {
    setError(errorMessage(e));
    toast.error(errorMessage(e));
  };
  const syncOrder = useMutation({
    mutationFn: () => api<{ message: string }>(`/sync/orders/${Number(wooId)}`, { body: {} }),
    onSuccess: (r) => {
      setError(null);
      toast.success(`${r.message}: #${wooId}`);
      setWooId('');
      invalidate();
    },
    onError,
  });
  const syncRange = useMutation({
    mutationFn: () => api('/sync/range', { body: { from: rangeFrom, to: rangeTo } }),
    onSuccess: () => {
      setError(null);
      toast.success('Range sync started. Progress appears under Sync runs.');
      invalidate();
    },
    onError,
  });
  const reconcile = useMutation({
    mutationFn: () => api('/sync/reconcile', { body: {} }),
    onSuccess: () => {
      setError(null);
      toast.success('Reconciliation started. Progress appears under Sync runs.');
      invalidate();
    },
    onError,
  });
  const idValid = /^\d+$/.test(wooId.trim()) && Number(wooId) > 0;

  return (
    <Card>
      <CardHeader title="Manual sync controls" subtitle="Super administrator only" />
      <CardBody className="flex flex-col gap-4">
        {error && <Banner tone="danger">{error}</Banner>}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (idValid) syncOrder.mutate();
          }}
          className="flex flex-col gap-2"
        >
          <Field label="Sync one order by WooCommerce ID">{(id) => <Input id={id} inputMode="numeric" placeholder="48213" value={wooId} onChange={(e) => setWooId(e.target.value.replace(/[^\d]/g, ''))} className="max-w-44" />}</Field>
          <Button type="submit" size="sm" className="self-start" loading={syncOrder.isPending} disabled={!idValid} disabledReason={notConfigured ?? (idValid ? undefined : 'Enter a WooCommerce order ID')}>
            <RefreshCw />
            Sync order
          </Button>
        </form>
        <div className="flex flex-col gap-2">
          <span className="text-label font-semibold">Sync orders in date range</span>
          <div className="flex flex-wrap items-center gap-1.5">
            <input type="date" aria-label="Range start" value={rangeFrom} max={rangeTo} onChange={(e) => setRangeFrom(e.target.value)} className="h-9 rounded-[var(--radius-control)] border border-line bg-white px-2 text-[13px]" />
            <span className="text-muted">–</span>
            <input type="date" aria-label="Range end" value={rangeTo} min={rangeFrom} max={isoDay(new Date())} onChange={(e) => setRangeTo(e.target.value)} className="h-9 rounded-[var(--radius-control)] border border-line bg-white px-2 text-[13px]" />
          </div>
          <Button size="sm" className="self-start" loading={syncRange.isPending} onClick={() => syncRange.mutate()} disabled={!rangeFrom || !rangeTo} disabledReason={notConfigured}>
            <RefreshCw />
            Sync range
          </Button>
        </div>
        <div className="flex flex-col gap-1">
          <Button size="sm" className="self-start" loading={reconcile.isPending} onClick={() => reconcile.mutate()} disabledReason={notConfigured}>
            Run reconciliation now
          </Button>
          <span className="text-[12.5px] text-muted">{SCHEDULE_TEXT[status?.reconciliationSchedule ?? 'nightly']}</span>
        </div>
      </CardBody>
    </Card>
  );
}

function RunsCard() {
  const [page, setPage] = useState(1);
  const runs = useQuery({
    queryKey: ['sync-runs', page],
    queryFn: () => api<Page<SyncRun>>('/sync/runs', { query: { page, pageSize: 10 } }),
    placeholderData: keepPreviousData,
    refetchInterval: (q) => (q.state.data?.items.some((r) => r.status === 'QUEUED' || r.status === 'RUNNING') ? 5000 : 60_000),
  });
  const d = runs.data;
  return (
    <Card>
      <CardHeader title="Sync runs" subtitle="Migration, reconciliation and range syncs, newest first." />
      <CardBody>
        {runs.isError ? (
          <ErrorState error={runs.error} onRetry={() => runs.refetch()} />
        ) : !d ? (
          <LoadingRows rows={3} cols={5} />
        ) : d.items.length === 0 ? (
          <p className="text-[13.5px] text-muted">No sync runs yet.</p>
        ) : (
          <>
            <div className="overflow-x-auto rounded-[10px] border border-line">
              <table className="w-full min-w-[640px] text-[13.5px]">
                <thead className="bg-[#fafaf8]">
                  <tr className="border-b border-line">
                    <th className="th h-10 px-3 text-left">Run</th>
                    <th className="th px-3 text-left">Status</th>
                    <th className="th px-3 text-left">Started</th>
                    <th className="th px-3 text-left">Finished</th>
                    <th className="th px-3 text-left">Result</th>
                  </tr>
                </thead>
                <tbody>
                  {d.items.map((r) => (
                    <tr key={r.id} className="border-b border-line last:border-0">
                      <td className="px-3 py-2.5">
                        <div className="font-semibold">{RUN_LABEL[r.kind] ?? r.kind}</div>
                        <div className="text-[12.5px] text-muted">{runParams(r)}</div>
                      </td>
                      <td className="px-3 py-2.5">
                        <StatusBadge status={r.status} />
                      </td>
                      <td className="px-3 py-2.5">{dateTime(r.startedAt ?? r.createdAt)}</td>
                      <td className="px-3 py-2.5">{r.finishedAt ? dateTime(r.finishedAt) : '–'}</td>
                      <td className="max-w-72 px-3 py-2.5">{r.error ? <span className="text-danger">{r.error}</span> : runStats(r)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {d.total > 10 && <Pagination page={d.page} pageSize={d.pageSize} total={d.total} onPage={setPage} />}
          </>
        )}
      </CardBody>
    </Card>
  );
}

function runParams(r: SyncRun) {
  const p = r.params as Record<string, string | undefined>;
  if (r.kind === 'RANGE' && p.from && p.to) return `${date(p.from)} – ${date(p.to)}`;
  if (r.kind === 'MIGRATION') return p.from ? `From ${date(p.from)}` : 'All history';
  if (r.kind === 'RECONCILIATION') return p.trigger === 'manual' ? 'Started manually' : 'Scheduled';
  return '';
}

function runStats(r: SyncRun) {
  const s = r.stats as Record<string, unknown>;
  if (!s || !Object.keys(s).length) return <span className="text-muted">–</span>;
  if (r.kind === 'MIGRATION') {
    const part = (k: string) => {
      const v = s[k] as Progress | undefined;
      return v ? `${num(v.done)}/${num(v.total)} ${k}` : null;
    };
    return [part('customers'), part('products'), part('orders')].filter(Boolean).join(' · ');
  }
  const bits = Object.entries(s)
    .filter(([, v]) => typeof v === 'number')
    .map(([k, v]) => `${num(v as number)} ${k.replace(/([A-Z])/g, ' $1').toLowerCase()}`);
  return bits.length ? bits.join(' · ') : <span className="text-muted">–</span>;
}
