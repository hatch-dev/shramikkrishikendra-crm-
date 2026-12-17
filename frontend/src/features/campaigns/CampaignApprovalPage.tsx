import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check as CheckIcon, X } from 'lucide-react';
import { ApiError, api } from '@/lib/api';
import { num } from '@/lib/format';
import { cn, errorMessage } from '@/lib/utils';
import { Banner, Button, Card, CardBody, CardHeader, DefinitionList, Dialog, EmptyState, ErrorState, Field, Input, LoadingRows, PageHeader, RadioCard, Skeleton, StatusBadge, Textarea, toast } from '@/components/ui';
import { CheckList, PhonePreview, ProviderBanner, fromIstParts, istDateTime, toIstParts, todayIst, useAuthedMedia, useWaStatus, type CampaignDetail, type Check, type Preview } from './shared';

interface ApprovalItem {
  id: string;
  name: string;
  templateName: string | null;
  audienceLabel: string | null;
  eligible: number;
  sendMode: 'NOW' | 'SCHEDULED';
  scheduledAt: string | null;
  submittedAt: string | null;
  createdByName: string | null;
  checks: Check[];
  blocking: number;
  warnings: number;
}

export function CampaignApprovalPage() {
  const raw = useSearch({ strict: false }) as Record<string, unknown>;
  const selectedParam = raw.id != null && raw.id !== '' ? String(raw.id) : undefined;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const queue = useQuery({ queryKey: ['campaign-approvals'], queryFn: () => api<{ items: ApprovalItem[]; total: number }>('/campaigns/approvals') });
  const items = queue.data?.items ?? [];
  const selected = items.find((i) => i.id === selectedParam) ?? items[0] ?? null;
  const select = (id: string) => navigate({ to: '/campaigns/approvals', search: { id } as never, replace: true });

  const [approveOpen, setApproveOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [last, setLast] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['campaign-approvals'] });
    qc.invalidateQueries({ queryKey: ['approvals-count'] });
    qc.invalidateQueries({ queryKey: ['campaigns'] });
  };

  return (
    <div>
      <PageHeader crumbs={[{ label: 'WhatsApp campaigns', to: '/campaigns' }, { label: 'Approval' }]} title="Campaign approval" subtitle="Managers and Super administrators approve campaigns before anything is sent." />
      <ProviderBanner className="mb-4" />
      {last && (
        <Banner tone={last.tone} className="mb-4">
          {last.text}
        </Banner>
      )}
      {queue.isError ? (
        <Card>
          <ErrorState error={queue.error} onRetry={() => queue.refetch()} />
        </Card>
      ) : queue.isLoading ? (
        <Card>
          <CardBody>
            <LoadingRows rows={4} cols={3} />
          </CardBody>
        </Card>
      ) : !selected ? (
        <Card>
          <EmptyState
            icon={<CheckIcon />}
            title="No campaigns waiting"
            action={
              <Link to="/campaigns" className="link text-[13.5px]">
                Back to campaigns
              </Link>
            }
          >
            New submissions appear here and in the approvals bell at the top of every page.
          </EmptyState>
        </Card>
      ) : (
        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
          <Review item={selected} onApprove={() => setApproveOpen(true)} onReject={() => setRejectOpen(true)} />
          <Card>
            <CardHeader title="Awaiting approval" subtitle={`${num(items.length)} campaign${items.length === 1 ? '' : 's'}`} />
            <ul className="divide-y divide-line border-t border-line">
              {items.map((i) => (
                <li key={i.id}>
                  <button
                    type="button"
                    onClick={() => select(i.id)}
                    aria-current={i.id === selected.id ? 'true' : undefined}
                    className={cn('flex w-full items-start justify-between gap-3 px-4 py-3 text-left hover:bg-canvas', i.id === selected.id && 'bg-brand-tint/50')}
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-semibold">{i.name}</span>
                      <span className="text-[12.5px] text-muted">{num(i.eligible)} recipient{i.eligible === 1 ? '' : 's'}</span>
                      {i.blocking > 0 && <span className="block text-[12.5px] text-danger">{i.blocking} blocking check{i.blocking === 1 ? '' : 's'}</span>}
                    </span>
                    <span className="shrink-0 text-right text-[12.5px] text-muted">
                      <span className="block text-text">{i.createdByName ?? '–'}</span>
                      {istDateTime(i.submittedAt).replace(' IST', '')}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}

      {selected && (
        <ApproveDialog
          open={approveOpen}
          onOpenChange={setApproveOpen}
          item={selected}
          onDone={(c) => {
            refresh();
            setLast({ tone: 'success', text: c.status === 'SCHEDULED' ? `Approved. Scheduled for ${istDateTime(c.scheduledAt)}.` : `Approved. Dispatch is queued for “${c.name}”; follow progress on its results page.` });
            toast.success('Campaign approved');
          }}
        />
      )}
      {selected && (
        <RejectDialog
          open={rejectOpen}
          onOpenChange={setRejectOpen}
          item={selected}
          onDone={(c) => {
            refresh();
            setLast({ tone: 'success', text: `Rejected “${c.name}”. The creator sees your reason and can edit and resubmit.` });
            toast.success('Campaign rejected');
          }}
        />
      )}
    </div>
  );
}

function Review({ item, onApprove, onReject }: { item: ApprovalItem; onApprove: () => void; onReject: () => void }) {
  const detail = useQuery({ queryKey: ['campaign', item.id], queryFn: () => api<CampaignDetail>(`/campaigns/${item.id}`) });
  const preview = useQuery({ queryKey: ['campaign-preview', 'saved', item.id], queryFn: () => api<Preview>(`/campaigns/${item.id}/preview`) });
  const c = detail.data;
  const media = useAuthedMedia(c?.mediaUrl);
  const headerType = c?.template?.headerType && c.template.headerType !== 'TEXT' ? c.template.headerType : null;
  return (
    <Card>
      <CardHeader title={<span className="flex flex-wrap items-center gap-2">{item.name}<StatusBadge status="PENDING_APPROVAL" /></span>} />
      <CardBody>
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_290px]">
          <div className="flex flex-col gap-5">
            {detail.isLoading ? (
              <Skeleton className="h-40 w-full" />
            ) : detail.isError ? (
              <Banner tone="danger">{errorMessage(detail.error)}</Banner>
            ) : (
              <DefinitionList
                rows={[
                  ['Audience', item.audienceLabel ?? '–'],
                  ['Eligible recipients', <span className="font-semibold">{num(item.eligible)}</span>],
                  ['Template', c?.template ? `${c.template.name} · ${c.template.category.toLowerCase()} · ${c.template.language}` : (item.templateName ?? '–')],
                  ['Media', c?.headerMediaName ? `${headerType ? headerType.toLowerCase().replace(/^\w/, (x) => x.toUpperCase()) : 'File'}: ${c.headerMediaName}` : 'None'],
                  ['Schedule', item.sendMode === 'SCHEDULED' ? istDateTime(item.scheduledAt) : 'As soon as approved'],
                  ['Submitted by', `${item.createdByName ?? '–'} · ${istDateTime(item.submittedAt)}`],
                ]}
              />
            )}
            <div>
              <p className="mb-2 text-label font-semibold">Pre-send checks</p>
              <CheckList checks={item.checks} />
              {item.blocking > 0 && (
                <Banner tone="danger" className="mt-3">
                  This campaign cannot be approved until the blocking checks pass. Reject it with a reason so the creator can fix it.
                </Banner>
              )}
            </div>
          </div>
          <PhonePreview
            body={preview.data?.body ?? (preview.isError ? errorMessage(preview.error) : null)}
            buttons={preview.data?.buttons ?? []}
            headerType={headerType}
            mediaSrc={headerType === 'IMAGE' || headerType === 'VIDEO' ? media : null}
            mediaName={c?.headerMediaName}
            footer={preview.data?.footer}
            loading={preview.isLoading}
          />
        </div>
        <div className="mt-5 flex flex-wrap justify-end gap-2 border-t border-line pt-4">
          <Link to="/campaigns/$campaignId" params={{ campaignId: item.id }} className="link mr-auto self-center text-[13.5px]">
            Open campaign
          </Link>
          <Button variant="danger" onClick={onReject}>
            <X />
            Reject
          </Button>
          <Button variant="success" onClick={onApprove} disabledReason={item.blocking > 0 ? 'Blocking checks must pass first' : undefined}>
            <CheckIcon />
            {item.sendMode === 'SCHEDULED' ? 'Approve and schedule' : 'Approve and send'}
          </Button>
        </div>
      </CardBody>
    </Card>
  );
}

function ApproveDialog({ open, onOpenChange, item, onDone }: { open: boolean; onOpenChange: (v: boolean) => void; item: ApprovalItem; onDone: (c: CampaignDetail) => void }) {
  const wa = useWaStatus();
  const [when, setWhen] = useState<'keep' | 'now' | 'new'>('keep');
  const parts = toIstParts(item.scheduledAt);
  const [date, setDate] = useState(parts.date);
  const [time, setTime] = useState(parts.time || '09:00');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string[]>([]);
  useEffect(() => {
    if (open) {
      setWhen('keep');
      setNote('');
      setError([]);
    }
  }, [open]);
  const scheduledAt = when === 'keep' ? undefined : when === 'now' ? null : fromIstParts(date, time);
  const effective = when === 'keep' ? (item.sendMode === 'SCHEDULED' ? item.scheduledAt : null) : scheduledAt;
  const approve = useMutation({
    mutationFn: () => api<CampaignDetail>(`/campaigns/${item.id}/approve`, { body: { ...(scheduledAt !== undefined ? { scheduledAt } : {}), ...(note.trim() ? { note: note.trim() } : {}) } }),
    onSuccess: (c) => {
      onOpenChange(false);
      onDone(c);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'NOT_READY') setError(((e.data.problems as Check[] | undefined) ?? []).map((p) => `${p.label}: ${p.detail}`));
      else setError([errorMessage(e)]);
    },
  });
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => !approve.isPending && onOpenChange(v)}
      title={effective ? 'Approve and schedule?' : 'Approve and send?'}
      description={`${num(item.eligible)} marketing message${item.eligible === 1 ? '' : 's'} will be sent ${effective ? `on ${istDateTime(effective)}` : 'as soon as you approve'}. Provider charges apply per delivered message.`}
      footer={
        <>
          <Button onClick={() => onOpenChange(false)} disabled={approve.isPending}>
            Cancel
          </Button>
          <Button variant="success" loading={approve.isPending} onClick={() => approve.mutate()} disabled={when === 'new' && !scheduledAt}>
            Approve
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-label font-semibold">Send time</legend>
          <RadioCard name="approve-when" value="keep" checked={when === 'keep'} onChange={() => setWhen('keep')} label={item.sendMode === 'SCHEDULED' ? `As requested: ${istDateTime(item.scheduledAt)}` : 'As requested: as soon as approved'} />
          {item.sendMode === 'SCHEDULED' && <RadioCard name="approve-when" value="now" checked={when === 'now'} onChange={() => setWhen('now')} label="Send as soon as approved" />}
          <RadioCard name="approve-when" value="new" checked={when === 'new'} onChange={() => setWhen('new')} label="Reschedule" />
          {when === 'new' && (
            <div className="flex flex-wrap gap-3 pl-7">
              <Field label="Date">{(fid) => <Input id={fid} type="date" min={todayIst()} value={date} onChange={(e) => setDate(e.target.value)} className="w-44" />}</Field>
              <Field label="Time (IST)">{(fid) => <Input id={fid} type="time" value={time} onChange={(e) => setTime(e.target.value)} className="w-32" />}</Field>
            </div>
          )}
        </fieldset>
        <Field label="Note (optional)" helper="Recorded on the campaign timeline and in the audit log.">
          {(fid) => <Textarea id={fid} rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
        {wa.data && !wa.data.connected && <Banner tone="warning">WhatsApp is not connected. Approval is recorded, but dispatch will stop with “provider not connected” and nothing will be sent.</Banner>}
        {error.length > 0 && (
          <Banner tone="danger" title="Could not approve">
            <ul className="list-disc pl-4">
              {error.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          </Banner>
        )}
      </div>
    </Dialog>
  );
}

function RejectDialog({ open, onOpenChange, item, onDone }: { open: boolean; onOpenChange: (v: boolean) => void; item: ApprovalItem; onDone: (c: CampaignDetail) => void }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setReason('');
      setError(null);
    }
  }, [open]);
  const reject = useMutation({
    mutationFn: () => api<CampaignDetail>(`/campaigns/${item.id}/reject`, { body: { reason: reason.trim() } }),
    onSuccess: (c) => {
      onOpenChange(false);
      onDone(c);
    },
    onError: (e) => setError(e instanceof ApiError ? (e.fieldError('reason') ?? e.message) : errorMessage(e)),
  });
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => !reject.isPending && onOpenChange(v)}
      icon="danger"
      title="Reject campaign"
      description={`“${item.name}” goes back to its creator with your reason.`}
      footer={
        <>
          <Button onClick={() => onOpenChange(false)} disabled={reject.isPending}>
            Cancel
          </Button>
          <Button
            variant="danger"
            loading={reject.isPending}
            onClick={() => {
              if (!reason.trim()) return setError('Add a reason so the team knows what to fix.');
              reject.mutate();
            }}
          >
            Reject campaign
          </Button>
        </>
      }
    >
      <Field label="Reason for the marketing team" required error={error}>
        {(fid) => <Textarea id={fid} rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Offer end date missing. Add it to the image." aria-invalid={!!error} />}
      </Field>
    </Dialog>
  );
}
