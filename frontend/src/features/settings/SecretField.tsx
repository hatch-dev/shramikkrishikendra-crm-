import { useState } from 'react';
import { KeyRound } from 'lucide-react';
import { Button, ConfirmDialog, Field, Input } from '@/components/ui';
import { secretTail } from './api';

/**
 * A stored secret is never sent to the browser in full and never becomes a form default value.
 * The field shows whether it is saved, and offers Replace (new value goes out with Save) and Clear.
 * `replacement` undefined = keep the stored value.
 */
export function SecretField({
  label,
  required,
  helper,
  isSet,
  masked,
  replacement,
  onReplacementChange,
  onClear,
  error,
  disabled,
}: {
  label: string;
  required?: boolean;
  helper?: string;
  isSet: boolean;
  masked: string | null | undefined;
  replacement: string | undefined;
  onReplacementChange: (v: string | undefined) => void;
  onClear: () => Promise<unknown>;
  error?: string;
  disabled?: boolean;
}) {
  const [confirmClear, setConfirmClear] = useState(false);
  const tail = secretTail(masked);
  const replacing = replacement !== undefined;
  return (
    <Field label={label} required={required} helper={helper} error={error}>
      {(id) =>
        replacing ? (
          <div className="flex gap-2">
            <Input
              id={id}
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              autoFocus
              placeholder={isSet ? 'Enter the new value' : 'Paste the value'}
              value={replacement}
              aria-invalid={!!error}
              onChange={(e) => onReplacementChange(e.target.value)}
            />
            <Button type="button" variant="ghost" onClick={() => onReplacementChange(undefined)}>
              Cancel
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <div
              id={id}
              className="flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-1.5 text-[13.5px] leading-tight"
              aria-live="polite"
            >
              <KeyRound className="size-4 shrink-0 text-muted" aria-hidden />
              {isSet ? (
                <span className="min-w-0">
                  Saved
                  {tail ? (
                    <span className="text-muted">
                      {' '}
                      (ends <span className="whitespace-nowrap">••{tail})</span>
                    </span>
                  ) : null}
                </span>
              ) : (
                <span className="text-muted">Not set</span>
              )}
            </div>
            <Button type="button" size="sm" disabled={disabled} onClick={() => onReplacementChange('')}>
              {isSet ? 'Replace' : 'Add'}
            </Button>
            {isSet && (
              <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => setConfirmClear(true)}>
                Clear
              </Button>
            )}
            <ConfirmDialog
              open={confirmClear}
              onOpenChange={setConfirmClear}
              title={`Clear ${label.toLowerCase()}?`}
              description="The stored value is deleted. Features that need it stop working until a new value is saved."
              confirmLabel="Clear value"
              tone="danger"
              onConfirm={async () => {
                await onClear();
                setConfirmClear(false);
              }}
            />
          </div>
        )
      }
    </Field>
  );
}
