import { useState } from 'react';
import { Link, useSearch } from '@tanstack/react-router';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { api, ApiError } from '@/lib/api';
import { Banner, Button, Field, Input } from '@/components/ui';
import { AuthCard } from './AuthCard';

const schema = z
  .object({
    password: z.string().min(12, 'Password must be at least 12 characters').max(256),
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, { path: ['confirm'], message: 'Passwords do not match' });

export function ResetPasswordPage() {
  const { token } = useSearch({ strict: false }) as { token?: string };
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { register, handleSubmit, formState } = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema) });

  if (!token) {
    return (
      <AuthCard title="Reset link missing">
        <Banner tone="danger">This page needs the link from your reset email. Request a new one.</Banner>
        <Link to="/forgot-password" className="link mt-4 block text-center text-[13.5px]">
          Request a new link
        </Link>
      </AuthCard>
    );
  }
  return (
    <AuthCard title="Choose a new password" subtitle="At least 12 characters. Avoid passwords you use elsewhere.">
      {done ? (
        <div className="flex flex-col gap-4">
          <Banner tone="success">Password updated. Sign in with your new password.</Banner>
          <Button asChild variant="primary" size="lg">
            <Link to="/login">Go to sign in</Link>
          </Button>
        </div>
      ) : (
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={handleSubmit(async (v) => {
            setError(null);
            try {
              await api('/auth/reset-password', { body: { token, password: v.password } });
              setDone(true);
            } catch (e) {
              setError(e instanceof ApiError ? e.message : 'Could not reach the server. Try again.');
            }
          })}
        >
          {error && <Banner tone="danger">{error}</Banner>}
          <Field label="New password" error={formState.errors.password?.message}>
            {(id) => <Input id={id} type="password" autoComplete="new-password" aria-invalid={!!formState.errors.password} {...register('password')} />}
          </Field>
          <Field label="Confirm new password" error={formState.errors.confirm?.message}>
            {(id) => <Input id={id} type="password" autoComplete="new-password" aria-invalid={!!formState.errors.confirm} {...register('confirm')} />}
          </Field>
          <Button type="submit" variant="primary" size="lg" className="w-full" loading={formState.isSubmitting} loadingText="Updating…">
            Update password
          </Button>
        </form>
      )}
    </AuthCard>
  );
}
