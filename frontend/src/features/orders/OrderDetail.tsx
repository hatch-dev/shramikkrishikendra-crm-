import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, RefreshCw, X } from 'lucide-react';
import { ApiError, api } from '@/lib/api';
import { P, useCan } from '@/lib/auth';
import { useSyncStatus } from '@/lib/queries';
import { date, dateTime, money, num } from '@/lib/format';
import { cn, errorMessage } from '@/lib/utils';
import { Banner, Button, ConfirmDialog, ErrorState, LoadingRows, StatusBadge, toast } from '@/components/ui';
import { LinkCustomerDialog } from './LinkCustomerDialog';
import type { OrderDetailData } from './types';

function addressLines(a: Record<string, string | undefined>, stateName: string | null) {
  const name = [a.first_name, a.last_name].filter(Boolean).join(' ').trim();
  const street = [a.address_1, a.address_2].filter((s) => s && s.trim()).join(', ');
  const place = [a.city, [stateName ?? a.state, a.postcode].filter(Boolean).join(' ')].filter((s) => s && s.trim()).join(', ');
  return { name, lines: [a.company, street, place].filter((s): s is string => Boolean(s && s.trim())) };
}

export function orderQueryKey(id: string) {
  return ['order', id] as const;
}

/**
 * Read-only order detail, as in the wireframe's right-hand panel. Orders are managed in WooCommerce:
 * the CRM never edits them, it only links unmatched orders to customer profiles.
 */
