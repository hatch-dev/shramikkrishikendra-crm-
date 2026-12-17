import { useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { Check, FileText, Pencil, Plus } from 'lucide-react';
import { api } from '@/lib/api';
import { useAuth, useCan, P } from '@/lib/auth';
import { dateTime, num } from '@/lib/format';
import { Badge, Banner, Button, Card, DataTable, ErrorState, LoadingRows, Menu, NameCell, PageHeader, Select, StatusBadge, Tabs, Tooltip } from '@/components/ui';
import { SessionsTable } from './SessionsTable';

interface UserRow {
  id: string;
  name: string;
  email: string;
  role: { key: string; name: string };
  twoFactorEnabled: boolean;
  status: 'ACTIVE' | 'INVITED' | 'DEACTIVATED';
  assignedCustomers: number;
  lastLoginAt: string | null;
  lockedUntil: string | null;
}

interface MatrixRow {
  permission: string;
  superAdmin: string;
  manager: string;
  marketing: string;
  sales: string;
  toConfirm?: string[];
}

interface RolesResponse {
  active: { key: string; name: string; permissions: string[]; editable: boolean; users: number }[];
  proposedMatrix: MatrixRow[];
  note: string;
}

type Tab = 'users' | 'roles' | 'sessions';

const LATER = 'Adding users and roles arrives in a later phase, after the client signs off the role matrix.';

export function UsersPage() {
  const search = useSearch({ strict: false }) as { tab?: Tab };
  const navigate = useNavigate();
  const tab: Tab = search.tab === 'roles' || search.tab === 'sessions' ? search.tab : 'users';
  const setTab = (t: Tab) => navigate({ to: '/users', search: (t === 'users' ? {} : { tab: t }) as never, replace: true });
  const can = useCan();
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<UserRow[]>('/users') });

  return (
    <div>
      <PageHeader
        title="Users and roles"
        subtitle="Who can sign in, what each role can do, and active sessions."
        actions={
          <>
            {can(P.AUDIT_VIEW) && (
              <Button asChild>
                <Link to="/users/audit">
                  <FileText />
                  Audit log
                </Link>
              </Button>
            )}
            <Button variant="primary" disabledReason={LATER}>
              <Plus />
              Invite user
            </Button>
          </>
        }
      />
      <Tabs<Tab>
        className="mb-5"
        value={tab}
        onChange={setTab}
        items={[
          { value: 'users', label: 'Users', count: users.data?.length ?? null },
          { value: 'roles', label: 'Roles and permissions' },
          { value: 'sessions', label: 'Sessions' },
        ]}
      />
      {tab === 'users' && <UsersTab q={users} />}
      {tab === 'roles' && <RolesTab />}
      {tab === 'sessions' && <SessionsTab users={users.data ?? []} />}
    </div>
  );
}

function UsersTab({ q }: { q: UseQueryResult<UserRow[]> }) {
  const columns: ColumnDef<UserRow, unknown>[] = [
    { id: 'user', header: 'User', cell: ({ row }) => <NameCell title={row.original.name} sub={row.original.email} /> },
    { id: 'role', header: 'Role', cell: ({ row }) => row.original.role.name },
    { id: '2fa', header: '2FA', cell: ({ row }) => <StatusBadge status={row.original.twoFactorEnabled ? 'ENABLED' : 'NOT_SET_UP'} /> },
    {
      id: 'status',
      header: 'Status',
      cell: ({ row }) =>
        row.original.lockedUntil ? (
          <Tooltip content={`Locked after repeated failed sign-ins until ${dateTime(row.original.lockedUntil)}`}>
            <span>
              <Badge tone="red">Locked</Badge>
            </span>
          </Tooltip>
        ) : (
          <StatusBadge status={row.original.status} />
        ),
    },
    {
      id: 'assigned',
      header: 'Assigned customers',
      meta: { align: 'right' },
      // Only Sales executives work from assigned customers; other roles see every customer.
      cell: ({ row }) => (/sales/.test(row.original.role.key) ? num(row.original.assignedCustomers) : '–'),
    },
    { id: 'last', header: 'Last sign-in', cell: ({ row }) => dateTime(row.original.lastLoginAt) },
    {
      id: 'actions',
      header: () => <span className="sr-only">Actions</span>,
      meta: { width: '52px', align: 'right' },
      cell: ({ row }) => (
        <Menu
          label={`Actions for ${row.original.name}`}
          items={[
            { label: 'Change role (later phase)', onSelect: () => {}, disabled: true },
            { label: 'Reset 2FA (later phase)', onSelect: () => {}, disabled: true },
            { label: 'Deactivate (later phase)', onSelect: () => {}, disabled: true, danger: true },
          ]}
        />
      ),
    },
  ];
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  return (
    <div className="flex flex-col gap-3">
      <DataTable data={q.data ?? []} columns={columns} loading={q.isLoading} getRowId={(r) => r.id} minWidth={820} />
      <p className="text-helper text-muted">This release has a single Super administrator. Inviting users, changing roles, resetting 2FA and deactivating users follow once the roles are signed off.</p>
    </div>
  );
}

