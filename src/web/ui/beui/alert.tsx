import { AlertCircle, CheckCircle2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './lib.js';

const VARIANTS = {
  success: ['bg-success/10 text-success-text', CheckCircle2],
  danger: ['bg-danger/10 text-danger-text', AlertCircle],
} as const;

/** `role` is given only for news, never for text that is always there. */
export function Alert({
  variant,
  role,
  children,
}: {
  variant: keyof typeof VARIANTS;
  role?: 'alert' | 'status';
  children: ReactNode;
}) {
  const [colors, Icon] = VARIANTS[variant];
  return (
    <div
      role={role}
      className={cn(
        'flex w-full items-start gap-3 rounded-2xl p-4 text-sm leading-relaxed',
        colors,
      )}
    >
      <Icon aria-hidden className="mt-[0.2rem] size-4 shrink-0" />
      <div className="min-w-0 flex-1 text-pretty">{children}</div>
    </div>
  );
}
