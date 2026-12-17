import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface TabItem<T extends string = string> {
  value: T;
  label: ReactNode;
  count?: number | string | null;
  disabled?: boolean;
}

/** Underline tabs / saved views (wireframe navigation pattern). */
export function Tabs<T extends string>({ items, value, onChange, className }: { items: TabItem<T>[]; value: T; onChange: (v: T) => void; className?: string }) {
  return (
    <div role="tablist" className={cn('flex gap-1 overflow-x-auto border-b border-line', className)}>
      {items.map((t) => {
        const active = t.value === value;
        return (
          <button
            key={t.value}
            role="tab"
            type="button"
            aria-selected={active}
            disabled={t.disabled}
            onClick={() => onChange(t.value)}
            className={cn(
              '-mb-px whitespace-nowrap border-b-2 px-2.5 pb-2.5 pt-1 text-[13.5px] transition-colors disabled:opacity-50',
              active ? 'border-brand font-semibold text-text' : 'border-transparent text-muted hover:text-text',
            )}
          >
            {t.label}
            {t.count !== undefined && t.count !== null && <span className={cn('ml-1.5', active ? 'text-text' : 'text-muted')}>{typeof t.count === 'number' ? t.count.toLocaleString('en-IN') : t.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** Segmented control (e.g. ALL (AND) / ANY (OR)). */
export function Segmented<T extends string>({ items, value, onChange, size = 'sm' }: { items: { value: T; label: ReactNode }[]; value: T; onChange: (v: T) => void; size?: 'sm' | 'md' }) {
  return (
    <div className="inline-flex rounded-[var(--radius-control)] border border-line bg-white p-0.5">
      {items.map((i) => (
        <button
          key={i.value}
          type="button"
          onClick={() => onChange(i.value)}
          aria-pressed={value === i.value}
          className={cn('rounded-[6px] px-2.5 font-semibold transition-colors', size === 'sm' ? 'h-6 text-[11.5px]' : 'h-8 text-[13px]', value === i.value ? 'bg-green text-white' : 'text-text hover:bg-canvas')}
        >
          {i.label}
        </button>
      ))}
    </div>
  );
}
