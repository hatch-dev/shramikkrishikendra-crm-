import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Download, Search, X } from 'lucide-react';
import { api, downloadExport, type Page } from '@/lib/api';
import { useCan, P } from '@/lib/auth';
import { dateTime, isoDay, num } from '@/lib/format';
import { cn, errorMessage } from '@/lib/utils';
import { Badge, Banner, Button, Card, Dialog, EmptyState, ErrorState, LoadingRows, PageHeader, Pagination, RadioCard, SearchInput, Select, SidePanel, toast } from '@/components/ui';

export interface AuditEntry {
  id: string;
  at: string;
  userId: string | null;
  userName: string | null;
  userRole: string | null;
  action: string;
  module: string;
  recordType: string | null;
  recordId: string | null;
  recordLabel: string | null;
  details: string | null;
  before: unknown;
  after: unknown;
  ip: string | null;
  device: string | null;
}

interface Facets {
  actions: string[];
  modules: string[];
  users: { id: string; name: string }[];
}

const DATE_RANGES = [
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
  { value: '365', label: 'Last 12 months' },
  { value: 'all', label: 'All time' },
  { value: 'custom', label: 'Custom range' },
];

/** Badge tone per action family, so failures and destructive actions stand out (dot + word, never colour alone). */
function actionTone(action: string): 'red' | 'green' | 'yellow' | 'orange' | 'grey' {
  const a = action.toLowerCase();
  if (/fail|lock|revok|reject|reuse|denied|blocked/.test(a)) return 'red';
  if (/approv|restor|creat|launch/.test(a)) return 'green';
  if (/role|merge|archive|consent|opt|cancel|delete|password|2fa/.test(a)) return 'yellow';
  if (/export|import|download/.test(a)) return 'orange';
  return 'grey';
}

function useDebounced<T>(v: T, ms = 300) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

function useWide() {
  const query = '(min-width: 1280px)';
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const f = () => setWide(m.matches);
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, []);
  return wide;
}

