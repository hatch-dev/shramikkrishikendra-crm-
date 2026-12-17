import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/utils';

export function Card({ className, ...p }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('card', className)} {...p} />;
}

export function CardHeader({ title, subtitle, action, className }: { title: ReactNode; subtitle?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-wrap items-start justify-between gap-3 px-5 pt-4', className)}>
      <div className="min-w-0">
        <h2 className="section-title">{title}</h2>
        {subtitle && <p className="mt-0.5 text-[13px] text-muted">{subtitle}</p>}
      </div>
      {action && <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div>}
    </div>
  );
}

export function CardBody({ className, ...p }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('px-5 pb-5 pt-4', className)} {...p} />;
}

export function KpiCard({ label, value, sub, subTone = 'muted', className }: { label: ReactNode; value: ReactNode; sub?: ReactNode; subTone?: 'muted' | 'green' | 'red'; className?: string }) {
  return (
    <div className={cn('card flex min-w-0 flex-col gap-1 px-4 py-3.5', className)}>
      <span className="text-[13px] text-muted">{label}</span>
      <span className="kpi-value truncate">{value}</span>
      {sub && <span className={cn('text-[12.5px]', subTone === 'green' ? 'text-green' : subTone === 'red' ? 'text-danger' : 'text-muted')}>{sub}</span>}
    </div>
  );
}

/** Label / value rows used on record pages (Identity, Location, …). */
export function DefinitionList({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[minmax(110px,40%)_1fr] gap-x-3 gap-y-2.5 text-[13.5px]">
      {rows.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className="min-w-0 break-words">{v ?? '–'}</dd>
        </div>
      ))}
    </dl>
  );
}
