import { ChevronDown } from 'lucide-react';
import {
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
  useId,
} from 'react';
import { cn } from './lib.js';

const FIELD =
  'w-full border border-border-strong bg-transparent text-foreground text-sm outline-none transition-colors duration-200 placeholder:text-muted-foreground focus-visible:border-foreground/40 focus-visible:ring-2 focus-visible:ring-ring/40';

const Field = ({
  id,
  label,
  className,
  children,
}: {
  id: string;
  label: string;
  className?: string;
  children: ReactNode;
}) => (
  <div className={cn('flex flex-col gap-1.5', className)}>
    <label htmlFor={id} className="px-1 font-medium text-foreground text-sm">
      {label}
    </label>
    {children}
  </div>
);

export function Input({
  label,
  end,
  className,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  /** A control inside the field, after the text. */
  end?: ReactNode;
}) {
  const id = useId();
  return (
    <Field id={id} label={label} className={className}>
      <div className="relative">
        <input
          id={id}
          className={cn(FIELD, 'h-11 rounded-full px-4', end && 'pe-12')}
          {...rest}
        />
        {end && (
          <span className="absolute inset-y-0 end-1 flex items-center">
            {end}
          </span>
        )}
      </div>
    </Field>
  );
}

export function Textarea({
  label,
  className,
  ...rest
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { label: string }) {
  const id = useId();
  return (
    <Field id={id} label={label} className={className}>
      <textarea
        id={id}
        className={cn(FIELD, 'resize-y rounded-2xl px-4 py-2.5')}
        {...rest}
      />
    </Field>
  );
}

/** The list of the browser in the look of a field: it opens as each device does it best. */
export const Select = (props: SelectHTMLAttributes<HTMLSelectElement>) => (
  <span className="relative inline-flex">
    <select
      className={cn(
        FIELD,
        'h-10 cursor-pointer appearance-none rounded-full ps-4 pe-10 [&>option]:bg-background',
      )}
      {...props}
    />
    <ChevronDown
      aria-hidden
      className="pointer-events-none absolute inset-y-0 end-3.5 my-auto size-4 text-muted-foreground"
    />
  </span>
);
