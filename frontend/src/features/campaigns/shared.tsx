import { useEffect, useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Download, ImageIcon, FileText, Video, XCircle } from 'lucide-react';
import { api, downloadExport, type Page } from '@/lib/api';
import { num } from '@/lib/format';
import { cn, errorMessage } from '@/lib/utils';
import { Banner, Button, Dialog, RadioCard, SearchInput, toast } from '@/components/ui';

// ───────────────────────────────────────────── types (backend contract: modules/campaigns, modules/whatsapp)

export type CampaignStatus = 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'SCHEDULED' | 'SENDING' | 'PAUSED' | 'COMPLETED' | 'REJECTED' | 'CANCELLED' | 'FAILED';
export type CampaignAction = 'edit' | 'submit' | 'approve' | 'reject' | 'pause' | 'resume' | 'cancel' | 'retry' | 'delete' | 'test';

export interface WaStatus {
  configured: boolean;
  connected: boolean;
  provider: string;
  displayNumber: string | null;
  verifiedName: string | null;
  qualityRating: string | null;
  messagingLimit: string | null;
  dailyLimit: number | null;
  webhookConfigured: boolean;
  checkedAt: string;
  error: string | null;
}

export interface TemplateButton {
  type: string;
  text: string;
  url?: string | null;
  dynamicUrl?: boolean;
  resolvedUrl?: string | null;
}

export interface WaTemplate {
  id: string;
  providerTemplateId: string | null;
  name: string;
  language: string;
  category: string;
  status: string;
  headerType: string | null;
  bodyText: string;
  variableCount: number;
  buttons: TemplateButton[];
  components: unknown;
  syncedAt: string;
  usable?: boolean;
}

export const VARIABLE_SOURCES = ['customer.first_name', 'customer.full_name', 'customer.district', 'customer.state', 'customer.city', 'static', 'product_link'] as const;
export type VariableSource = (typeof VARIABLE_SOURCES)[number];
export const SOURCE_LABELS: Record<VariableSource, string> = {
  'customer.first_name': 'Customer first name',
  'customer.full_name': 'Customer full name',
  'customer.district': 'Customer district',
  'customer.state': 'Customer state',
  'customer.city': 'Customer city',
  static: 'Fixed text',
  product_link: 'Product link',
};
export const isCustomerSource = (s: VariableSource) => s.startsWith('customer.');

export interface VariableSpec {
  index: number;
  target: 'body' | 'button';
  buttonIndex?: number;
  source: VariableSource;
  value?: string | null;
  fallback?: string | null;
}

export interface AudienceRules {
  combinator: 'and' | 'or';
  groups: { combinator: 'and' | 'or'; conditions: { field: string; op: string; value?: unknown }[] }[];
}

export interface Audience {
  listIds: string[];
  segmentIds: string[];
  rules?: AudienceRules | null;
  customerIds: string[];
  mobiles: string[];
}

export interface Estimate {
  selected: number;
  uniqueCustomers: number;
  overlapRemoved: number;
  duplicateMobiles: number;
  optedOut: number;
  suppressed: number;
  unverified: number;
  notGiven: number;
  invalidMobile: number;
  eligible: number;
  unknownMobiles: string[];
  sources: { kind: string; id?: string; label: string; count: number }[];
  label: string;
  emptyVariables: { customers: number; byVariable: { placeholder: string; source: string; customers: number }[] };
  estimatedAt: string;
}

export interface Check {
  key: string;
  label: string;
  state: 'ok' | 'warn' | 'fail';
  detail: string;
}

export interface Funnel {
  total: number;
  queued: number;
  submitted: number;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  rejected: number;
  cancelled: number;
  deliveryRate: number | null;
  readRate: number | null;
  optedOutAfterSend: number;
}

export interface CampaignEvent {
  id: string;
  type: string;
  detail: string | null;
  userName: string | null;
  at: string;
}

