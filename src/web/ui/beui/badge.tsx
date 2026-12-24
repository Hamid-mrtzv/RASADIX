import {
  AlertTriangle,
  Check,
  Circle,
  CircleHelp,
  OctagonAlert,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './lib.js';

const STATUS = {
  neutral: ['bg-muted text-foreground', 'text-muted-foreground', Circle],
  unknown: ['bg-muted text-foreground', 'text-muted-foreground', CircleHelp],
  success: ['bg-success/10 text-success-text', 'text-success-text', Check],
  warning: [
    'bg-warning/15 text-warning-text',
    'text-warning-text',
    AlertTriangle,
  ],
  danger: ['bg-danger/10 text-danger-text', 'text-danger-text', OctagonAlert],
} as const;
export type BadgeStatus = keyof typeof STATUS;

/** For the one thing a page or a row has to shout. All other states are a `Status`. */
export function Badge({
  status = 'neutral',
  children,
}: {
  status?: BadgeStatus;
  children: ReactNode;
}) {
  const [colors, , Icon] = STATUS[status];
  return (
    <span
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 font-medium text-xs',
        colors,
      )}
    >
      <Icon aria-hidden className="size-3" />
      {children}
    </span>
  );
}

/** A state in plain text. Only its sign has a colour. */
export function Status({
  status = 'neutral',
  children,
}: {
  status?: BadgeStatus;
  children: ReactNode;
}) {
  const [, color, Icon] = STATUS[status];
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap">
      <Icon
        aria-hidden
        strokeWidth={2.5}
        className={cn('size-3.5 shrink-0', color)}
      />
      {children}
    </span>
  );
}