export function AuditLogPage() {
  const can = useCan();
  const wide = useWide();
  const [q, setQ] = useState('');
  const [userId, setUserId] = useState('');
  const [action, setAction] = useState('');
  const [module, setModule] = useState('');
  const [range, setRange] = useState('7');
  const [custom, setCustom] = useState({ from: isoDay(new Date(Date.now() - 6 * 86400000)), to: isoDay(new Date()) });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [selected, setSelected] = useState<AuditEntry | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const dq = useDebounced(q.trim());

  const dates =
    range === 'all' ? {} : range === 'custom' ? { from: custom.from || undefined, to: custom.to || undefined } : { from: isoDay(new Date(Date.now() - (Number(range) - 1) * 86400000)), to: undefined };
  const filters = { q: dq || undefined, userId: userId || undefined, action: action || undefined, module: module || undefined, ...dates };
  const filterKey = JSON.stringify(filters);
  useEffect(() => setPage(1), [filterKey]);

  const facets = useQuery({ queryKey: ['audit', 'facets'], queryFn: () => api<Facets>('/audit-logs/facets'), staleTime: 60_000 });
  const list = useQuery({
    queryKey: ['audit', filters, page, pageSize],
    queryFn: () => api<Page<AuditEntry>>('/audit-logs', { query: { ...filters, page, pageSize } }),
    placeholderData: keepPreviousData,
  });
  const anyFilter = Boolean(dq || userId || action || module || range !== '7');
  const clear = () => {
    setQ('');
    setUserId('');
    setAction('');
    setModule('');
    setRange('7');
  };

  const detail = selected && <EntryDetail entry={selected} />;

  return (
    <div>
      <PageHeader
        crumbs={[{ label: 'Users', to: '/users' }, { label: 'Audit log' }]}
        title="Audit log"
        subtitle="Sensitive actions, sign-ins and settings changes. Entries cannot be edited or deleted."
        actions={
          <Button onClick={() => setExportOpen(true)} disabledReason={can(P.DATA_EXPORT) ? undefined : 'Your role cannot export data. Ask a Manager.'}>
            <Download />
            Export log
          </Button>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <SearchInput aria-label="Search record or user" placeholder="Search record or user" value={q} onChange={(e) => setQ(e.target.value)} className="min-w-56 flex-1" />
        <Select aria-label="User" value={userId} onChange={(e) => setUserId(e.target.value)} className="w-44">
          <option value="">User: Anyone</option>
          {facets.data?.users.map((u) => (
            <option key={u.id} value={u.id}>
              User: {u.name}
            </option>
          ))}
        </Select>
        <Select aria-label="Action" value={action} onChange={(e) => setAction(e.target.value)} className="w-48">
          <option value="">Action: All</option>
          {facets.data?.actions.map((a) => (
            <option key={a} value={a}>
              Action: {a}
            </option>
          ))}
        </Select>
        <Select aria-label="Module" value={module} onChange={(e) => setModule(e.target.value)} className="w-44">
          <option value="">Module: All</option>
          {facets.data?.modules.map((m) => (
            <option key={m} value={m}>
              Module: {m}
            </option>
          ))}
        </Select>
        <Select aria-label="Date" value={range} onChange={(e) => setRange(e.target.value)} className="w-44">
          {DATE_RANGES.map((r) => (
            <option key={r.value} value={r.value}>
              Date: {r.label}
            </option>
          ))}
        </Select>
        {range === 'custom' && (
          <span className="flex items-center gap-1.5">
            <input type="date" aria-label="From date" value={custom.from} max={custom.to || undefined} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} className="h-9 rounded-[var(--radius-control)] border border-line bg-white px-2 text-[13px]" />
            <span className="text-muted">–</span>
            <input type="date" aria-label="To date" value={custom.to} min={custom.from || undefined} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} className="h-9 rounded-[var(--radius-control)] border border-line bg-white px-2 text-[13px]" />
          </span>
        )}
        {anyFilter && (
          <Button variant="ghost" size="sm" onClick={clear}>
            Clear filters
          </Button>
        )}
      </div>

      <div className={cn('grid gap-4', wide && selected && 'grid-cols-[minmax(0,1fr)_320px]')}>
        <div className="min-w-0">
          {list.isError ? (
            <Card>
              <ErrorState error={list.error} onRetry={() => list.refetch()} />
            </Card>
          ) : (
            <AuditTable rows={list.data?.items ?? []} loading={list.isLoading} selectedId={selected?.id} onSelect={setSelected} onClear={anyFilter ? clear : undefined} />
          )}
          {list.data && list.data.total > 0 && (
            <div className="mt-3">
              <Pagination
                page={page}
                pageSize={pageSize}
                total={list.data.total}
                onPage={setPage}
                onPageSize={(n) => {
                  setPageSize(n);
                  setPage(1);
                }}
              />
            </div>
          )}
        </div>
        {wide && selected && (
          <Card className="h-fit p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="section-title">Entry detail</h2>
              <button type="button" aria-label="Close entry detail" onClick={() => setSelected(null)} className="inline-flex size-8 items-center justify-center rounded-[var(--radius-control)] border border-line text-muted hover:bg-canvas hover:text-text">
                <X className="size-4" />
              </button>
            </div>
            {detail}
          </Card>
        )}
      </div>
      {!wide && (
        <SidePanel open={!!selected} onOpenChange={(v) => !v && setSelected(null)} title="Entry detail" width="max-w-md">
          {detail}
        </SidePanel>
      )}
      <ExportDialog open={exportOpen} onOpenChange={setExportOpen} filters={filters} total={list.data?.total} />
    </div>
  );
}

