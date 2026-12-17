import type { ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Info, Search, XCircle } from 'lucide-react';
import { cn } from '@/lib/utils';

type Tone = 'info' | 'warning' | 'danger' | 'success';
const BANNER: Record<Tone, [string, ReactNode]> = {
  info: ['border-[#cfd9ee] bg-[#f1f5fd] text-[#1f3f7a]', <Info key="i" />],
  warning: ['border-[#f0dca2] bg-warn text-warn-ink', <AlertTriangle key="w" />],
  danger: ['border-[#f3c4bf] bg-danger-tint text-danger', <XCircle key="d" />],
  success: ['border-[#bcdcc2] bg-green-tint text-green', <CheckCircle2 key="s" />],
};

export function Banner({ tone = 'info', title, children, action, className }: { tone?: Tone; title?: ReactNode; children?: ReactNode; action?: ReactNode; className?: string }) {
  const [cls, icon] = BANNER[tone];
  return (
    <div role={tone === 'danger' ? 'alert' : 'status'} className={cn('flex flex-wrap items-start gap-3 rounded-[10px] border px-4 py-3 text-[13.5px] [&>svg]:mt-0.5 [&>svg]:size-[18px] [&>svg]:shrink-0', cls, className)}>
      {icon}
      <div className="min-w-0 flex-1">
        {title && <p className="font-semibold">{title}</p>}
        {children && <div className={cn(title && 'mt-0.5', 'text-text/85')}>{children}</div>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function EmptyState({ icon, title, children, action, className }: { icon?: ReactNode; title: ReactNode; children?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col items-center justify-center px-6 py-12 text-center', className)}>
      <span className="mb-3 flex size-11 items-center justify-center rounded-full bg-grey-tint text-muted [&_svg]:size-5">{icon ?? <Search />}</span>
      <p className="text-[15px] font-semibold">{title}</p>
      {children && <p className="mt-1 max-w-md text-[13.5px] text-muted">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('skeleton h-3', className)} />;
}

export function LoadingRows({ rows = 6, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <div className="flex flex-col gap-3 p-4" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }).map((_, r) => (
        <div key={r} className="flex gap-4">
          {Array.from({ length: cols }).map((__, c) => (
            <Skeleton key={c} className={cn('h-3.5 flex-1', c === 0 && 'max-w-24')} />
          ))}
        </div>
      ))}
      <span className="text-[12.5px] text-muted">Loading…</span>
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const msg = error instanceof Error ? error.message : 'Something went wrong.';
  return (
    <EmptyState icon={<XCircle />} title="Could not load this" action={onRetry && <button className="link text-sm" onClick={onRetry}>Try again</button>}>
      {msg}
    </EmptyState>
  );
}
