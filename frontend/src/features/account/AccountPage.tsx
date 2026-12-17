import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { api, ApiError, type SessionUser } from '@/lib/api';
import { useRules } from '@/lib/queries';
import { dateTime, initials } from '@/lib/format';
import { Banner, Button, Card, CardBody, CardHeader, DefinitionList, Field, Input, PageHeader, Skeleton, StatusBadge, toast } from '@/components/ui';
import { SessionsTable } from '@/features/users/SessionsTable';

type Me = SessionUser & { passwordChangedAt: string | null; createdAt: string };

export function AccountPage() {
  const me = useQuery({ queryKey: ['auth', 'me'], queryFn: () => api<Me>('/auth/me') });
  const u = me.data;
  const rules = useRules();
  const min = rules.data?.security.minPasswordLength ?? 12;
  return (
    <div>
      <PageHeader title="My account" subtitle="Your profile, password and the devices you are signed in on." />
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader title="Profile" />
          <CardBody>
            {!u ? (
              <div className="flex flex-col gap-3">
                <Skeleton className="h-10 w-48" />
                <Skeleton className="w-full" />
                <Skeleton className="w-2/3" />
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                <div className="flex items-center gap-3">
                  <span className="flex size-11 items-center justify-center rounded-full bg-green-tint text-[15px] font-bold text-green" aria-hidden>
                    {initials(u.name)}
                  </span>
                  <div>
                    <div className="font-semibold">{u.name}</div>
                    <div className="text-[13px] text-muted">{u.email}</div>
                  </div>
                </div>
                <DefinitionList
                  rows={[
                    ['Role', u.role.name],
                    ['Two-factor authentication', <StatusBadge key="2fa" status={u.twoFactorEnabled ? 'ENABLED' : 'NOT_SET_UP'} />],
                    ['Last sign-in', dateTime(u.lastLoginAt, true)],
                    ['Password last changed', u.passwordChangedAt ? dateTime(u.passwordChangedAt, true) : 'Not changed since the account was created'],
                    ['Account created', dateTime(u.createdAt, true)],
                  ]}
                />
                {!u.twoFactorEnabled && <p className="text-helper text-muted">Authenticator-app 2FA is prepared in the data model and switches on in a later phase.</p>}
              </div>
            )}
          </CardBody>
        </Card>
        <ChangePassword key={min} min={min} />
      </div>
      <Card className="mt-4">
        <CardHeader title="My sessions" subtitle="Refresh tokens rotate on every use; signing out revokes the session at once." />
        <CardBody>
          <SessionsTable />
        </CardBody>
      </Card>
    </div>
  );
}

/** Keyed on the minimum length so the validation schema follows the security setting once it loads. */
function ChangePassword({ min }: { min: number }) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const schema = z
    .object({
      currentPassword: z.string().min(1, 'Enter your current password'),
      newPassword: z.string().min(min, `Password must be at least ${min} characters`).max(256),
      confirm: z.string().min(1, 'Confirm the new password'),
    })
    .refine((v) => v.newPassword === v.confirm, { path: ['confirm'], message: 'Passwords do not match' })
    .refine((v) => v.newPassword !== v.currentPassword, { path: ['newPassword'], message: 'Choose a password different from the current one' });
  type Values = z.infer<typeof schema>;
  const { register, handleSubmit, formState, reset, setError: setFieldError } = useForm<Values>({ resolver: zodResolver(schema) });
  const e = formState.errors;

  return (
    <Card>
      <CardHeader title="Change password" subtitle={`At least ${min} characters. Avoid passwords you use elsewhere. Your other sessions are signed out.`} />
      <CardBody>
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={handleSubmit(async (v) => {
            setError(null);
            setDone(null);
            try {
              const r = await api<{ message: string }>('/auth/change-password', { body: { currentPassword: v.currentPassword, newPassword: v.newPassword } });
              reset();
              setDone(r.message);
              toast.success('Password changed');
              qc.invalidateQueries({ queryKey: ['sessions'] });
              qc.invalidateQueries({ queryKey: ['auth', 'me'] });
            } catch (err) {
              if (err instanceof ApiError && err.code === 'INVALID_CREDENTIALS') setFieldError('currentPassword', { message: err.message });
              else if (err instanceof ApiError && err.code === 'WEAK_PASSWORD') setFieldError('newPassword', { message: err.message });
              else setError(err instanceof ApiError ? err.message : 'Could not reach the server. Try again.');
            }
          })}
        >
          {error && <Banner tone="danger">{error}</Banner>}
          {done && <Banner tone="success">{done}</Banner>}
          <Field label="Current password" required error={e.currentPassword?.message}>
            {(id) => <Input id={id} type="password" autoComplete="current-password" aria-invalid={!!e.currentPassword} {...register('currentPassword')} />}
          </Field>
          <Field label="New password" required error={e.newPassword?.message} helper={`At least ${min} characters`}>
            {(id) => <Input id={id} type="password" autoComplete="new-password" aria-invalid={!!e.newPassword} {...register('newPassword')} />}
          </Field>
          <Field label="Confirm new password" required error={e.confirm?.message}>
            {(id) => <Input id={id} type="password" autoComplete="new-password" aria-invalid={!!e.confirm} {...register('confirm')} />}
          </Field>
          <div>
            <Button type="submit" variant="primary" loading={formState.isSubmitting} loadingText="Updating…">
              Update password
            </Button>
          </div>
        </form>
      </CardBody>
    </Card>
  );
}