export function OrderDetail({ id, onClose, framed = true }: { id: string; onClose: () => void; framed?: boolean }) {
  const can = useCan();
  const qc = useQueryClient();
  const sync = useSyncStatus();
  const q = useQuery({ queryKey: orderQueryKey(id), queryFn: () => api<OrderDetailData>(`/orders/${id}`) });
  const [linkOpen, setLinkOpen] = useState(false);
  const [dup, setDup] = useState<{ message: string; existing: { id: string; code: string; fullName: string } } | null>(null);

  const refresh = (o?: OrderDetailData) => {
    if (o) qc.setQueryData(orderQueryKey(id), o);
    void qc.invalidateQueries({ queryKey: ['orders'] });
    void qc.invalidateQueries({ queryKey: ['order-facets'] });
  };

  const resync = useMutation({
    mutationFn: () => api<{ order: OrderDetailData; status?: string }>(`/orders/${id}/resync`, { method: 'POST' }),
    onSuccess: (r) => {
      refresh(r.order);
      toast.success('Sync started for 1 order');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const link = useMutation({
    mutationFn: (customerId: string) => api<OrderDetailData>(`/orders/${id}/link`, { body: { customerId } }),
    onSuccess: (o) => {
      refresh(o);
      setLinkOpen(false);
      setDup(null);
      toast.success(`Order #${o.number} linked to ${o.customer?.fullName ?? 'customer'}`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const create = useMutation({
    mutationFn: () => api<{ customer: { id: string; code: string; fullName: string }; order: OrderDetailData }>(`/orders/${id}/create-customer`, { method: 'POST' }),
    onSuccess: (r) => {
      refresh(r.order);
      toast.success(`Customer ${r.customer.code} created and linked`);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'POSSIBLE_DUPLICATE' && e.data.existing) {
        setDup({ message: e.message, existing: e.data.existing as { id: string; code: string; fullName: string } });
      } else toast.error(errorMessage(e));
    },
  });

  const o = q.data;
  const canEditCustomers = can(P.CUSTOMERS_EDIT);
  const notConnected = sync.data?.configured === false;

  return (
    <div className={cn(framed && 'card', 'flex flex-col', !framed && '-mx-5 -mt-5')}>
      <div className="flex items-start justify-between gap-3 px-5 pt-5">
        <div>
          <h2 className="text-[17px] font-semibold">Order #{o?.number ?? '…'}</h2>
          <p className="text-[13px] text-muted">Read-only. Orders are managed in WooCommerce.</p>
        </div>
        {framed && (
          <button type="button" onClick={onClose} aria-label="Close order detail" className="rounded-[var(--radius-control)] border border-line p-1.5 text-muted hover:bg-canvas hover:text-text">
            <X className="size-4" />
          </button>
        )}
      </div>

      <div className="px-5 pb-5 pt-3">
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !o ? (
          <LoadingRows rows={6} cols={3} />
        ) : (
          <div className="flex flex-col gap-4">
            <div>
              <StatusBadge status={o.status} label={o.statusLabel} />
              <p className="mt-2 text-[13px] text-muted">
                Placed {dateTime(o.placedAt, true)} · WooCommerce ID {o.wooOrderId}
              </p>
            </div>

            {!o.customer && (
              <Banner tone="warning" title="Unmatched order">
                <p>This {o.isGuest ? 'guest ' : ''}order could not be matched to a customer automatically.</p>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <Button size="sm" variant="secondary" onClick={() => setLinkOpen(true)} disabledReason={canEditCustomers ? undefined : 'Your role cannot edit customers.'}>
                    Link to customer
                  </Button>
                  <Button size="sm" variant="ghost" loading={create.isPending} onClick={() => create.mutate()} disabledReason={canEditCustomers ? undefined : 'Your role cannot edit customers.'}>
                    Create customer
                  </Button>
                </div>
              </Banner>
            )}

            {Number(o.refundTotal) > 0 && (
              <Banner tone="success">
                Refunded {money(o.refundTotal)}
                {o.refunds.length ? ` on ${date(o.refunds[o.refunds.length - 1]!.refundedAt)}` : ''}. {o.salesTreatment.text}
              </Banner>
            )}

            <div className="overflow-x-auto rounded-[10px] border border-line">
              <table className="w-full text-[13px]">
                <thead className="bg-[#fafaf8]">
                  <tr className="border-b border-line">
                    <th className="th h-9 px-2.5 text-left">Product</th>
                    <th className="th px-2 text-right">Qty</th>
                    <th className="th px-2 text-right">Price</th>
                    <th className="th px-3 text-right">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {o.items.map((i) => (
                    <tr key={i.id} className="border-b border-line">
                      <td className="px-3 py-2.5 align-top">
                        <div className="font-semibold">{i.name}</div>
                        {i.variationLabel && <div className="text-[12.5px] text-muted">Variation: {i.variationLabel}</div>}
                        {i.sku && <div className="text-[12px] text-muted">SKU {i.sku}</div>}
                      </td>
                      <td className="px-2 py-2.5 text-right align-top tabular-nums">{num(i.quantity)}</td>
                      <td className="px-2 py-2.5 text-right align-top tabular-nums">{money(i.price)}</td>
                      <td className="px-3 py-2.5 text-right align-top tabular-nums">{money(i.total)}</td>
                    </tr>
                  ))}
                  <tr className="bg-[#fafaf8] font-semibold">
                    <td className="px-3 py-2.5">
                      Total
                      {Number(o.shippingTotal) > 0 ? ` incl. ${money(o.shippingTotal)} shipping` : ''}
                      {Number(o.discountTotal) > 0 ? <span className="block text-[12.5px] font-normal text-muted">Discount {money(o.discountTotal)}</span> : null}
                    </td>
                    <td className="px-2 py-2.5 text-right tabular-nums">{num(o.items.reduce((n, i) => n + i.quantity, 0))}</td>
                    <td />
                    <td className="px-3 py-2.5 text-right tabular-nums">{money(o.total)}</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <Section title="Billing">
              {(() => {
                const a = addressLines(o.billing ?? {}, o.billingState);
                return (
                  <>
                    <p>{a.name || o.billingName || '–'}</p>
                    {a.lines.map((l) => (
                      <p key={l}>{l}</p>
                    ))}
                    {o.billingPhoneDisplay && <p>{o.billingPhoneDisplay}</p>}
                    {o.billingEmail && <p>{o.billingEmail}</p>}
                  </>
                );
              })()}
            </Section>

            <Section title="Shipping">
              {o.shippingSameAsBilling ? (
                <p>Same as billing</p>
              ) : (
                (() => {
                  const a = addressLines(o.shipping ?? {}, null);
                  return (
                    <>
                      {a.name && <p>{a.name}</p>}
                      {a.lines.map((l) => (
                        <p key={l}>{l}</p>
                      ))}
                    </>
                  );
                })()
              )}
              <p>Payment: {o.paymentMethodTitle || 'Not recorded'}</p>
            </Section>

            {!(Number(o.refundTotal) > 0) && (
              <Section title="Sales reports">
                <p>{o.salesTreatment.text}</p>
              </Section>
            )}

            {o.refunds.length > 0 && (
              <Section title="Refunds">
                <ol className="list-decimal pl-5">
                  {o.refunds.map((r) => (
                    <li key={r.id}>
                      {date(r.refundedAt)} · {money(r.amount)}
                      {r.reason ? ` · ${r.reason}` : ''}
                    </li>
                  ))}
                </ol>
              </Section>
            )}

            <Section title="Status history">
              {o.statusHistory.length === 0 ? (
                <p>No status changes recorded yet.</p>
              ) : (
                <ol className="list-decimal pl-5">
                  {o.statusHistory.map((s, i) => (
                    <li key={i}>
                      {dateTime(s.at)} · {s.label}
                    </li>
                  ))}
                </ol>
              )}
            </Section>

            <div className="flex flex-col items-start gap-2">
              {o.customer && (
                <Button variant="secondary" size="sm" asChild>
                  <Link to="/customers/$customerId" params={{ customerId: o.customer.id }}>
                    Open customer
                  </Link>
                </Button>
              )}
              {o.wooAdminUrl ? (
                <Button variant="secondary" size="sm" asChild>
                  <a href={o.wooAdminUrl} target="_blank" rel="noopener noreferrer">
                    <ExternalLink />
                    View in WooCommerce
                  </a>
                </Button>
              ) : (
                <Button variant="secondary" size="sm" disabledReason="Add the store URL in Settings › WooCommerce to open orders there.">
                  <ExternalLink />
                  View in WooCommerce
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                loading={resync.isPending}
                loadingText="Re-syncing…"
                onClick={() => resync.mutate()}
                disabledReason={!can(P.SYNC_CONTROL) ? 'Your role cannot run WooCommerce syncs.' : notConnected ? 'Connect WooCommerce in Settings first.' : undefined}
              >
                <RefreshCw />
                Re-sync this order
              </Button>
              {o.syncedAt && <p className="text-[12.5px] text-muted">Last synced {dateTime(o.syncedAt, true)}</p>}
            </div>
          </div>
        )}
      </div>

      {o && (
        <LinkCustomerDialog
          open={linkOpen}
          onOpenChange={setLinkOpen}
          order={o}
          busy={link.isPending}
          onLink={(customerId) => link.mutate(customerId)}
        />
      )}

      <ConfirmDialog
        open={Boolean(dup)}
        onOpenChange={(v) => !v && setDup(null)}
        title="This customer may already exist"
        description={dup?.message}
        confirmLabel={dup ? `Link to ${dup.existing.fullName}` : 'Link'}
        tone="primary"
        onConfirm={() => (dup ? link.mutateAsync(dup.existing.id) : undefined)}
      >
        {dup && (
          <Link to="/customers/$customerId" params={{ customerId: dup.existing.id }} className="link text-[13.5px]">
            Open {dup.existing.code} {dup.existing.fullName}
          </Link>
        )}
      </ConfirmDialog>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="text-[13.5px]">
      <h3 className="mb-0.5 font-semibold">{title}</h3>
      <div className="text-text/85">{children}</div>
    </div>
  );
}
