import { createContext, type ReactNode, useContext } from 'react';
import { FORMAT, type Language } from '../../language.js';
import { cn } from './beui/lib.js';
import { en } from './words/en.js';
import { fa } from './words/fa.js';

export const WORDS = { fa, en };

/** What a value becomes on its way through JSON to the browser. */
export type Json<T> = T extends Date
  ? string
  : T extends object
    ? { [K in keyof T]: Json<T[K]> }
    : T;

const Current = createContext<Language>('fa');
export const LanguageProvider = Current.Provider;

export function useLanguage() {
  const language = useContext(Current);
  return { language, words: WORDS[language], format: FORMAT[language] };
}

/** The word for a code. A code nobody described is shown as it is. */
export const say = (words: Record<string, string>, code: unknown) =>
  words[String(code)] ?? String(code);

/** Tehran time to read. The full time is its title, the UTC time stays in the markup. */
export function Time({ at, exact }: { at: string; exact?: boolean }) {
  const { format } = useLanguage();
  return (
    // Browsers may write a date a little differently than Node does.
    <time
      dateTime={new Date(at).toISOString()}
      title={format.time(at)}
      suppressHydrationWarning
      className="whitespace-nowrap tabular-nums"
    >
      {exact ? format.time(at) : format.short(at)}
    </time>
  );
}

/**
 * A value that starts with a number. The invisible mark keeps the Persian percent
 * sign on the same side of every number, also where no letter stands before it.
 */
export const Amount = ({ children }: { children: string }) => {
  const { language } = useLanguage();
  return (
    <span className="tabular-nums">
      {language === 'fa' ? `\u061c${children}` : children}
    </span>
  );
};

/** A name somebody gave, kept in its own direction, and where it belongs. */
export const Name = ({
  children,
  of = [],
}: {
  children: ReactNode;
  of?: string[];
}) => (
  <span className="inline-flex flex-wrap items-baseline gap-x-2">
    <bdi className="font-medium text-foreground [h1_&]:font-semibold">
      {children}
    </bdi>
    {of.map((place) => (
      <bdi key={place} className="font-normal text-muted-foreground text-xs">
        {place}
      </bdi>
    ))}
  </span>
);

export const TextLink = ({
  className,
  ...props
}: React.ComponentProps<'a'>) => (
  <a
    className={cn(
      'font-medium text-foreground underline decoration-border-strong underline-offset-4 transition-colors hover:decoration-foreground',
      className,
    )}
    {...props}
  />
);