export interface CampaignDetail {
  id: string;
  name: string;
  status: CampaignStatus;
  statusLabel: string;
  templateId: string | null;
  templateName: string | null;
  language: string | null;
  headerMediaUrl: string | null;
  headerMediaName: string | null;
  audience: Partial<Audience>;
  audienceLabel: string | null;
  sendMode: 'NOW' | 'SCHEDULED';
  scheduledAt: string | null;
  createdByName: string | null;
  submittedAt: string | null;
  approvedByName: string | null;
  approvedAt: string | null;
  rejectedByName: string | null;
  rejectionReason: string | null;
  startedAt: string | null;
  completedAt: string | null;
  checklist: Record<string, unknown>;
  lastTestAt: string | null;
  lastTestTo: string | null;
  lastTestStatus: string | null;
  estimate: Partial<Estimate>;
  createdAt: string;
  updatedAt: string;
  template: WaTemplate | null;
  variableMapping: VariableSpec[];
  mappingProblems: string[];
  funnel: Funnel;
  failureReasons: { reason: string; count: number }[];
  retryableFailed: number;
  events: CampaignEvent[];
  allowedActions: CampaignAction[];
  mediaUrl: string | null;
}

export interface CampaignRow {
  id: string;
  name: string;
  status: CampaignStatus;
  statusLabel: string;
  templateName: string | null;
  audienceLabel: string;
  eligible: number | null;
  sendMode: 'NOW' | 'SCHEDULED';
  scheduledAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdByName: string | null;
  approvedByName: string | null;
  updatedAt: string;
  results: { recipients: number; sent: number; delivered: number; read: number; failed: number; deliveryRate: number | null; readRate: number | null } | null;
}

export interface CampaignList extends Page<CampaignRow> {
  counts: Partial<Record<CampaignStatus, number>>;
  thisMonth: { campaignsSent: number; messagesSent: number; delivered: number; read: number; failed: number; deliveryRate: number | null; readRate: number | null; optOuts: number };
  pendingApproval: number;
}

export interface Preview {
  template: { id: string; name: string; language: string; category: string; status: string; headerType: string | null };
  customer: { id: string; name: string; mobile: string } | null;
  body: string;
  bodyValues: string[];
  buttons: TemplateButton[];
  emptyVariables: string[];
  problems: string[];
  footer: string;
}

// ───────────────────────────────────────────── status rules (mirror of backend campaigns/status.ts)

const ALLOWED: Record<CampaignAction, CampaignStatus[]> = {
  edit: ['DRAFT', 'REJECTED'],
  test: ['DRAFT', 'REJECTED', 'PENDING_APPROVAL'],
  submit: ['DRAFT', 'REJECTED'],
  approve: ['PENDING_APPROVAL'],
  reject: ['PENDING_APPROVAL'],
  pause: ['SENDING', 'SCHEDULED', 'APPROVED'],
  resume: ['PAUSED'],
  cancel: ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SCHEDULED', 'SENDING', 'PAUSED', 'REJECTED'],
  retry: ['COMPLETED', 'PAUSED', 'FAILED'],
  delete: ['DRAFT', 'REJECTED', 'CANCELLED'],
};
/** For list rows, which carry no allowedActions; the detail endpoint is authoritative. */
export function canDo(status: CampaignStatus, action: CampaignAction) {
  return ALLOWED[action].includes(status);
}

export const EVENT_LABELS: Record<string, string> = {
  CREATED: 'Created',
  EDITED: 'Edited',
  TEST_SENT: 'Test message sent',
  TEST_FAILED: 'Test message failed',
  SUBMITTED: 'Submitted for approval',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  PAUSED: 'Paused',
  RESUMED: 'Resumed',
  CANCELLED: 'Cancelled',
  STARTED: 'Sending started',
  LAUNCHED: 'Sending started',
  COMPLETED: 'Completed',
  FAILED: 'Failed',
  RETRY: 'Retry of failed messages',
};
export const eventLabel = (t: string) => EVENT_LABELS[t] ?? t.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

