import { Link, Outlet, useNavigate, useRouterState } from '@tanstack/react-router';
import { useEffect, useState, type ReactNode } from 'react';
import { BarChart3, Bell, Filter, LayoutGrid, Leaf, List, LogOut, Menu as MenuIcon, MessageCircle, Package, ReceiptText, Settings, ShieldCheck, Upload, Users, X } from 'lucide-react';
import { auth, P, useAuth, useCan } from '@/lib/auth';
import { useApprovalCount } from '@/lib/queries';
import { initials } from '@/lib/format';
import { cn } from '@/lib/utils';
import { GlobalSearch } from './GlobalSearch';
import { SyncIndicator, SampleDataPill } from './SyncIndicator';

interface NavItem {
  to: string;
  label: string;
  icon: ReactNode;
  perm: string;
  badge?: 'approvals';
}

/** Navigation follows the scope document's list exactly, in its order. */
export const NAV: NavItem[] = [
  { to: '/', label: 'Dashboard', icon: <LayoutGrid />, perm: P.DASHBOARD_VIEW },
  { to: '/customers', label: 'Customers', icon: <Users />, perm: P.CUSTOMERS_VIEW },
  { to: '/orders', label: 'Orders', icon: <ReceiptText />, perm: P.ORDERS_VIEW },
  { to: '/products', label: 'Products', icon: <Package />, perm: P.PRODUCTS_VIEW },
  { to: '/segments', label: 'Segments', icon: <Filter />, perm: P.CUSTOMERS_VIEW },
  { to: '/lists', label: 'Lists', icon: <List />, perm: P.CUSTOMERS_VIEW },
  { to: '/campaigns', label: 'WhatsApp Campaigns', icon: <MessageCircle />, perm: P.CAMPAIGNS_PREPARE, badge: 'approvals' },
  { to: '/reports', label: 'Reports', icon: <BarChart3 />, perm: P.REPORTS_VIEW },
  { to: '/import-export', label: 'Import / Export', icon: <Upload />, perm: P.IMPORT_RUN },
  { to: '/users', label: 'Users', icon: <ShieldCheck />, perm: P.USERS_MANAGE },
  { to: '/settings', label: 'Settings & Integrations', icon: <Settings />, perm: P.SETTINGS_MANAGE },
];

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { user } = useAuth();
  const can = useCan();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const approvals = useApprovalCount(can(P.CAMPAIGNS_APPROVE));
  const navigate = useNavigate();
  return (
    <div className="flex h-full flex-col">
      <Link to="/" onClick={onNavigate} className="flex items-center gap-2.5 px-4 pb-4 pt-5">
        <span className="flex size-9 items-center justify-center rounded-[10px] bg-green text-white">
          <Leaf className="size-5" />
        </span>
        <span className="flex flex-col leading-tight">
          <span className="text-[15px] font-bold">Shramik CRM</span>
          <span className="text-[12px] text-muted">Krishi Kendra admin</span>
        </span>
      </Link>
      <nav aria-label="Main" className="flex-1 overflow-y-auto px-3">
        <ul className="flex flex-col gap-0.5">
          {NAV.filter((n) => can(n.perm)).map((n) => {
            const active = n.to === '/' ? path === '/' : path === n.to || path.startsWith(`${n.to}/`);
            const count = n.badge === 'approvals' ? (approvals.data?.count ?? 0) : 0;
            return (
              <li key={n.to}>
                <Link
                  to={n.to}
                  onClick={onNavigate}
                  aria-current={active ? 'page' : undefined}
                  className={cn('flex items-center gap-3 rounded-[var(--radius-control)] px-3 py-2 text-[13.5px] transition-colors [&_svg]:size-[18px] [&_svg]:shrink-0', active ? 'bg-brand-tint font-semibold text-text [&_svg]:text-ink' : 'text-text hover:bg-canvas [&_svg]:text-muted')}
                >
                  {n.icon}
                  <span className="flex-1 leading-tight">{n.label}</span>
                  {count > 0 && (
                    <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-brand px-1.5 text-[11px] font-bold text-text" aria-label={`${count} campaigns awaiting approval`}>
                      {count}
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="border-t border-line p-3">
        <Link to="/account" onClick={onNavigate} className="flex items-center gap-2.5 rounded-[var(--radius-control)] px-2 py-2 hover:bg-canvas">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-grey-tint text-[12px] font-bold">{initials(user?.name)}</span>
          <span className="flex min-w-0 flex-col leading-tight">
            <span className="truncate text-[13px] font-semibold">{user?.name}</span>
            <span className="truncate text-[12px] text-muted">{user?.role.name}</span>
          </span>
        </Link>
        <button
          type="button"
          onClick={async () => {
            await auth.logout();
            void navigate({ to: '/login' });
          }}
          className="mt-1 flex w-full items-center gap-3 rounded-[var(--radius-control)] px-3 py-2 text-[13.5px] text-muted hover:bg-canvas hover:text-text"
        >
          <LogOut className="size-[18px]" />
          Sign out
        </button>
      </div>
    </div>
  );
}

function ApprovalsBell() {
  const can = useCan();
  const approvals = useApprovalCount(can(P.CAMPAIGNS_APPROVE));
  const count = approvals.data?.count ?? 0;
  return (
    <Link to="/campaigns/approvals" aria-label={count ? `${count} campaigns awaiting approval` : 'Approvals'} className="relative flex size-9 items-center justify-center rounded-[var(--radius-control)] border border-line bg-white hover:bg-canvas">
      <Bell className="size-[18px]" />
      {count > 0 && <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 text-[10px] font-bold text-text">{count}</span>}
    </Link>
  );
}

export function AppShell() {
  const [open, setOpen] = useState(false);
  const path = useRouterState({ select: (s) => s.location.pathname });
  useEffect(() => setOpen(false), [path]);
  return (
    <div className="min-h-screen lg:pl-[232px]">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[232px] border-r border-line bg-white lg:block">
        <Sidebar />
      </aside>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-[260px] bg-white shadow-2xl">
            <button type="button" className="absolute right-2 top-3 rounded-md p-2 text-muted hover:bg-canvas" onClick={() => setOpen(false)} aria-label="Close menu">
              <X className="size-5" />
            </button>
            <Sidebar onNavigate={() => setOpen(false)} />
          </aside>
        </div>
      )}
      <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-line bg-white/95 px-4 backdrop-blur lg:px-6">
        <button type="button" className="rounded-md p-2 hover:bg-canvas lg:hidden" onClick={() => setOpen(true)} aria-label="Open menu">
          <MenuIcon className="size-5" />
        </button>
        <GlobalSearch />
        <div className="ml-auto flex items-center gap-3">
          <SampleDataPill />
          <SyncIndicator />
          <ApprovalsBell />
        </div>
      </header>
      <main className="mx-auto w-full max-w-[1320px] px-4 py-6 lg:px-6">
        <Outlet />
      </main>
    </div>
  );
}
