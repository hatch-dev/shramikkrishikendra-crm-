import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Tooltip } from './tooltip';

/**
 * One primary (orange, black text) action per screen area. Green confirms approvals and successes.
 * Red only for destructive actions behind a confirmation dialog. Disabled buttons explain why.
 */
export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--radius-control)] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-55 [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        primary: 'bg-brand text-text hover:bg-brand-hover',
        secondary: 'border border-line bg-white text-text hover:bg-canvas',
        success: 'bg-green text-white hover:bg-green-hover',
        danger: 'bg-danger text-white hover:bg-danger-hover',
        ghost: 'text-text hover:bg-grey-tint',
        link: 'text-ink hover:underline px-0 h-auto',
        dark: 'border border-white/30 bg-transparent text-white hover:bg-white/10',
      },
      size: {
        sm: 'h-8 px-3 text-[13px]',
        md: 'h-9 px-3.5 text-[13.5px]',
        lg: 'h-10 px-4 text-sm',
        icon: 'size-9',
        'icon-sm': 'size-8',
      },
    },
    defaultVariants: { variant: 'secondary', size: 'md' },
  },
);

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  loading?: boolean;
  loadingText?: string;
  /** Tooltip explaining why the button is disabled. */
  disabledReason?: string;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, asChild, loading, loadingText, disabledReason, children, disabled, type = 'button', ...props },
  ref,
) {
  const Comp = asChild ? Slot : 'button';
  const isDisabled = disabled || loading || Boolean(disabledReason);
  const btn = (
    <Comp ref={ref} type={asChild ? undefined : type} className={cn(buttonVariants({ variant, size }), className)} disabled={isDisabled} aria-busy={loading || undefined} {...props}>
      {loading ? (
        <>
          <Loader2 className="animate-spin" aria-hidden />
          {loadingText ?? children}
        </>
      ) : (
        children
      )}
    </Comp>
  );
  if (disabledReason) {
    return (
      <Tooltip content={disabledReason}>
        <span tabIndex={0} className="inline-flex">
          {btn}
        </span>
      </Tooltip>
    );
  }
  return btn;
});
