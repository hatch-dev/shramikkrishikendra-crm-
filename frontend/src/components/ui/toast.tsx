import { Toaster as Sonner, toast as sonner } from 'sonner';

export function Toaster() {
  return (
    <Sonner
      position="bottom-right"
      toastOptions={{
        classNames: {
          toast: 'rounded-[10px] border border-line bg-white text-text text-[13.5px] shadow-lg',
          success: '[&_[data-icon]]:text-green',
          error: '[&_[data-icon]]:text-danger',
        },
      }}
    />
  );
}

export const toast = {
  success: (m: string) => sonner.success(m),
  error: (m: string) => sonner.error(m),
  info: (m: string) => sonner(m),
};
