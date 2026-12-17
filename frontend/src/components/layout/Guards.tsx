import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { Lock } from 'lucide-react';
import { useCan } from '@/lib/auth';
import { Button, EmptyState } from '@/components/ui';

export function RequirePermission({ perm, children }: { perm: string; children: ReactNode }) {
  const can = useCan();
  if (!can(perm)) {
    return (
      <EmptyState icon={<Lock />} title="You don’t have access to this page" action={<Button asChild><Link to="/">Back to dashboard</Link></Button>}>
        Your role does not include this area. Ask a Super administrator if you need it.
      </EmptyState>
    );
  }
  return <>{children}</>;
}

export function NotFoundPage() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <EmptyState title="Page not found" action={<Button asChild variant="primary"><Link to="/">Go to dashboard</Link></Button>}>
        The page you opened does not exist or was moved.
      </EmptyState>
    </div>
  );
}
