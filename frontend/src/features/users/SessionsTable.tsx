import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { dateTime, ago } from '@/lib/format';
import { errorMessage } from '@/lib/utils';
import { Badge, Button, ConfirmDialog, EmptyState, ErrorState, LoadingRows, toast } from '@/components/ui';

export interface SessionRow {
  id: string;
  userName: string;
  device: string;
  userAgent: string | null;
  ip: string | null;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  current: boolean;
}

/**
 * Active sessions for one user (own sessions by default). Signing a session out revokes it at once:
 * the API rejects its access token on the next request and its refresh token can no longer rotate.
 */
export function SessionsTable({ userId }: { userId?: string }) {
  const qc = useQueryClient();
  const key = ['sessions', userId ?? 'me'];
  const q = useQuery({ queryKey: key, queryFn: () => api<SessionRow[]>('/users/sessions', { query: { userId } }) });
  const [target, setTarget] = useState<SessionRow | null>(null);
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/users/sessions/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Session signed out');
      qc.invalidateQueries({ queryKey: ['sessions'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (q.isLoading) return <LoadingRows rows={2} cols={4} />;
  const rows = q.data ?? [];
  if (!rows.length) return <EmptyState title="No active sessions">This user is not signed in anywhere.</EmptyState>;

  return (
    <>
      <div className="overflow-x-auto rounded-[10px] border border-line bg-white">
        <table className="w-full min-w-[640px] text-[13.5px]">
          <thead className="bg-[#fafaf8]">
            <tr className="border-b border-line">
              <th className="th h-10 px-3 text-left">Device</th>
              <th className="th px-3 text-left">Location (IP)</th>
              <th className="th px-3 text-left">Signed in</th>
              <th className="th px-3 text-left">Last active</th>
              <th className="th px-3 text-right">
                <span className="sr-only">Action</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.id} className="border-b border-line last:border-0">
                <td className="px-3 py-2.5">
                  {s.device}
                  {s.current && <span className="text-muted"> · this device</span>}
                </td>
                <td className="px-3 py-2.5">{s.ip ?? '–'}</td>
                <td className="px-3 py-2.5">{dateTime(s.createdAt)}</td>
                <td className="px-3 py-2.5 text-muted">{ago(s.lastUsedAt)}</td>
                <td className="px-3 py-2.5 text-right">
                  {s.current ? (
                    <Badge tone="green" dot={false}>
                      Current
                    </Badge>
                  ) : (
                    <Button size="sm" onClick={() => setTarget(s)}>
                      Sign out
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ConfirmDialog
        open={!!target}
        onOpenChange={(v) => !v && setTarget(null)}
        title={`Sign out ${target?.device ?? 'this session'}?`}
        description={`The session signed in ${dateTime(target?.createdAt)} ends at once. ${target?.userName ?? 'The user'} must sign in again on that device.`}
        confirmLabel="Sign out"
        onConfirm={async () => {
          if (target) await revoke.mutateAsync(target.id);
        }}
      />
    </>
  );
}
