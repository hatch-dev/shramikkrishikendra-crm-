import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { api, downloadExport, type Page } from '@/lib/api';
import { P, useCan } from '@/lib/auth';
import { dateTime, num } from '@/lib/format';
import { errorMessage } from '@/lib/utils';
import { Banner, Button, Card, CardBody, CardHeader, EmptyState, ErrorState, LoadingRows, Pagination, StatusBadge, toast } from '@/components/ui';
import type { ExportJob } from './types';

function expiresIn(v: string | null) {
  if (!v) return '';
  const ms = new Date(v).getTime() - Date.now();
  if (ms <= 0) return 'Expired';
  const h = Math.floor(ms / 3600000);
  if (h >= 1) return `Expires in ${h} h`;
  return `Expires in ${Math.max(1, Math.round(ms / 60000))} min`;
}

export function ExportsTab() {
  const can = useCan();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [busy, setBusy] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ['exports', page, pageSize],
    queryFn: () => api<Page<ExportJob>>('/exports', { query: { page, pageSize } }),
    enabled: can(P.DATA_EXPORT),
    placeholderData: keepPreviousData,
    refetchInterval: (q) => (q.state.data?.items.some((e) => e.status === 'QUEUED' || e.status === 'RUNNING') ? 3000 : 60_000),
  });
  const d = list.data;

  if (!can(P.DATA_EXPORT)) {
    return <Banner tone="info">Your role cannot export data, so there are no exports to show. Ask a Manager if you need a file.</Banner>;
  }

  const download = async (id: string) => {
    setBusy(id);
    try {
      await downloadExport(id);
    } catch (e) {
      toast.error(errorMessage(e));
      void list.refetch();
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card>
      <CardHeader title="Exports" subtitle="Every export is logged in the audit log. Files contain personal data: download links are signed and expire." />
      <CardBody>
        {list.isError ? (
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        ) : !d ? (
          <LoadingRows rows={4} cols={6} />
        ) : d.items.length === 0 ? (
          <EmptyState title="No exports yet">Export customers, orders, lists or reports from their pages. Files appear here when they are ready.</EmptyState>
        ) : (
          <>
            <div className="overflow-x-auto rounded-[10px] border border-line">
              <table className="w-full min-w-[760px] text-[13.5px]">
                <thead className="bg-[#fafaf8]">
                  <tr className="border-b border-line">
                    <th className="th h-10 px-3 text-left">Export</th>
                    <th className="th px-3 text-left">Requested by</th>
                    <th className="th px-3 text-right">Rows</th>
                    <th className="th px-3 text-left">Format</th>
                    <th className="th px-3 text-left">Status</th>
                    <th className="th px-3 text-right">Link</th>
                  </tr>
                </thead>
                <tbody>
                  {d.items.map((e) => (
                    <tr key={e.id} className="border-b border-line last:border-0">
                      <td className="max-w-80 px-3 py-2.5">
                        <div className="truncate" title={e.description}>
                          {e.description}
                        </div>
                        <div className="text-[12.5px] text-muted">{dateTime(e.createdAt, true)}</div>
                        {e.status === 'FAILED' && e.error && <div className="text-[12.5px] text-danger">{e.error}</div>}
                      </td>
                      <td className="px-3 py-2.5">{e.requestedBy ?? '–'}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{e.rowCount === null ? '–' : num(e.rowCount)}</td>
                      <td className="px-3 py-2.5">{e.format}</td>
                      <td className="px-3 py-2.5">
                        <StatusBadge status={e.status} />
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        {e.status === 'READY' ? (
                          <div className="inline-flex flex-col items-end gap-0.5">
                            <Button size="sm" loading={busy === e.id} onClick={() => download(e.id)}>
                              <Download />
                              Download
                            </Button>
                            <span className="text-[12px] text-muted">{expiresIn(e.expiresAt)}</span>
                          </div>
                        ) : (
                          <span className="text-muted">–</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {d.total > 0 && <Pagination page={d.page} pageSize={d.pageSize} total={d.total} onPage={setPage} onPageSize={(n) => (setPageSize(n), setPage(1))} />}
          </>
        )}
      </CardBody>
    </Card>
  );
}
