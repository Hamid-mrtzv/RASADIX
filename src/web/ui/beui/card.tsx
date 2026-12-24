import type { ComponentPropsWithRef } from 'react';
import { cn } from './lib.js';

const VARIANTS = {
  outlined: 'border-border bg-background',
  muted: 'border-transparent bg-card',
};

export const Card = ({
  as: Tag = 'div',
  variant = 'outlined',
  className,
  ...props
}: ComponentPropsWithRef<'div'> & {
  as?: 'div' | 'section' | 'article';
  variant?: keyof typeof VARIANTS;
}) => (
  <Tag
    className={cn(
      'relative flex flex-col gap-4 rounded-2xl border p-5 text-card-foreground sm:p-6',
      VARIANTS[variant],
      className,
    )}
    {...props}
  />
);

export const CardTitle = ({
  as: Tag = 'h3',
  className,
  ...props
}: ComponentPropsWithRef<'h3'> & { as?: 'h1' | 'h2' | 'h3' }) => (
  <Tag
    className={cn(
      'font-medium text-base text-foreground leading-snug',
      className,
    )}
    {...props}
  />
);

export const CardDescription = ({
  className,
  ...props
}: ComponentPropsWithRef<'p'>) => (
  <p
    className={cn('text-muted-foreground text-sm leading-relaxed', className)}
    {...props}
  />
);