function AuditTable({ rows, loading, selectedId, onSelect, onClear }: { rows: AuditEntry[]; loading: boolean; selectedId?: string; onSelect: (e: AuditEntry) => void; onClear?: () => void }) {
  const refs = useRef<(HTMLTableRowElement | null)[]>([]);
  const onKey = (e: KeyboardEvent<HTMLTableRowElement>, i: number, row: AuditEntry) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelect(row);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      refs.current[i + 1]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      refs.current[i - 1]?.focus();
    }
  };
  return (
    <div className="overflow-hidden rounded-[10px] border border-line bg-white">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[820px] text-[13.5px]">
          <caption className="sr-only">Audit log entries. Press Enter on a row to open its detail.</caption>
          <thead className="bg-[#fafaf8]">
            <tr className="border-b border-line">
              <th className="th h-10 px-3 text-left">Time</th>
              <th className="th px-3 text-left">User</th>
              <th className="th px-3 text-left">Action</th>
              <th className="th px-3 text-left">Record</th>
              <th className="th px-3 text-left">Details</th>
              <th className="th px-3 text-left">IP</th>
            </tr>
          </thead>
          <tbody>
            {!loading &&
              rows.map((r, i) => (
                <tr
                  key={r.id}
                  ref={(el) => {
                    refs.current[i] = el;
                  }}
                  tabIndex={0}
                  aria-selected={r.id === selectedId}
                  aria-label={`${dateTime(r.at)}, ${r.userName ?? 'Unknown'}, ${r.action}`}
                  onClick={() => onSelect(r)}
                  onKeyDown={(e) => onKey(e, i, r)}
                  className={cn('cursor-pointer border-b border-line align-top outline-none last:border-0 hover:bg-canvas/70 focus-visible:bg-brand-tint/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand', r.id === selectedId && 'bg-brand-tint/40')}
                >
                  <td className="whitespace-nowrap px-3 py-2.5">{dateTime(r.at)}</td>
                  <td className="px-3 py-2.5">
                    <div className="font-semibold">{r.userName ?? 'Unknown'}</div>
                    <div className="text-[12.5px] text-muted">{r.userRole ?? '–'}</div>
                  </td>
                  <td className="px-3 py-2.5">
                    <Badge tone={actionTone(r.action)}>{r.action}</Badge>
                  </td>
                  <td className="max-w-56 px-3 py-2.5">
                    <span className="line-clamp-2">{recordText(r)}</span>
                  </td>
                  <td className="max-w-72 px-3 py-2.5 text-muted">
                    <span className="line-clamp-2">{r.details ?? '–'}</span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-muted">{r.ip ?? '–'}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      {loading && <LoadingRows rows={6} cols={6} />}
      {!loading && rows.length === 0 && (
        <EmptyState
          icon={<Search className="size-5" />}
          title="No entries for these filters"
          action={
            onClear && (
              <Button size="sm" onClick={onClear}>
                Clear filters
              </Button>
            )
          }
        >
          Widen the date range or clear the user filter.
        </EmptyState>
      )}
    </div>
  );
}

function recordText(r: AuditEntry) {
  const label = r.recordLabel ?? (r.recordId ? r.recordId.slice(0, 8) : null);
  if (r.recordType && label) return `${r.recordType} · ${label}`;
  return label ?? r.recordType ?? r.module;
}

function fmtValue(v: unknown): string {
  if (v === null || v === undefined || v === '') return '–';
  if (Array.isArray(v)) return v.length ? v.map(fmtValue).join(', ') : '–';
  if (typeof v === 'object') return JSON.stringify(v);
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return String(v);
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Before / after as a field-by-field diff; changed fields are marked with a word, not only colour. */
function Diff({ before, after }: { before: unknown; after: unknown }) {
  if (before == null && after == null) return null;
  if (!isObj(before) && !isObj(after)) {
    return (
      <dl className="grid grid-cols-[72px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]">
        <dt className="text-muted">Before</dt>
        <dd className="break-words">{fmtValue(before)}</dd>
        <dt className="text-muted">After</dt>
        <dd className="break-words">{fmtValue(after)}</dd>
      </dl>
    );
  }
  const b = isObj(before) ? before : {};
  const a = isObj(after) ? after : {};
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])];
  return (
    <div className="overflow-x-auto rounded-[8px] border border-line">
      <table className="w-full text-[12.5px]">
        <thead className="bg-[#fafaf8]">
          <tr className="border-b border-line">
            <th className="th px-2 py-1.5 text-left">Field</th>
            <th className="th px-2 text-left">Before</th>
            <th className="th px-2 text-left">After</th>
          </tr>
        </thead>
        <tbody>
          {keys.map((k) => {
            const bv = fmtValue(b[k]);
            const av = fmtValue(a[k]);
            const changed = isObj(before) && isObj(after) && bv !== av;
            return (
              <tr key={k} className={cn('border-b border-line align-top last:border-0', changed && 'bg-warn/50')}>
                <th scope="row" className="px-2 py-1.5 text-left font-semibold">
                  {k}
                  {changed && <span className="sr-only"> (changed)</span>}
                </th>
                <td className="break-words px-2 py-1.5 text-muted">{isObj(before) ? bv : ''}</td>
                <td className="break-words px-2 py-1.5">{isObj(after) ? av : ''}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function EntryDetail({ entry }: { entry: AuditEntry }) {
  const rows: [string, string][] = [
    ['Action', entry.action],
    ['Module', entry.module],
    ['By', entry.userName ? `${entry.userName}${entry.userRole ? ` (${entry.userRole})` : ''}` : 'Unknown'],
    ['When', `${dateTime(entry.at, true)} IST`],
    ['Record', recordText(entry)],
    ['Details', entry.details ?? '–'],
    ['IP / device', [entry.ip, entry.device].filter(Boolean).join(' · ') || '–'],
  ];
  return (
    <div className="flex flex-col gap-4">
      <dl className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-2 text-[13px]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="break-words">{v}</dd>
          </div>
        ))}
      </dl>
      {(entry.before != null || entry.after != null) && (
        <div>
          <h3 className="mb-2 text-label font-semibold">Before and after</h3>
          <Diff before={entry.before} after={entry.after} />
        </div>
      )}
      <p className="text-helper text-muted">Entry ID {entry.id}. Audit entries cannot be edited or deleted.</p>
    </div>
  );
}

interface ExportJob {
  id: string;
  status: string;
  rowCount?: number | null;
  error?: string | null;
}

function ExportDialog({ open, onOpenChange, filters, total }: { open: boolean; onOpenChange: (v: boolean) => void; filters: Record<string, string | undefined>; total?: number }) {
  const [format, setFormat] = useState<'XLSX' | 'CSV'>('XLSX');
  const [job, setJob] = useState<ExportJob | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setJob(null);
      setError(null);
    }
  }, [open]);

  const poll = useQuery({
    queryKey: ['exports', job?.id],
    queryFn: () => api<ExportJob>(`/exports/${job!.id}`),
    enabled: !!job && open,
    refetchInterval: (q) => (q.state.data && ['READY', 'FAILED', 'EXPIRED'].includes(q.state.data.status) ? false : 1500),
  });
  const status = poll.data?.status ?? job?.status;

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const cleaned = Object.fromEntries(Object.entries(filters).filter(([, v]) => v));
      const r = await api<{ id: string; status: string }>('/audit-logs/export', { body: { filters: cleaned, format } });
      setJob(r);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const download = async () => {
    try {
      await downloadExport(job!.id);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={total !== undefined ? `Export ${num(total)} audit entries` : 'Export audit log'}
      description="Exports contain personal data. The file link expires in 24 hours and this export is recorded in the audit log."
      footer={
        !job ? (
          <>
            <Button onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={start} disabled={total === 0}>
              Start export
            </Button>
          </>
        ) : status === 'READY' ? (
          <>
            <Button onClick={() => onOpenChange(false)}>Close</Button>
            <Button variant="success" onClick={download}>
              <Download />
              Download
            </Button>
          </>
        ) : (
          <Button onClick={() => onOpenChange(false)}>Close</Button>
        )
      }
    >
      {!job ? (
        <div className="flex flex-col gap-3">
          {error && <Banner tone="danger">{error}</Banner>}
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1.5 text-label font-semibold">Format</legend>
            <RadioCard name="audit-format" value="XLSX" checked={format === 'XLSX'} onChange={() => setFormat('XLSX')} label="Excel (.xlsx)" />
            <RadioCard name="audit-format" value="CSV" checked={format === 'CSV'} onChange={() => setFormat('CSV')} label="CSV" description="UTF-8, opens in any spreadsheet tool" />
          </fieldset>
          <p className="text-helper text-muted">The file uses the filters on screen and includes the full IP address and before/after values of each entry.</p>
        </div>
      ) : status === 'READY' ? (
        <Banner tone="success" title="Export ready">
          {poll.data?.rowCount != null ? `${num(poll.data.rowCount)} rows. ` : ''}It is also listed under Import / Export › Exports.
        </Banner>
      ) : status === 'FAILED' ? (
        <Banner tone="danger" title="Export failed">
          {poll.data?.error ?? 'The export could not be built. Try again.'}
        </Banner>
      ) : poll.isError ? (
        <Banner tone="danger">{errorMessage(poll.error)}</Banner>
      ) : (
        <Banner tone="info" title="Building the file">
          This runs in the background. You can close this dialog and download it later from Import / Export › Exports.
        </Banner>
      )}
    </Dialog>
  );
}
