import { ChevronDown, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

/** beUI's look on the element of the browser, so it opens without the script too. */
export const Collapsible = ({
  icon: Icon,
  label,
  children,
}: {
  icon?: LucideIcon;
  label: ReactNode;
  children: ReactNode;
}) => (
  <details className="group/fold w-full min-w-0">
    <summary className="flex min-h-11 w-full cursor-pointer list-none items-center gap-3 rounded-2xl px-3 py-2 text-start font-medium text-sm outline-none transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
      {Icon && (
        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      )}
      {label}
      <ChevronDown
        aria-hidden
        className="ms-auto size-4 shrink-0 text-muted-foreground transition-transform duration-300 ease-out group-open/fold:rotate-180"
      />
    </summary>
    <div className="px-3 pt-2 pb-3">{children}</div>
  </details>
);
