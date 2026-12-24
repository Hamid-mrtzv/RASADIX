import { AlertTriangle, Check, Circle, CircleHelp, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './lib.js';

const STATUS = {
  neutral: ['border-border bg-card text-muted-foreground', Circle],
  unknown: ['border-border-strong bg-card text-foreground', CircleHelp],
  success: ['border-success/30 bg-success/10 text-success-text', Check],
  warning: ['border-warning/40 bg-warning/10 text-warning-text', AlertTriangle],
  danger: ['border-danger/30 bg-danger/10 text-danger-text', X],
} as const;
export type BadgeStatus = keyof typeof STATUS;

export function Badge({
  status = 'neutral',
  children,
}: {
  status?: BadgeStatus;
  children: ReactNode;
}) {
  const [colors, Icon] = STATUS[status];
  return (
    <span
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 font-medium text-xs',
        colors,
      )}
    >
      <Icon aria-hidden className="size-3" />
      {children}
    </span>
  );
}
