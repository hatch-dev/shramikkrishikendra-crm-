import { useMemo, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { api } from '@/lib/api';
import { useAuth, useCan, P } from '@/lib/auth';
import { useSyncStatus } from '@/lib/queries';
import { ago, date, isoDay, money, moneyShort, num, pct } from '@/lib/format';
import { errorMessage } from '@/lib/utils';
import { Banner, BarList, Button, Card, CardBody, CardHeader, CHART, EChart, EmptyState, ErrorState, KpiCard, LoadingRows, PageHeader, Select, Skeleton, StatusBadge, toast } from '@/components/ui';

export interface DashboardData {
  kpis: {
    totalCustomers: number;
    newInPeriod: number;
    repeatCustomers: number;
    repeatPct: number;
    inactiveCustomers: number;
    inactiveDays: number;
    orders: number;
    ordersPrevious: number;
    ordersChangePct: number | null;
    salesValue: number;
    deliveryRate: number | null;
    delivered: number;
    submitted: number;
  };
  trend: { label: string; month?: string; sales: number; orders: number }[];
  bySource: { source: string; label: string; count: number }[];
  lifecycle: { new: number; active: number; repeat: number; inactive: number };
  recentOrders: { id: string; number: string; customerId: string | null; customerName: string | null; isGuest: boolean; placedAt: string; state: string | null; total: number; status: string }[];
  byState: { label: string; count: number; other?: boolean }[];
  campaignActivity: {
    submitted: number;
    delivered: number;
    read: number;
    failed: number;
    rejected: number;
    campaigns: { id: string; name: string; status: string; audience: number | null; delivered: number | null; read: number | null }[];
  };
  topProducts: { productId: string | null; name: string; variations: number; category: string | null; units: number; sales: number }[];
  sampleData?: boolean;
}

const RANGES = [
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
  { value: '365', label: 'Last 12 months' },
  { value: 'fy', label: 'This financial year' },
  { value: 'custom', label: 'Custom range' },
];

function rangeDates(r: string, custom: { from: string; to: string }) {
  const to = new Date();
  if (r === 'custom') return { from: custom.from, to: custom.to };
  if (r === 'fy') {
    const y = to.getMonth() >= 3 ? to.getFullYear() : to.getFullYear() - 1;
    return { from: `${y}-04-01`, to: isoDay(to) };
  }
  const from = new Date(to.getTime() - (Number(r) - 1) * 86400000);
  return { from: isoDay(from), to: isoDay(to) };
}

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export function DashboardPage() {
  const { user } = useAuth();
  const can = useCan();
  const navigate = useNavigate();
  const [range, setRange] = useState('30');
  const [custom, setCustom] = useState({ from: isoDay(new Date(Date.now() - 29 * 86400000)), to: isoDay(new Date()) });
  const [source, setSource] = useState('');
  const [measure, setMeasure] = useState<'sales' | 'orders'>('sales');
  const { from, to } = rangeDates(range, custom);
  const q = useQuery({ queryKey: ['dashboard', from, to, source], queryFn: () => api<DashboardData>('/dashboard', { query: { from, to, source } }) });
  const sync = useSyncStatus();
  const exportAll = useMutation({
    mutationFn: () => api<{ message: string }>('/reports/export', { body: { report: 'all', filters: { from, to, source: source || undefined }, format: 'XLSX' } }),
    onSuccess: (r) => toast.success(r.message ?? 'Export started. Download it from Import / Export › Exports.'),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const d = q.data;

  const trendOption = useMemo(() => {
    const rows = d?.trend ?? [];
    const values = rows.map((r) => (measure === 'sales' ? r.sales : r.orders));
    return {
      grid: { left: 52, right: 12, top: 16, bottom: 28 },
      tooltip: {
        trigger: 'axis',
        formatter: (p: { dataIndex: number }[]) => {
          const r = rows[p[0]!.dataIndex]!;
          return `<b>${r.label}</b><br/>Sales ${money(r.sales)}<br/>${num(r.orders)} orders`;
        },
      },
      xAxis: { type: 'category', data: rows.map((r) => r.label), axisTick: { show: false }, axisLine: { lineStyle: { color: CHART.line } } },
      yAxis: {
        type: 'value',
        splitLine: { lineStyle: { color: CHART.line } },
        axisLabel: { formatter: (v: number) => (measure === 'sales' ? `₹${Math.round(v / 1e5)}L` : num(v)) },
      },
      series: [
        {
          type: 'bar',
          barMaxWidth: 26,
          data: values.map((v, i) => ({ value: v, itemStyle: { color: i === values.length - 1 ? CHART.orange : CHART.green, borderRadius: [3, 3, 0, 0] } })),
        },
      ],
    };
  }, [d, measure]);

  const s = sync.data as Record<string, any> | undefined;
  const syncDelayed = s?.configured && s?.healthy === false;

  return (
    <div>
      <PageHeader title="Dashboard" subtitle={`${greeting()}, ${user?.name.split(' ')[0] ?? ''}. Here is how customers, orders and campaigns moved in the selected period.`} />
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <Select aria-label="Date range" value={range} onChange={(e) => setRange(e.target.value)} className="w-44">
          {RANGES.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </Select>
        {range === 'custom' ? (
          <span className="flex items-center gap-1.5">
            <input type="date" aria-label="From date" value={custom.from} max={custom.to} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} className="h-9 rounded-[var(--radius-control)] border border-line bg-white px-2 text-[13px]" />
            <span className="text-muted">–</span>
            <input type="date" aria-label="To date" value={custom.to} min={custom.from} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} className="h-9 rounded-[var(--radius-control)] border border-line bg-white px-2 text-[13px]" />
          </span>
        ) : (
          <span className="text-[13px] text-muted">
            {date(from).slice(0, 6)} – {date(to)}
          </span>
        )}
        <Select aria-label="Customer source" value={source} onChange={(e) => setSource(e.target.value)} className="w-48">
          <option value="">All sources</option>
          <option value="WOO_REGISTERED">WooCommerce registered</option>
          <option value="WOO_GUEST">WooCommerce guest</option>
          <option value="EXCEL_IMPORT">Excel import</option>
          <option value="MANUAL">Manual entry</option>
        </Select>
        <Button onClick={() => exportAll.mutate()} loading={exportAll.isPending} disabledReason={can(P.DATA_EXPORT) ? undefined : 'Your role cannot export data. Ask a Manager.'}>
          <Download />
          Export
        </Button>
      </div>

      {syncDelayed && (
        <Banner tone="warning" title="Sync delayed" className="mb-5" action={<Link to="/import-export" className="link text-[13px]">View sync log</Link>}>
          WooCommerce has not sent events {s?.lastWebhook?.at || s?.lastWebhookAt ? `since ${ago(s?.lastWebhook?.at ?? s?.lastWebhookAt)}` : 'recently'}. Figures may be out of date.
        </Banner>
      )}

      {q.isError ? (
        <Card>
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            {!d
              ? Array.from({ length: 6 }).map((_, i) => (
                  <div key={i} className="card flex flex-col gap-3 p-4">
                    <Skeleton className="w-20" />
                    <Skeleton className="h-6 w-24" />
                    <Skeleton className="w-16" />
                  </div>
                ))
              : [
                  <KpiCard key="c" label="Total customers" value={num(d.kpis.totalCustomers)} sub={`+${num(d.kpis.newInPeriod)} new in period`} subTone="green" />,
                  <KpiCard key="r" label="Repeat customers" value={num(d.kpis.repeatCustomers)} sub={`${pct(d.kpis.repeatPct, 0)} of customers`} />,
                  <KpiCard key="i" label={`Inactive (no order ${d.kpis.inactiveDays} days)`} value={num(d.kpis.inactiveCustomers)} sub="Threshold set in Settings" />,
                  <KpiCard
                    key="o"
                    label="Orders"
                    value={num(d.kpis.orders)}
                    sub={d.kpis.ordersChangePct === null ? 'No orders in previous period' : `${d.kpis.ordersChangePct >= 0 ? '+' : ''}${pct(d.kpis.ordersChangePct, 0)} vs previous period`}
                    subTone={d.kpis.ordersChangePct === null ? 'muted' : d.kpis.ordersChangePct >= 0 ? 'green' : 'red'}
                  />,
                  <KpiCard key="s" label="Sales value" value={moneyShort(d.kpis.salesValue)} sub="Agreed sales statuses, net of refunds" />,
                  <KpiCard
                    key="d"
                    label="Campaign delivery rate"
                    value={d.kpis.deliveryRate === null ? '–' : pct(d.kpis.deliveryRate)}
                    sub={d.kpis.submitted ? `${num(d.kpis.delivered)} of ${num(d.kpis.submitted)} delivered` : 'No messages sent in period'}
                  />,
                ]}
          </div>

          <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
            <Card>
              <CardHeader
                title="Sales and orders trend"
                subtitle="Purchase trend by month"
                action={
                  <Select aria-label="Measure" value={measure} onChange={(e) => setMeasure(e.target.value as 'sales' | 'orders')} className="w-36">
                    <option value="sales">Sales value</option>
                    <option value="orders">Orders</option>
                  </Select>
                }
              />
              <CardBody className="pt-2">
                {!d ? <Skeleton className="h-[240px] w-full" /> : d.trend.every((t) => !t.orders) ? <EmptyState title="No orders in this date range">Pick a wider range, or check the WooCommerce sync status.</EmptyState> : <EChart option={trendOption} height={240} ariaLabel="Sales and orders by month" />}
                <p className="mt-2 text-[12.5px] text-muted">{measure === 'sales' ? '₹ lakh per month.' : 'Orders per month.'} Hover a bar for value and order count. Orange marks the latest month.</p>
              </CardBody>
            </Card>
            <Card>
              <CardHeader title="Customers by source" action={<Link to="/customers" className="link text-[13px]">View customers</Link>} />
              <CardBody>
                {!d ? (
                  <LoadingRows rows={4} cols={2} />
                ) : (
                  <>
                    <BarList rows={d.bySource.map((r) => ({ label: r.label, value: r.count, onClick: () => navigate({ to: '/customers', search: { source: r.source } as never }) }))} />
                    <div className="mt-4 flex flex-wrap gap-2">
                      <StatusBadge status="NEW" label={`New ${num(d.lifecycle.new)}`} />
                      <StatusBadge status="ACTIVE" label={`Active ${num(d.lifecycle.active)}`} />
                      <StatusBadge status="REPEAT" label={`Repeat ${num(d.lifecycle.repeat)}`} />
                      <StatusBadge status="INACTIVE" label={`Inactive ${num(d.lifecycle.inactive)}`} />
                    </div>
                  </>
                )}
              </CardBody>
            </Card>
          </div>

          <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
            <Card>
              <CardHeader title="Recent WooCommerce orders" action={<Link to="/orders" className="link text-[13px]">All orders</Link>} />
              <CardBody>
                {!d ? (
                  <LoadingRows rows={5} cols={5} />
                ) : d.recentOrders.length === 0 ? (
                  <EmptyState title="No orders yet">Orders appear here once WooCommerce is connected and syncing.</EmptyState>
                ) : (
                  <div className="overflow-x-auto rounded-[10px] border border-line">
                    <table className="w-full min-w-[560px] text-[13.5px]">
                      <thead className="bg-[#fafaf8]">
                        <tr className="border-b border-line">
                          <th className="th h-9 px-3 text-left">Order</th>
                          <th className="th px-3 text-left">Customer</th>
                          <th className="th px-3 text-left">State</th>
                          <th className="th px-3 text-right">Total</th>
                          <th className="th px-3 text-left">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {d.recentOrders.map((o) => (
                          <tr key={o.id} className="border-b border-line last:border-0">
                            <td className="px-3 py-2.5">
                              <Link to="/orders" search={{ order: o.id } as never} className="link">
                                #{o.number}
                              </Link>
                            </td>
                            <td className="px-3 py-2.5">
                              <div className="font-semibold">{o.customerName ?? 'Guest'}</div>
                              <div className="text-[12.5px] text-muted">
                                {ago(o.placedAt)}
                                {o.isGuest ? ' · guest' : ''}
                              </div>
                            </td>
                            <td className="px-3 py-2.5">{o.state ?? '–'}</td>
                            <td className="px-3 py-2.5 text-right tabular-nums">{money(o.total)}</td>
                            <td className="px-3 py-2.5">
                              <StatusBadge status={o.status} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardBody>
            </Card>
            <Card>
              <CardHeader title="Customers by state" action={<Link to="/reports" className="link text-[13px]">State report</Link>} />
              <CardBody>{!d ? <LoadingRows rows={7} cols={2} /> : d.byState.length === 0 ? <EmptyState title="No customers yet" /> : <BarList rows={d.byState.map((r) => ({ label: r.label, value: r.count }))} />}</CardBody>
            </Card>
          </div>

          <div className="mt-4 grid gap-4 xl:grid-cols-2">
            <Card>
              <CardHeader title="WhatsApp campaign activity" subtitle="Delivery summary for the selected date range" action={<Link to="/campaigns" className="link text-[13px]">All campaigns</Link>} />
              <CardBody>
                {!d ? (
                  <LoadingRows rows={4} cols={4} />
                ) : (
                  <>
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                      {(
                        [
                          ['Submitted', d.campaignActivity.submitted],
                          ['Delivered', d.campaignActivity.delivered],
                          ['Read', d.campaignActivity.read],
                          ['Failed', d.campaignActivity.failed],
                          ['Rejected', d.campaignActivity.rejected],
                        ] as const
                      ).map(([l, v]) => (
                        <div key={l} className="rounded-[10px] border border-line px-3 py-2.5">
                          <div className="text-[12.5px] text-muted">{l}</div>
                          <div className="text-[20px] font-bold tabular-nums">{num(v)}</div>
                        </div>
                      ))}
                    </div>
                    {d.campaignActivity.campaigns.length === 0 ? (
                      <EmptyState title="No campaigns yet">Create your first campaign from a saved list or segment.</EmptyState>
                    ) : (
                      <div className="mt-4 overflow-x-auto rounded-[10px] border border-line">
                        <table className="w-full min-w-[520px] text-[13.5px]">
                          <thead className="bg-[#fafaf8]">
                            <tr className="border-b border-line">
                              <th className="th h-9 px-3 text-left">Campaign</th>
                              <th className="th px-3 text-left">Status</th>
                              <th className="th px-3 text-right">Audience</th>
                              <th className="th px-3 text-right">Delivered</th>
                              <th className="th px-3 text-right">Read</th>
                            </tr>
                          </thead>
                          <tbody>
                            {d.campaignActivity.campaigns.map((c) => (
                              <tr key={c.id} className="border-b border-line last:border-0">
                                <td className="max-w-56 px-3 py-2.5">
                                  <Link to="/campaigns/$campaignId" params={{ campaignId: c.id }} className="link">
                                    {c.name}
                                  </Link>
                                </td>
                                <td className="px-3 py-2.5">
                                  <StatusBadge status={c.status} />
                                </td>
                                <td className="px-3 py-2.5 text-right tabular-nums">{c.audience === null ? '–' : num(c.audience)}</td>
                                <td className="px-3 py-2.5 text-right tabular-nums">{c.delivered ? num(c.delivered) : '–'}</td>
                                <td className="px-3 py-2.5 text-right tabular-nums">{c.read ? num(c.read) : '–'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </>
                )}
              </CardBody>
            </Card>
            <Card>
              <CardHeader title="Top products" action={<Link to="/products" className="link text-[13px]">All products</Link>} />
              <CardBody>
                {!d ? (
                  <LoadingRows rows={5} cols={4} />
                ) : d.topProducts.length === 0 ? (
                  <EmptyState title="No product sales in this range" />
                ) : (
                  <div className="overflow-x-auto rounded-[10px] border border-line">
                    <table className="w-full min-w-[480px] text-[13.5px]">
                      <thead className="bg-[#fafaf8]">
                        <tr className="border-b border-line">
                          <th className="th h-9 px-3 text-left">Product</th>
                          <th className="th px-3 text-left">Category</th>
                          <th className="th px-3 text-right">Units</th>
                          <th className="th px-3 text-right">Sales</th>
                        </tr>
                      </thead>
                      <tbody>
                        {d.topProducts.map((p) => (
                          <tr key={p.name} className="border-b border-line last:border-0">
                            <td className="px-3 py-2.5">
                              <div className="font-semibold">{p.name}</div>
                              <div className="text-[12.5px] text-muted">
                                {p.variations} variation{p.variations === 1 ? '' : 's'}
                              </div>
                            </td>
                            <td className="px-3 py-2.5">{p.category ?? '–'}</td>
                            <td className="px-3 py-2.5 text-right tabular-nums">{num(p.units)}</td>
                            <td className="px-3 py-2.5 text-right tabular-nums">{moneyShort(p.sales)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardBody>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
