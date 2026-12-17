import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type Page } from '@/lib/api';
import { money, num } from '@/lib/format';
import { cn } from '@/lib/utils';
import { Button, Dialog, EmptyState, LoadingRows, SearchInput, StatusBadge } from '@/components/ui';
import type { OrderDetailData } from './types';

interface CustomerHit {
  id: string;
  code: string;
  fullName: string;
  mobileDisplay: string | null;
  email: string | null;
  city: string | null;
  district: string | null;
  state: string | null;
  orderCount: number;
  totalSpend: number;
  consentStatus: string;
  status: string;
}

function useDebounced<T>(v: T, ms = 300) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

/** Search CRM customers and link an unmatched WooCommerce order to one of them. */
export function LinkCustomerDialog({ open, onOpenChange, order, onLink, busy }: { open: boolean; onOpenChange: (v: boolean) => void; order: OrderDetailData; onLink: (customerId: string) => void; busy: boolean }) {
  const initial = order.billingPhone?.replace(/^\+91/, '') || order.billingEmail || order.billingName || '';
  const [term, setTerm] = useState(initial);
  const [picked, setPicked] = useState<string | null>(null);
  const q = useDebounced(term.trim());

  useEffect(() => {
    if (open) {
      setTerm(initial);
      setPicked(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const res = useQuery({
    queryKey: ['customer-search', q],
    queryFn: () => api<Page<CustomerHit>>('/customers', { query: { q, pageSize: 8, view: 'all' } }),
    enabled: open && q.length >= 2,
  });

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      title={`Link order #${order.number} to a customer`}
      description="The order stays in WooCommerce unchanged. Only the CRM link is saved, and it is recorded in the audit log."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" disabled={!picked} loading={busy} onClick={() => picked && onLink(picked)}>
            Link order
          </Button>
        </>
      }
    >
      <SearchInput autoFocus value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Search name, mobile, email or customer ID" aria-label="Search customers" />
      <div className="mt-3 max-h-80 overflow-y-auto rounded-[10px] border border-line" role="radiogroup" aria-label="Customers">
        {q.length < 2 ? (
          <p className="px-4 py-6 text-center text-[13px] text-muted">Type at least 2 characters to search.</p>
        ) : res.isLoading ? (
          <LoadingRows rows={3} cols={3} />
        ) : !res.data?.items.length ? (
          <EmptyState title="No customers match">Try the mobile number or another spelling, or create a customer from the order instead.</EmptyState>
        ) : (
          res.data.items.map((c) => (
            <button
              key={c.id}
              type="button"
              role="radio"
              aria-checked={picked === c.id}
              onClick={() => setPicked(c.id)}
              className={cn('flex w-full items-start justify-between gap-3 border-b border-line px-4 py-3 text-left last:border-b-0 hover:bg-canvas', picked === c.id && 'bg-brand-tint hover:bg-brand-tint')}
            >
              <span className="min-w-0">
                <span className="block font-semibold">
                  {c.fullName} <span className="font-normal text-muted">· {c.code}</span>
                </span>
                <span className="block truncate text-[12.5px] text-muted">{[c.mobileDisplay, c.email, [c.city ?? c.district, c.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}</span>
              </span>
              <span className="shrink-0 text-right text-[12.5px] text-muted">
                {c.status !== 'ACTIVE' ? <StatusBadge status={c.status} /> : `${num(c.orderCount)} orders · ${money(c.totalSpend)}`}
              </span>
            </button>
          ))
        )}
      </div>
    </Dialog>
  );
}
