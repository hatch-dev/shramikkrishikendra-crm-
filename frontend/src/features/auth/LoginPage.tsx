import { useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { auth, useAuth } from '@/lib/auth';
import { ApiError } from '@/lib/api';
import { Banner, Button, Checkbox, Field, Input } from '@/components/ui';
import { AuthCard } from './AuthCard';

const schema = z.object({
  email: z.string().trim().min(1, 'Enter your email').email('Enter a valid email address'),
  password: z.string().min(1, 'Enter your password'),
  remember: z.boolean(),
});
type Form = z.infer<typeof schema>;

export function LoginPage() {
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { redirect?: string };
  const { endedMessage } = useAuth();
  const [error, setError] = useState<{ message: string; locked?: boolean } | null>(null);
  const { register, handleSubmit, setValue, watch, formState } = useForm<Form>({ resolver: zodResolver(schema), defaultValues: { email: '', password: '', remember: false } });

  const onSubmit = async (v: Form) => {
    setError(null);
    try {
      await auth.login(v.email, v.password, v.remember);
      const to = search.redirect && search.redirect.startsWith('/') && !search.redirect.startsWith('//') ? search.redirect : '/';
      await navigate({ to });
    } catch (e) {
      if (e instanceof ApiError) setError({ message: e.message, locked: e.code === 'ACCOUNT_LOCKED' || e.code === 'RATE_LIMITED' });
      else setError({ message: 'Could not reach the server. Check your connection and try again.' });
    }
  };

  return (
    <AuthCard title="Sign in to your account" subtitle="Use the email your administrator invited.">
      <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
        {endedMessage && !error && <Banner tone="info">{endedMessage}</Banner>}
        {error && (
          <Banner tone="danger" title={error.locked ? 'Account locked' : undefined}>
            {error.message}
          </Banner>
        )}
        <Field label="Email" error={formState.errors.email?.message}>
          {(id) => <Input id={id} type="email" autoComplete="username" autoFocus aria-invalid={!!formState.errors.email} {...register('email')} />}
        </Field>
        <Field label="Password" error={formState.errors.password?.message}>
          {(id) => <Input id={id} type="password" autoComplete="current-password" aria-invalid={!!formState.errors.password} {...register('password')} />}
        </Field>
        <Checkbox checked={watch('remember')} onCheckedChange={(v) => setValue('remember', v)} label="Keep me signed in on this device" />
        <Button type="submit" variant="primary" size="lg" loading={formState.isSubmitting} loadingText="Signing in…" className="mt-1 w-full">
          Continue
        </Button>
        <Link to="/forgot-password" className="link self-center text-[13.5px]">
          Forgot password?
        </Link>
      </form>
    </AuthCard>
  );
}
