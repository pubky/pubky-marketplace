'use client';
import { useTranslations } from 'next-intl';
import { Toast, ToastAction, ToastDescription, ToastProvider, ToastTitle, ToastViewport } from '@/atoms/Toast/Toast';
import { TOAST_ICONS, toastIconVariants } from '@/atoms/Toast/Toast.variants';
import { cn } from '@/libs/utils/utils';
import { useToastState } from './useToastState';

export function Toaster() {
  const ui = useTranslations('Toaster');
  const { toasts, dismiss } = useToastState();
  return (
    // The store owns auto-dismiss (see toast.store.ts); duration={Infinity} disarms
    // Radix's own 5s close timer so it can never race the store's.
    <ToastProvider duration={Infinity}>
      {toasts.map(({ id, title, description, action, dismissButton, variant, open }) => {
        const Icon = TOAST_ICONS[variant];
        const effectiveTitle = title ?? (variant === 'error' ? ui('error') : undefined);
        // Beside two buttons a phone leaves too little width for the text, so they go below it and
        // the text takes the height it needs.
        const hasTwoButtons = Boolean(action && dismissButton);

        return (
          <Toast
            key={id}
            variant={variant}
            data-cy="toast"
            className={cn(hasTwoButtons && 'max-sm:flex-wrap')}
            open={open}
            onOpenChange={(isOpen) => {
              if (!isOpen) dismiss(id);
            }}
          >
            <Icon className={toastIconVariants({ variant })} aria-hidden />
            <div
              className={cn(
                'flex max-h-32 min-w-0 flex-1 flex-col items-start justify-center-safe gap-0.5 overflow-y-auto overscroll-y-contain',
                hasTwoButtons && 'max-sm:max-h-none',
              )}
            >
              {effectiveTitle && <ToastTitle>{effectiveTitle}</ToastTitle>}
              {description && <ToastDescription>{description}</ToastDescription>}
            </div>
            <div
              className={cn(
                'flex shrink-0 items-center gap-2',
                hasTwoButtons && 'max-sm:basis-full max-sm:justify-end',
              )}
            >
              {action && (
                <ToastAction
                  altText={action.altText}
                  variant="muted"
                  onClick={() => {
                    dismiss(id);
                    action.onClick();
                  }}
                >
                  {action.label}
                </ToastAction>
              )}
              {dismissButton && (
                <ToastAction
                  altText={ui('ok')}
                  variant={variant === 'default' ? 'brand' : 'muted'}
                  onClick={() => dismiss(id)}
                >
                  {ui('ok')}
                </ToastAction>
              )}
            </div>
          </Toast>
        );
      })}
      <ToastViewport />
    </ToastProvider>
  );
}
