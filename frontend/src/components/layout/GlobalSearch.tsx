import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { money } from '@/lib/format';
import { StatusBadge } from '@/components/ui';

interface SearchResult {
  customers: { id: string; code: string; fullName: string; mobileDisplay: string; district: string | null; state: string | null }[];
  orders: { id: string; number: string; customerName: string | null; total: number; status: string }[];
}

/** Global search by name, mobile, email or order number. */
export function GlobalSearch() {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const navigate = useNavigate();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => {
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  const { data, isFetching } = useQuery({ queryKey: ['search', debounced], queryFn: () => api<SearchResult>('/search', { query: { q: debounced } }), enabled: debounced.length >= 2 });
  const items = [
    ...(data?.customers ?? []).map((c) => ({ key: `c${c.id}`, go: () => navigate({ to: '/customers/$customerId', params: { customerId: c.id } }) })),
    ...(data?.orders ?? []).map((o) => ({ key: `o${o.id}`, go: () => navigate({ to: '/orders', search: { order: o.id } as never }) })),
  ];
  const pick = (i: number) => {
    items[i]?.go();
    setOpen(false);
    setQ('');
  };
  return (
    <div ref={box} className="relative w-full max-w-md">
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
      <input
        type="search"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
          setActive(0);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') setActive((a) => Math.min(items.length - 1, a + 1));
          else if (e.key === 'ArrowUp') setActive((a) => Math.max(0, a - 1));
          else if (e.key === 'Enter' && items.length) pick(active);
          else if (e.key === 'Escape') setOpen(false);
        }}
        placeholder="Search customers by name, mobile, email or order number"
        aria-label="Search customers by name, mobile, email or order number"
        className="h-9 w-full rounded-[var(--radius-control)] border border-line bg-white pl-9 pr-3 text-[13.5px] placeholder:text-muted/80 focus:border-ink focus:outline-none focus:ring-2 focus:ring-ink/15"
      />
      {open && debounced.length >= 2 && (
        <div className="absolute left-0 right-0 top-11 z-40 max-h-[70vh] overflow-y-auto rounded-[12px] border border-line bg-white p-1.5 shadow-xl" role="listbox">
          {isFetching && !data && <p className="px-3 py-3 text-[13px] text-muted">Searching…</p>}
          {data && items.length === 0 && <p className="px-3 py-3 text-[13px] text-muted">No customers or orders match “{debounced}”.</p>}
          {data && data.customers.length > 0 && <p className="th px-3 pb-1 pt-2">Customers</p>}
          {data?.customers.map((c, i) => (
            <button key={c.id} type="button" onMouseEnter={() => setActive(i)} onClick={() => pick(i)} className={`flex w-full flex-col rounded-md px-3 py-2 text-left ${active === i ? 'bg-canvas' : ''}`}>
              <span className="text-[13.5px] font-semibold">{c.fullName}</span>
              <span className="text-[12.5px] text-muted">
                {c.code} · {c.mobileDisplay}
                {c.district || c.state ? ` · ${[c.district, c.state].filter(Boolean).join(', ')}` : ''}
              </span>
            </button>
          ))}
          {data && data.orders.length > 0 && <p className="th px-3 pb-1 pt-2">Orders</p>}
          {data?.orders.map((o, j) => {
            const i = (data?.customers.length ?? 0) + j;
            return (
              <button key={o.id} type="button" onMouseEnter={() => setActive(i)} onClick={() => pick(i)} className={`flex w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left ${active === i ? 'bg-canvas' : ''}`}>
                <span className="flex flex-col">
                  <span className="text-[13.5px] font-semibold text-ink">#{o.number}</span>
                  <span className="text-[12.5px] text-muted">
                    {o.customerName ?? 'Guest'} · {money(o.total)}
                  </span>
                </span>
                <StatusBadge status={o.status} />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
