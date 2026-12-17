import * as C from '@radix-ui/react-checkbox';
import { Check, Minus } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export function Checkbox({
  checked,
  onCheckedChange,
  label,
  description,
  disabled,
  className,
  'aria-label': ariaLabel,
}: {
  checked: boolean | 'indeterminate';
  onCheckedChange: (v: boolean) => void;
  label?: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  className?: string;
  'aria-label'?: string;
}) {
  const box = (
    <C.Root
      checked={checked}
      disabled={disabled}
      aria-label={ariaLabel}
      onCheckedChange={(v) => onCheckedChange(v === true)}
      className="flex size-[18px] shrink-0 items-center justify-center rounded-[4px] border border-[#bdbdb7] bg-white data-[state=checked]:border-green data-[state=checked]:bg-green data-[state=indeterminate]:border-green data-[state=indeterminate]:bg-green disabled:opacity-50"
    >
      <C.Indicator className="text-white">{checked === 'indeterminate' ? <Minus className="size-3.5" strokeWidth={3} /> : <Check className="size-3.5" strokeWidth={3} />}</C.Indicator>
    </C.Root>
  );
  if (!label) return box;
  return (
    <label className={cn('flex cursor-pointer items-start gap-2.5', disabled && 'cursor-not-allowed opacity-60', className)}>
      <span className="pt-0.5">{box}</span>
      <span className="flex flex-col">
        <span className="text-sm font-medium">{label}</span>
        {description && <span className="text-helper text-muted">{description}</span>}
      </span>
    </label>
  );
}
