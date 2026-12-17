import * as D from '@radix-ui/react-dialog';
import { AlertTriangle, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { Button } from './button';

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  size = 'md',
  icon,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  icon?: 'danger' | 'warning';
}) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/40 data-[state=open]:animate-in" />
        <D.Content
          className={cn(
            'fixed left-1/2 top-1/2 z-50 flex max-h-[90vh] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[14px] bg-white shadow-2xl focus:outline-none',
            size === 'sm' ? 'max-w-md' : size === 'md' ? 'max-w-lg' : size === 'lg' ? 'max-w-2xl' : 'max-w-4xl',
          )}
        >
          <div className="flex items-start gap-3 px-6 pt-5">
            {icon && (
              <span className={cn('mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full', icon === 'danger' ? 'bg-danger-tint text-danger' : 'bg-warn text-warn-ink')}>
                <AlertTriangle className="size-[18px]" />
              </span>
            )}
            <div className="min-w-0 flex-1">
              <D.Title className="text-[17px] font-semibold leading-snug">{title}</D.Title>
              {description ? <D.Description className="mt-2 text-[13.5px] text-muted">{description}</D.Description> : <D.Description className="sr-only">{typeof title === 'string' ? title : 'Dialog'}</D.Description>}
            </div>
            <D.Close className="-mr-2 rounded-md p-1.5 text-muted hover:bg-canvas hover:text-text" aria-label="Close">
              <X className="size-4" />
            </D.Close>
          </div>
          {children && <div className="overflow-y-auto px-6 pb-2 pt-4">{children}</div>}
          {footer && <div className="mt-3 flex flex-wrap justify-end gap-2 border-t border-line px-6 py-4">{footer}</div>}
          {!footer && <div className="h-5" />}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

/** Confirmation dialog. Destructive actions are always confirmed. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  tone = 'danger',
  onConfirm,
  children,
  confirmDisabled,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary' | 'success';
  onConfirm: () => Promise<unknown> | void;
  children?: ReactNode;
  confirmDisabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => !busy && onOpenChange(v)}
      title={title}
      description={description}
      icon={tone === 'danger' ? 'danger' : undefined}
      size="sm"
      footer={
        <>
          <Button onClick={() => onOpenChange(false)} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button
            variant={tone}
            loading={busy}
            disabled={confirmDisabled}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
                onOpenChange(false);
              } catch {
                /* caller shows the error */
              } finally {
                setBusy(false);
              }
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children}
    </Dialog>
  );
}

/** Right-hand side panel (order detail, audit entry detail). */
export function SidePanel({ open, onOpenChange, title, children, footer, width = 'max-w-xl' }: { open: boolean; onOpenChange: (v: boolean) => void; title: ReactNode; children: ReactNode; footer?: ReactNode; width?: string }) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/30" />
        <D.Content className={cn('fixed inset-y-0 right-0 z-50 flex w-full flex-col bg-white shadow-2xl focus:outline-none', width)}>
          <div className="flex items-start justify-between gap-3 border-b border-line px-6 py-4">
            <D.Title className="text-[17px] font-semibold">{title}</D.Title>
            <D.Description className="sr-only">Details</D.Description>
            <D.Close className="-mr-2 rounded-md p-1.5 text-muted hover:bg-canvas hover:text-text" aria-label="Close">
              <X className="size-4" />
            </D.Close>
          </div>
          <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
          {footer && <div className="flex flex-wrap gap-2 border-t border-line px-6 py-4">{footer}</div>}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
