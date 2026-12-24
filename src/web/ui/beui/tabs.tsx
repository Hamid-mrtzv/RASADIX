import { motion } from 'motion/react';
import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useId,
  useState,
} from 'react';
import { cn, SPRING_LAYOUT } from './lib.js';

/** The look of a pill list, for links that work like tabs too. */
export const LIST =
  'inline-flex w-max items-center gap-1 rounded-full bg-card p-1';
export const PILL = 'absolute inset-0 rounded-full bg-primary';
export const tab = (active: boolean) =>
  cn(
    'relative inline-flex h-8 cursor-pointer items-center justify-center whitespace-nowrap rounded-full px-3.5 font-medium text-sm transition-colors',
    active
      ? 'text-primary-foreground'
      : 'text-muted-foreground hover:text-foreground',
  );

const Context = createContext({
  value: '',
  setValue: (_: string) => {},
  id: '',
});

export function Tabs({
  defaultValue,
  onValueChange,
  children,
}: {
  defaultValue: string;
  onValueChange?: (value: string) => void;
  children: ReactNode;
}) {
  const [value, set] = useState(defaultValue);
  const id = useId();
  const setValue = (next: string) => {
    set(next);
    onValueChange?.(next);
  };
  return <Context value={{ value, setValue, id }}>{children}</Context>;
}

/** The arrow keys move along the list and select, as in any tab list. */
function move(event: KeyboardEvent<HTMLElement>) {
  const list = event.currentTarget;
  const tabs = [...list.querySelectorAll<HTMLElement>('[role=tab]')];
  const at = tabs.indexOf(event.target as HTMLElement);
  const rtl = getComputedStyle(list).direction === 'rtl';
  const steps: Record<string, number> = {
    ArrowRight: rtl ? at - 1 : at + 1,
    ArrowLeft: rtl ? at + 1 : at - 1,
    Home: 0,
    End: tabs.length - 1,
  };
  const next = tabs.at((steps[event.key] ?? Number.NaN) % tabs.length);
  if (steps[event.key] === undefined || !next) return;
  event.preventDefault();
  next.focus();
  next.click();
}

export const TabsList = ({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) => (
  <div className="max-w-full overflow-x-auto rounded-full [scrollbar-width:none]">
    <div
      role="tablist"
      tabIndex={-1}
      aria-label={label}
      onKeyDown={move}
      className={LIST}
    >
      {children}
    </div>
  </div>
);

export function TabsTrigger({
  value,
  controls,
  children,
}: {
  value: string;
  /** The panel that changes. */
  controls: string;
  children: ReactNode;
}) {
  const { value: current, setValue, id } = useContext(Context);
  const active = current === value;
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      aria-controls={controls}
      tabIndex={active ? 0 : -1}
      onClick={() => setValue(value)}
      className={tab(active)}
    >
      {active && (
        <motion.span
          layoutId={id}
          transition={SPRING_LAYOUT}
          className={PILL}
          style={{ borderRadius: 9999 }}
        />
      )}
      <span className="relative inline-flex items-center gap-1.5">
        {children}
      </span>
    </button>
  );
}