const ROLE_COLS = [
  { key: 'superAdmin', label: 'Super administrator' },
  { key: 'manager', label: 'Manager' },
  { key: 'marketing', label: 'Marketing executive' },
  { key: 'sales', label: 'Sales executive' },
] as const;

function MatrixCell({ value, amber }: { value: string; amber: boolean }) {
  if (amber)
    return (
      <Badge tone="yellow" dot={false}>
        {value}
      </Badge>
    );
  if (value === 'Yes')
    return (
      <span className="inline-flex size-5 items-center justify-center rounded-full bg-green-tint text-green">
        <Check className="size-3.5" aria-hidden />
        <span className="sr-only">Yes</span>
      </span>
    );
  if (value === 'No')
    return (
      <span className="text-muted" aria-label="No">
        —
      </span>
    );
  return <span>{value}</span>;
}

function RolesTab() {
  const q = useQuery({ queryKey: ['users', 'roles'], queryFn: () => api<RolesResponse>('/users/roles') });
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <LoadingRows rows={8} cols={5} />;
  const d = q.data;
  return (
    <div className="flex flex-col gap-4">
      <Banner tone="info" title="Only the Super administrator role is active">
        {d.note}
      </Banner>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {d.active.map((r) => (
          <Card key={r.key} className="p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold">{r.name}</span>
              <StatusBadge status="ACTIVE" />
            </div>
            <p className="mt-1 text-helper text-muted">
              {r.users} {r.users === 1 ? 'user' : 'users'} · {r.permissions.length} permissions · {r.editable ? 'Editable' : 'Cannot be edited'}
            </p>
          </Card>
        ))}
      </div>
      <div>
        <h2 className="section-title">Roles and permissions</h2>
        <p className="mb-3 text-helper text-muted">Proposed from the scope document. Amber cells need client sign-off. Super administrator cannot be edited.</p>
        <div className="overflow-x-auto rounded-[10px] border border-line bg-white">
          <table className="w-full min-w-[760px] text-[13.5px]">
            <thead className="bg-[#fafaf8]">
              <tr className="border-b border-line">
                <th className="th h-10 px-3 text-left">Permission</th>
                {ROLE_COLS.map((c) => (
                  <th key={c.key} className="th px-3 text-center">
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {d.proposedMatrix.map((row) => (
                <tr key={row.permission} className="border-b border-line last:border-0">
                  <th scope="row" className="px-3 py-2.5 text-left font-semibold">
                    {row.permission}
                  </th>
                  {ROLE_COLS.map((c) => {
                    const v = row[c.key];
                    const amber = Boolean(row.toConfirm?.includes(c.key)) || /confirm|propose/i.test(v);
                    return (
                      <td key={c.key} className="px-3 py-2.5 text-center">
                        <MatrixCell value={v} amber={amber} />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {['Manager', 'Marketing executive', 'Sales executive'].map((r) => (
            <Button key={r} size="sm" disabledReason={LATER}>
              <Pencil />
              Edit {r} permissions
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}

function SessionsTab({ users }: { users: UserRow[] }) {
  const { user } = useAuth();
  const [userId, setUserId] = useState<string>(user?.id ?? '');
  const selected = users.find((u) => u.id === userId);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="section-title">Active sessions</h2>
          <p className="text-helper text-muted">{selected?.name ?? user?.name}. Refresh tokens rotate on every use; signing out revokes the session at once.</p>
        </div>
        {users.length > 1 && (
          <Select aria-label="User" value={userId} onChange={(e) => setUserId(e.target.value)} className="w-56">
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </Select>
        )}
      </div>
      <SessionsTable userId={userId && userId !== user?.id ? userId : undefined} />
    </div>
  );
}
