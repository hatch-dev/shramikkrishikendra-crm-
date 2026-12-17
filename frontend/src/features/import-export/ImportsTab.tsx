import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Eye, ShieldCheck } from 'lucide-react';
import { api, downloadAuthed, type Page } from '@/lib/api';
import { P, useCan } from '@/lib/auth';
import { date, num } from '@/lib/format';
import { errorMessage } from '@/lib/utils';
import { Banner, Button, Card, CardBody, CardHeader, Dialog, EmptyState, ErrorState, Field, Input, LoadingRows, Pagination, Select, StatusBadge, Tooltip, toast } from '@/components/ui';
import type { ImportListItem } from './types';

interface ConsentPending {
  total: number;
  batches: { importId: string | null; batchNo: number | null; fileName: string; importedAt: string | null; unverified: number }[];
}

export function ImportsTab() {
  const can = useCan();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const list = useQuery({
    queryKey: ['imports', page, pageSize],
    queryFn: () => api<Page<ImportListItem>>('/imports', { query: { page, pageSize } }),
    placeholderData: keepPreviousData,
    refetchInterval: (q) => (q.state.data?.items.some((i) => i.status === 'QUEUED' || i.status === 'RUNNING') ? 3000 : false),
  });
  const d = list.data;

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader title="Excel / CSV imports" />
        <CardBody>
          {list.isError ? (
            <ErrorState error={list.error} onRetry={() => list.refetch()} />
          ) : !d ? (
            <LoadingRows rows={4} cols={7} />
          ) : d.items.length === 0 ? (
            <EmptyState
              title="No imports yet"
              action={
                <Button variant="primary" asChild>
                  <Link to="/import-export/import/new">New Excel / CSV import</Link>
                </Button>
              }
            >
              Upload a farmer register or Kisan Mela sheet. Existing records are never overwritten unless the matching and update rules allow it.
            </EmptyState>
          ) : (
            <>
              <div className="overflow-x-auto rounded-[10px] border border-line">
                <table className="w-full min-w-[820px] text-[13.5px]">
                  <thead className="bg-[#fafaf8]">
                    <tr className="border-b border-line">
                      <th className="th h-10 px-3 text-left">File</th>
                      <th className="th px-3 text-left">Uploaded by</th>
                      <th className="th px-3 text-left">Date</th>
                      <th className="th px-3 text-right">Rows</th>
                      <th className="th px-3 text-right">Created / updated</th>
                      <th className="th px-3 text-right">Failed</th>
                      <th className="th px-3 text-left">Status</th>
                      <th className="th px-3 text-right">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.items.map((j) => {
                      const started = !['UPLOADED', 'VALIDATED'].includes(j.status);
                      const failed = started ? j.failedCount : j.errorRows;
                      return (
                        <tr key={j.id} className="border-b border-line last:border-0">
                          <td className="max-w-72 px-3 py-2.5">
                            <Link to="/import-export/import/$importId" params={{ importId: j.id }} className="link block truncate">
                              {j.fileName}
                            </Link>
                            <div className="text-[12.5px] text-muted">Batch #{j.batchNo}</div>
                          </td>
                          <td className="px-3 py-2.5">{j.uploadedByName ?? '–'}</td>
                          <td className="whitespace-nowrap px-3 py-2.5">{date(j.createdAt)}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums">{num(j.totalRows)}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums">{started ? `${num(j.createdCount)} / ${num(j.updatedCount)}` : '–'}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums">{started || j.status === 'VALIDATED' ? num(failed) : '–'}</td>
                          <td className="px-3 py-2.5">
                            <StatusBadge status={j.status} label={j.status === 'UPLOADED' || j.status === 'VALIDATED' ? 'Not started' : undefined} />
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right">
                            {failed > 0 && (
                              <Tooltip content="Download error rows">
                                <Button size="icon-sm" variant="ghost" aria-label={`Download error rows for ${j.fileName}`} onClick={() => downloadAuthed(`/imports/${j.id}/error-file`, 'import_errors.csv').catch((e) => toast.error(errorMessage(e)))}>
                                  <Download />
                                </Button>
                              </Tooltip>
                            )}
                            <Tooltip content={started ? 'View progress and results' : 'Continue this import'}>
                              <Button size="icon-sm" variant="ghost" asChild>
                                <Link to="/import-export/import/$importId" params={{ importId: j.id }} aria-label={`Open ${j.fileName}`}>
                                  <Eye />
                                </Link>
                              </Button>
                            </Tooltip>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {d.total > 0 && <Pagination page={d.page} pageSize={d.pageSize} total={d.total} onPage={setPage} onPageSize={(n) => (setPageSize(n), setPage(1))} />}
            </>
          )}
        </CardBody>
      </Card>
      {can(P.CUSTOMERS_VIEW) && <ConsentPendingCard />}
    </div>
  );
}

const EVIDENCE_TYPES = ['Signed consent forms', 'Kisan Mela register', 'Shop counter register', 'Online form', 'Recorded phone consent', 'Other'];

function ConsentPendingCard() {
  const can = useCan();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['consent-pending'], queryFn: () => api<ConsentPending>('/imports/consent-pending') });
  const [target, setTarget] = useState<ConsentPending['batches'][number] | null>(null);
  const [type, setType] = useState(EVIDENCE_TYPES[0]!);
  const [ref, setRef] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const verify = useMutation({
    mutationFn: () => api<{ verified: number }>(`/imports/${target!.importId}/verify-consent`, { body: { evidenceType: type, evidenceReference: ref.trim() } }),
    onSuccess: (r) => {
      toast.success(`Consent verified for ${num(r.verified)} contact${r.verified === 1 ? '' : 's'}`);
      setTarget(null);
      void qc.invalidateQueries({ queryKey: ['consent-pending'] });
      void qc.invalidateQueries({ queryKey: ['customers'] });
    },
    onError: (e) => setErr(errorMessage(e)),
  });
  const d = q.data;
  const canVerify = can(P.CUSTOMERS_CONSENT);

  return (
    <Card>
      <CardHeader title="Consent waiting for verification" subtitle="Imported contacts start as Unverified and are excluded from campaigns until someone verifies consent with evidence." />
      <CardBody>
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !d ? (
          <LoadingRows rows={2} cols={4} />
        ) : d.total === 0 ? (
          <p className="text-[13.5px] text-muted">No imported contacts are waiting for consent verification.</p>
        ) : (
          <>
            <Banner tone="warning" className="mb-3">
              {num(d.total)} imported contact{d.total === 1 ? ' is' : 's are'} unverified and will not receive WhatsApp campaigns.
            </Banner>
            <div className="overflow-x-auto rounded-[10px] border border-line">
              <table className="w-full min-w-[560px] text-[13.5px]">
                <thead className="bg-[#fafaf8]">
                  <tr className="border-b border-line">
                    <th className="th h-10 px-3 text-left">Import batch</th>
                    <th className="th px-3 text-left">Imported</th>
                    <th className="th px-3 text-right">Unverified</th>
                    <th className="th px-3 text-right">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {d.batches.map((b) => (
                    <tr key={b.importId ?? 'none'} className="border-b border-line last:border-0">
                      <td className="px-3 py-2.5">
                        <div className="font-semibold">{b.fileName}</div>
                        {b.batchNo && <div className="text-[12.5px] text-muted">Batch #{b.batchNo}</div>}
                      </td>
                      <td className="px-3 py-2.5">{date(b.importedAt)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{num(b.unverified)}</td>
                      <td className="px-3 py-2.5 text-right">
                        {b.importId && (
                          <Button size="sm" onClick={() => (setTarget(b), setRef(''), setErr(null))} disabledReason={canVerify ? undefined : 'Your role cannot verify consent.'}>
                            <ShieldCheck />
                            Verify consent
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </CardBody>
      <Dialog
        open={Boolean(target)}
        onOpenChange={(v) => !v && !verify.isPending && setTarget(null)}
        title={`Verify consent for ${num(target?.unverified ?? 0)} contacts`}
        description={`Marks every unverified contact from ${target?.fileName ?? 'this batch'} as opted in. Only do this if you hold consent evidence for all of them. This is recorded in the audit log.`}
        footer={
          <>
            <Button onClick={() => setTarget(null)} disabled={verify.isPending}>
              Cancel
            </Button>
            <Button variant="success" loading={verify.isPending} disabled={!ref.trim()} onClick={() => verify.mutate()}>
              Mark as opted in
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {err && <Banner tone="danger">{err}</Banner>}
          <Field label="Evidence type" required>
            {(id) => (
              <Select id={id} value={type} onChange={(e) => setType(e.target.value)}>
                {EVIDENCE_TYPES.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Evidence reference" required helper="Where the evidence is kept, e.g. register number, file location or form IDs.">
            {(id) => <Input id={id} value={ref} maxLength={500} onChange={(e) => setRef(e.target.value)} placeholder="Kisan Mela Ludhiana register, pages 1–48" />}
          </Field>
        </div>
      </Dialog>
    </Card>
  );
}
