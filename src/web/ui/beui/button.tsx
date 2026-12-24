import { type HTMLMotionProps, motion } from 'motion/react';
import type { ReactNode } from 'react';
import { cn, SPRING_PRESS } from './lib.js';

const VARIANTS = {
  primary: 'bg-primary text-primary-foreground hover:bg-primary/90',
  outline:
    'border border-border-strong bg-transparent text-foreground hover:bg-muted/60',
  ghost: 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
};
const SIZES = {
  sm: 'h-8 gap-1.5 px-3 text-xs',
  md: 'h-10 gap-2 px-5 text-sm',
  icon: 'size-9',
};
interface Look {
  variant?: keyof typeof VARIANTS;
  size?: keyof typeof SIZES;
  children?: ReactNode;
}

const look = ({ variant = 'primary', size = 'md' }: Look, className?: string) =>
  cn(
    'inline-flex shrink-0 cursor-pointer select-none items-center justify-center whitespace-nowrap rounded-full font-medium transition-colors',
    'disabled:pointer-events-none disabled:opacity-50',
    VARIANTS[variant],
    SIZES[size],
    className,
  );

/** Hover changes colour only. The press is what moves. */
export const Button = ({
  variant,
  size,
  className,
  ...rest
}: Omit<HTMLMotionProps<'button'>, 'children'> & Look) => (
  <motion.button
    whileTap={{ scale: 0.97 }}
    transition={SPRING_PRESS}
    className={look({ variant, size }, className)}
    {...rest}
  />
);

export const ButtonLink = ({
  variant,
  size,
  className,
  ...rest
}: Omit<HTMLMotionProps<'a'>, 'children'> & Look) => (
  <motion.a
    whileTap={{ scale: 0.97 }}
    transition={SPRING_PRESS}
    className={look({ variant, size }, className)}
    {...rest}
  />
);