// ───────────────────────────────────────────── IST helpers

const IST = 'Asia/Kolkata';
/** "18 Dec 2026, 9:00 am IST" */
export function istDateTime(v: string | Date | null | undefined) {
  if (!v) return '–';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '–';
  const date = new Intl.DateTimeFormat('en-GB', { timeZone: IST, day: '2-digit', month: 'short', year: 'numeric' }).format(d);
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: IST, hour: 'numeric', minute: '2-digit', hour12: true }).format(d).toLowerCase();
  return `${date}, ${time} IST`;
}
/** Splits an instant into IST date (YYYY-MM-DD) and time (HH:MM) for date/time inputs. */
export function toIstParts(v: string | null | undefined): { date: string; time: string } {
  if (!v) return { date: '', time: '' };
  const d = new Date(new Date(v).getTime() + 5.5 * 3600e3);
  return { date: d.toISOString().slice(0, 10), time: d.toISOString().slice(11, 16) };
}
/** IST date + time inputs → ISO string with +05:30 offset (what the API expects). */
export function fromIstParts(date: string, time: string): string | null {
  if (!date || !time) return null;
  return `${date}T${time}:00+05:30`;
}
export function todayIst() {
  return toIstParts(new Date().toISOString()).date;
}

// ───────────────────────────────────────────── WhatsApp provider status

export function useWaStatus() {
  return useQuery({ queryKey: ['whatsapp-status'], queryFn: () => api<WaStatus>('/whatsapp/status'), staleTime: 60_000 });
}

/** Shown on every campaign page while the Cloud API is not connected. Never implies anything was sent. */
export function ProviderBanner({ className }: { className?: string }) {
  const { data } = useWaStatus();
  if (!data || data.connected) return null;
  return (
    <Banner
      tone="warning"
      title="Provider not connected"
      className={className}
      action={
        <Link to="/settings" search={{ section: 'whatsapp' } as never} className="link whitespace-nowrap text-[13px]">
          Connect in Settings
        </Link>
      }
    >
      {data.configured
        ? `WhatsApp Cloud API is configured but not reachable${data.error ? `: ${data.error}` : '.'} Campaigns can be drafted and approved, but no message is sent until the connection works.`
        : 'WhatsApp provider is not connected, so campaigns can be drafted but not sent. Sending needs WhatsApp Cloud API credentials (phone number ID and access token) in Settings.'}
    </Banner>
  );
}

// ───────────────────────────────────────────── checks

export function CheckList({ checks, className }: { checks: Check[]; className?: string }) {
  return (
    <ul className={cn('flex flex-col gap-2.5', className)}>
      {checks.map((c) => (
        <li key={c.key} className="flex items-start gap-2.5 text-[13.5px]">
          {c.state === 'ok' ? (
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-green" aria-label="Passed" />
          ) : c.state === 'warn' ? (
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-[#C78A00]" aria-label="Warning" />
          ) : (
            <XCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-label="Blocking" />
          )}
          <span>
            <span className="font-semibold">{c.label}: </span>
            <span className={c.state === 'fail' ? 'text-danger' : 'text-text'}>{c.detail.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})/g, (m) => istDateTime(m))}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

// ───────────────────────────────────────────── phone-style message preview

/** Loads protected campaign media (bearer token) into an object URL for <img>/<video>. */
export function useAuthedMedia(path: string | null | undefined) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!path) {
      setUrl(null);
      return;
    }
    let revoked = false;
    let objectUrl: string | null = null;
    api<Response>(path.replace(/^\/api\/v1/, ''), { raw: true })
      .then((r) => r.blob())
      .then((b) => {
        if (revoked) return;
        objectUrl = URL.createObjectURL(b);
        setUrl(objectUrl);
      })
      .catch(() => setUrl(null));
    return () => {
      revoked = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path]);
  return url;
}

