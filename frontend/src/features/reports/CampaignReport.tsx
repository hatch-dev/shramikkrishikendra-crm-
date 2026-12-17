import { useMemo } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { date, num, pct } from '@/lib/format';
import { BarList, CHART, Card, CardBody, CardHeader, EChart, EmptyState, ErrorState, KpiCard, LoadingRows, Skeleton, StatusBadge } from '@/components/ui';
import { ExportButtons, ReportTable, SectionHeading, filterQuery, type ReportFilters } from './shared';

interface CampaignReportData {
  kpis: { campaigns: number; audience: number; delivered: number; read: number; failed: number; rejected: number; deliveryRate: number | null; readRate: number | null };
  delivery: { id: string; name: string; status: string; sentOn: string | null; audience: number; submitted: number; delivered: number; deliveredPct: number | null; read: number; readPct: number | null; failed: number; rejected: number }[];
  failureReasons: { reason: string; count: number }[];
  activity: { date: string; delivered: number }[];
  note: string;
}

const rate = (v: number | null | undefined, base: number) => (v === null || v === undefined || !base ? '–' : pct(v));

export function CampaignReport({ filters }: { filters: ReportFilters }) {
  const q = useQuery({ queryKey: ['reports', 'campaigns', filters], queryFn: () => api<CampaignReportData>('/reports/campaigns', { query: filterQuery(filters) }) });
  const d = q.data;

  const option = useMemo(() => {
    const rows = d?.activity ?? [];
    return {
      grid: { left: 48, right: 12, top: 16, bottom: 28 },
      tooltip: { trigger: 'axis', formatter: (p: { dataIndex: number }[]) => `<b>${date(rows[p[0]!.dataIndex]!.date)}</b><br/>${num(rows[p[0]!.dataIndex]!.delivered)} delivered` },
      xAxis: {
        type: 'category',
        data: rows.map((r) => {
          const [, m, day] = r.date.split('-');
          return `${Number(day)} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1]}`;
        }),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: CHART.line } },
      },
      yAxis: { type: 'value', minInterval: 1, splitLine: { lineStyle: { color: CHART.line } } },
      series: [{ type: 'line', smooth: false, symbol: 'none', lineStyle: { color: CHART.green, width: 2 }, areaStyle: { color: 'rgba(0,117,24,0.08)' }, data: rows.map((r) => r.delivered) }],
    };
  }, [d]);

  return (
    <section aria-labelledby="campaign-reports">
      <SectionHeading title="Campaign reports" subtitle="Audience counts, delivery performance, failures and activity by date." />
      {q.isError ? (
        <Card>
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            {!d ? (
              Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="card flex flex-col gap-3 p-4">
                  <Skeleton className="w-24" />
                  <Skeleton className="h-6 w-20" />
                </div>
              ))
            ) : (
              <>
                <KpiCard label="Campaigns" value={num(d.kpis.campaigns)} sub={`${num(d.kpis.audience)} recipients`} />
                <KpiCard label="Delivery rate" value={rate(d.kpis.deliveryRate, d.kpis.audience)} sub={d.kpis.audience ? `${num(d.kpis.delivered)} delivered` : 'No messages in period'} />
                <KpiCard label="Read rate" value={rate(d.kpis.readRate, d.kpis.audience)} sub={d.kpis.audience ? `${num(d.kpis.read)} read` : 'No messages in period'} />
                <KpiCard label="Failed or rejected" value={num(d.kpis.failed + d.kpis.rejected)} subTone={d.kpis.failed + d.kpis.rejected ? 'red' : 'muted'} sub={d.kpis.failed + d.kpis.rejected ? 'See failure reasons' : 'None'} />
              </>
            )}
          </div>

          <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1.85fr)_minmax(0,1fr)]">
            <Card className="min-w-0">
              <CardHeader title="Delivery performance by campaign" action={<ExportButtons report="campaigns.delivery" filters={filters} />} />
              <CardBody>
                {!d ? (
                  <LoadingRows rows={4} cols={6} />
                ) : d.delivery.length === 0 ? (
                  <EmptyState title="No campaigns in this date range">Campaign delivery appears here after a campaign is sent.</EmptyState>
                ) : (
                  <ReportTable
                    rows={d.delivery}
                    rowKey={(r) => r.id}
                    minWidth={640}
                    cols={[
                      {
                        header: 'Campaign',
                        cell: (r) => (
                          <div>
                            <Link to="/campaigns/$campaignId" params={{ campaignId: r.id }} className="link">
                              {r.name}
                            </Link>
                            <div className="mt-0.5">
                              <StatusBadge status={r.status} />
                            </div>
                          </div>
                        ),
                      },
                      { header: 'Sent on', cell: (r) => date(r.sentOn) },
                      { header: 'Audience', align: 'right', cell: (r) => num(r.audience) },
                      { header: 'Delivered', align: 'right', cell: (r) => rate(r.deliveredPct, r.audience) },
                      { header: 'Read', align: 'right', cell: (r) => rate(r.readPct, r.audience) },
                      { header: 'Failed', align: 'right', cell: (r) => num(r.failed + r.rejected) },
                    ]}
                  />
                )}
              </CardBody>
            </Card>
            <Card className="min-w-0 self-start">
              <CardHeader title="Failure reasons" action={<ExportButtons report="campaigns.failures" filters={filters} />} />
              <CardBody>
                {!d ? <LoadingRows rows={4} cols={2} /> : d.failureReasons.length === 0 ? <p className="text-[13.5px] text-muted">No failed or rejected messages in this period.</p> : <BarList color={CHART.orange} rows={d.failureReasons.map((r) => ({ label: r.reason, value: r.count }))} />}
              </CardBody>
            </Card>
          </div>

          <Card className="mt-4">
            <CardHeader title="Activity by date" subtitle="Messages delivered per day" action={<ExportButtons report="campaigns.activity" filters={filters} />} />
            <CardBody className="pt-2">
              {!d ? <Skeleton className="h-[240px] w-full" /> : d.activity.every((a) => !a.delivered) ? <EmptyState title="No deliveries recorded in this period">Delivery receipts come from the WhatsApp Cloud API once campaigns are sent.</EmptyState> : <EChart option={option} height={240} ariaLabel="Messages delivered per day" />}
              {d && <p className="mt-2 text-[12.5px] text-muted">{d.note}</p>}
            </CardBody>
          </Card>
        </>
      )}
    </section>
  );
}
