import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { api, ApiError } from '@/lib/api';
import { Banner, Button, Field, Input } from '@/components/ui';
import { AuthCard } from './AuthCard';

const schema = z.object({ email: z.string().trim().min(1, 'Enter your email').email('Enter a valid email address') });

export function ForgotPasswordPage() {
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { register, handleSubmit, formState } = useForm<{ email: string }>({ resolver: zodResolver(schema) });
  return (
    <AuthCard title="Reset your password" subtitle="We will email a link that works once and expires in 30 minutes.">
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={handleSubmit(async (v) => {
          setError(null);
          try {
            const r = await api<{ message: string }>('/auth/forgot-password', { body: v });
            setSent(r.message);
          } catch (e) {
            setError(e instanceof ApiError ? e.message : 'Could not reach the server. Try again.');
          }
        })}
      >
        {sent && <Banner tone="success">{sent}</Banner>}
        {error && <Banner tone="danger">{error}</Banner>}
        <Field label="Email" error={formState.errors.email?.message}>
          {(id) => <Input id={id} type="email" autoComplete="username" autoFocus aria-invalid={!!formState.errors.email} {...register('email')} />}
        </Field>
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={formState.isSubmitting} loadingText="Sending…">
          Send reset link
        </Button>
        <Link to="/login" className="link self-center text-[13.5px]">
          Back to sign in
        </Link>
      </form>
    </AuthCard>
  );
}