export function PhonePreview({
  body,
  buttons,
  headerType,
  mediaSrc,
  mediaName,
  footer,
  loading,
  className,
}: {
  body: string | null;
  buttons: TemplateButton[];
  headerType?: string | null;
  mediaSrc?: string | null;
  mediaName?: string | null;
  footer?: string | null;
  loading?: boolean;
  className?: string;
}) {
  const header = headerType && headerType !== 'TEXT' ? headerType : null;
  return (
    <div className={cn('mx-auto w-full max-w-[290px] rounded-[30px] border-[7px] border-[#1d1d1b] bg-[#1d1d1b] shadow-lg', className)} aria-label="Message preview">
      <div className="overflow-hidden rounded-[22px] bg-[#ece5dd]">
        <div className="bg-[#f0efea] px-3 py-2 text-center text-[11.5px] text-muted">Shramik Krishi Kendra · Business account</div>
        <div className="min-h-[260px] p-3">
          <div className="rounded-[10px] bg-white p-2 shadow-sm">
            {header && (
              <div className="mb-2 flex h-[120px] items-center justify-center overflow-hidden rounded-[8px] bg-green-tint text-green">
                {mediaSrc && header === 'IMAGE' ? (
                  <img src={mediaSrc} alt={mediaName ?? 'Header image'} className="h-full w-full object-cover" />
                ) : mediaSrc && header === 'VIDEO' ? (
                  <video src={mediaSrc} className="h-full w-full object-cover" muted />
                ) : (
                  <span className="flex flex-col items-center gap-1 text-[11.5px]">
                    {header === 'VIDEO' ? <Video className="size-6" /> : header === 'DOCUMENT' ? <FileText className="size-6" /> : <ImageIcon className="size-6" />}
                    {mediaName ?? `No ${header.toLowerCase()} uploaded`}
                  </span>
                )}
              </div>
            )}
            {loading ? (
              <div className="flex flex-col gap-1.5 py-1">
                <div className="skeleton h-3 w-full" />
                <div className="skeleton h-3 w-5/6" />
                <div className="skeleton h-3 w-2/3" />
              </div>
            ) : (
              <p className="whitespace-pre-wrap break-words text-[13px] leading-snug">{body ?? 'Choose a template to see the message.'}</p>
            )}
            {footer && <p className="mt-1.5 text-[11px] text-muted">{footer}</p>}
            <p className="mt-1 text-right text-[10.5px] text-muted">9:00 am</p>
            {buttons.length > 0 && (
              <div className="mt-1.5 flex flex-col divide-y divide-line border-t border-line">
                {buttons.map((b, i) => (
                  <span key={i} className="py-1.5 text-center text-[12.5px] font-medium text-[#1f6fb2]" title={b.resolvedUrl ?? b.url ?? undefined}>
                    {b.text}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ───────────────────────────────────────────── customer picker (opted-in test recipients, manual audience)

export interface CustomerHit {
  id: string;
  code: string;
  fullName: string;
  mobileDisplay: string | null;
  consentStatus?: string;
  state?: string | null;
}

export function CustomerPicker({ onPick, placeholder = 'Search customers by name or mobile', excludeIds = [], label }: { onPick: (c: CustomerHit) => void; placeholder?: string; excludeIds?: string[]; label: string }) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const hits = useQuery({
    queryKey: ['customer-pick', debounced],
    queryFn: () => api<Page<CustomerHit>>('/customers', { query: { q: debounced, pageSize: 8 } }),
    enabled: debounced.length >= 2,
  });
  const items = (hits.data?.items ?? []).filter((c) => !excludeIds.includes(c.id));
  return (
    <div className="relative">
      <SearchInput aria-label={label} placeholder={placeholder} value={q} onChange={(e) => setQ(e.target.value)} />
      {debounced.length >= 2 && (
        <div className="absolute left-0 right-0 top-full z-20 mt-1 max-h-64 overflow-y-auto rounded-[10px] border border-line bg-white shadow-lg">
          {hits.isLoading ? (
            <p className="px-3 py-2 text-[13px] text-muted">Searching…</p>
          ) : items.length === 0 ? (
            <p className="px-3 py-2 text-[13px] text-muted">No matching customers.</p>
          ) : (
            items.map((c) => (
              <button
                key={c.id}
                type="button"
                className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-[13px] hover:bg-canvas"
                onClick={() => {
                  onPick(c);
                  setQ('');
                  setDebounced('');
                }}
              >
                <span>
                  <span className="font-semibold">{c.fullName}</span>
                  <span className="ml-2 text-muted">{c.mobileDisplay ?? 'no mobile'}</span>
                </span>
                {c.consentStatus && <span className="text-[12px] text-muted">{c.consentStatus === 'OPTED_IN' ? 'Opted in' : c.consentStatus.replace(/_/g, ' ').toLowerCase()}</span>}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

// ───────────────────────────────────────────── export (recipients)

interface ExportJob {
  id: string;
  status: string;
  rowCount?: number | null;
  error?: string | null;
}

export function ExportRecipientsDialog({ open, onOpenChange, campaignId, total }: { open: boolean; onOpenChange: (v: boolean) => void; campaignId: string; total: number }) {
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
      setJob(await api<ExportJob>(`/campaigns/${campaignId}/export-recipients`, { body: { format } }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Export ${num(total)} recipients`}
      description="Exports contain personal data. The file link expires and this export is recorded in the audit log."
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
            <Button variant="success" onClick={() => downloadExport(job.id).catch((e) => toast.error(errorMessage(e)))}>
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
            <RadioCard name="recipients-format" value="XLSX" checked={format === 'XLSX'} onChange={() => setFormat('XLSX')} label="Excel (.xlsx)" />
            <RadioCard name="recipients-format" value="CSV" checked={format === 'CSV'} onChange={() => setFormat('CSV')} label="CSV" description="UTF-8, opens in any spreadsheet tool" />
          </fieldset>
        </div>
      ) : status === 'READY' ? (
        <Banner tone="success" title="Export ready">
          {poll.data?.rowCount != null ? `${num(poll.data.rowCount)} rows. ` : ''}It is also listed under Import / Export › Exports.
        </Banner>
      ) : status === 'FAILED' || status === 'EXPIRED' ? (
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

// ───────────────────────────────────────────── small layout helpers

export function SummaryRow({ label, value, tone, strong }: { label: ReactNode; value: ReactNode; tone?: 'minus' | 'green'; strong?: boolean }) {
  return (
    <div className={cn('flex items-center justify-between gap-3 border-b border-line py-2.5 text-[13.5px] last:border-0', strong && 'pt-3')}>
      <span className={strong ? 'font-semibold' : 'text-text'}>{label}</span>
      <span className={cn('tabular-nums font-semibold', tone === 'green' && 'text-[17px] text-green')}>{value}</span>
    </div>
  );
}

/** "Variable 1 is used as: …Sat Sri Akal {{1}} ji!…" */
export function placeholderContext(bodyText: string, index: number) {
  const token = new RegExp(`\\{\\{\\s*${index}\\s*\\}\\}`);
  const m = token.exec(bodyText);
  if (!m) return null;
  const start = Math.max(0, m.index - 28);
  const end = Math.min(bodyText.length, m.index + m[0].length + 28);
  return `${start > 0 ? '…' : ''}${bodyText.slice(start, end).replace(/\s+/g, ' ')}${end < bodyText.length ? '…' : ''}`;
}

export function audienceIsEmpty(a: Audience) {
  return a.listIds.length + a.segmentIds.length + a.customerIds.length + a.mobiles.length === 0 && !a.rules?.groups.some((g) => g.conditions.length);
}
