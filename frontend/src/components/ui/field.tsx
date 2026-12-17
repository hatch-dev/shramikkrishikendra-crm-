import { forwardRef, useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { AlertTriangle, ChevronDown, Search } from 'lucide-react';
import { cn } from '@/lib/utils';

const control =
  'w-full rounded-[var(--radius-control)] border border-line bg-white px-3 text-sm text-text placeholder:text-muted/80 transition-colors hover:border-[#cfcfca] focus:border-ink focus:outline-none focus:ring-2 focus:ring-ink/15 disabled:bg-grey-tint disabled:text-muted aria-[invalid=true]:border-danger';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...p }, ref) {
  return <input ref={ref} className={cn(control, 'h-9', className)} {...p} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...p }, ref) {
  return <textarea ref={ref} className={cn(control, 'min-h-20 py-2', className)} {...p} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, children, ...p }, ref) {
  return (
    <span className={cn('relative inline-flex w-full', className)}>
      <select ref={ref} className={cn(control, 'h-9 appearance-none pr-8')} {...p}>
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
    </span>
  );
});

export function SearchInput({ className, ...p }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <span className={cn('relative inline-flex w-full', className)}>
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
      <input type="search" className={cn(control, 'h-9 pl-9')} {...p} />
    </span>
  );
}

/** Label above the field, required marked with *, errors under the field with an icon (never colour alone). */
export function Field({
  label,
  required,
  helper,
  error,
  children,
  className,
  htmlFor,
}: {
  label?: ReactNode;
  required?: boolean;
  helper?: ReactNode;
  error?: string | null;
  children: ReactNode | ((id: string) => ReactNode);
  className?: string;
  htmlFor?: string;
}) {
  const auto = useId();
  const id = htmlFor ?? auto;
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      {label && (
        <label htmlFor={id} className="text-label font-semibold text-text">
          {label}
          {required && <span className="ml-0.5 text-danger">*</span>}
        </label>
      )}
      {typeof children === 'function' ? children(id) : children}
      {error ? (
        <p className="flex items-center gap-1.5 text-helper text-danger" role="alert">
          <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
          {error}
        </p>
      ) : helper ? (
        <p className="text-helper text-muted">{helper}</p>
      ) : null}
    </div>
  );
}

export function RadioCard({
  checked,
  onChange,
  label,
  description,
  name,
  value,
  disabled,
}: {
  checked: boolean;
  onChange: (v: string) => void;
  label: ReactNode;
  description?: ReactNode;
  name: string;
  value: string;
  disabled?: boolean;
}) {
  return (
    <label className={cn('flex cursor-pointer items-start gap-2.5 rounded-[var(--radius-control)] border p-3 transition-colors', checked ? 'border-green bg-green-tint/50' : 'border-line bg-white hover:bg-canvas', disabled && 'cursor-not-allowed opacity-60')}>
      <input type="radio" name={name} value={value} checked={checked} disabled={disabled} onChange={() => onChange(value)} className="mt-0.5 size-4 accent-[#007518]" />
      <span className="flex flex-col">
        <span className="text-sm font-semibold">{label}</span>
        {description && <span className="text-helper text-muted">{description}</span>}
      </span>
    </label>
  );
}
