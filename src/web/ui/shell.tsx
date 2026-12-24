import {
  Activity,
  Languages,
  LogOut,
  type LucideIcon,
  Radio,
  Siren,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { Language } from '../../language.js';
import type { Viewer } from '../access.js';
import type { View } from './app.js';
import { Button } from './beui/button.js';
import { cn } from './beui/lib.js';
import { ThemeToggle } from './beui/theme-toggle.js';
import { useLanguage } from './language.js';

const LINKS = [
  ['/status', 'services', Activity],
  ['/', 'incidents', Siren],
  ['/sources', 'sources', Radio],
] as const satisfies [string, string, LucideIcon][];

const Brand = () => {
  const { words } = useLanguage();
  return (
    <a
      href="/"
      className="inline-flex items-center gap-2.5 rounded-full font-heading font-semibold text-base"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" className="size-6">
        <circle
          cx="12"
          cy="12"
          r="9"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeDasharray="42 15"
          strokeLinecap="round"
        />
        <circle cx="12" cy="12" r="3.5" fill="currentColor" />
      </svg>
      {words.brand}
    </a>
  );
};

const NAMES: Record<Language, string> = { fa: 'فارسی', en: 'English' };

/** Works as a form. The script changes the theme without loading the page again. */
const Preferences = ({ back }: { back: string }) => {
  const { language, words } = useLanguage();
  const other = language === 'fa' ? 'en' : 'fa';
  return (
    <form
      method="post"
      action="/preferences"
      className="flex items-center gap-1"
    >
      <input type="hidden" name="back" value={back} />
      <Button
        name="lang"
        value={other}
        lang={other}
        variant="ghost"
        size="sm"
        className="h-9"
      >
        <Languages aria-hidden className="size-4" />
        {NAMES[other]}
      </Button>
      <ThemeToggle
        labels={words.shell}
        save={(theme) => {
          // biome-ignore lint/suspicious/noDocumentCookie: Safari has no Cookie Store
          document.cookie = `theme=${theme}; Path=/; Max-Age=31536000; SameSite=Lax`;
        }}
      />
    </form>
  );
};

const Navigation = ({ page }: { page: View['page'] }) => {
  const { words } = useLanguage();
  const here = page === 'incident' ? 'incidents' : page;
  return (
    <nav
      aria-label={words.shell.main}
      className="flex gap-1 max-lg:-mx-1 max-lg:overflow-x-auto max-lg:px-1 lg:flex-col"
    >
      {LINKS.map(([href, name, Icon]) => (
        <a
          key={href}
          href={href}
          aria-current={here === name ? 'page' : undefined}
          className={cn(
            'inline-flex h-10 items-center gap-2.5 whitespace-nowrap rounded-full px-3.5 text-sm transition-colors',
            here === name
              ? 'bg-muted font-medium text-foreground'
              : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
          )}
        >
          <Icon aria-hidden className="size-4" />
          {words.shell[name]}
        </a>
      ))}
    </nav>
  );
};

const Account = ({ user, csrf }: Viewer) => {
  const { words } = useLanguage();
  return (
    <form
      method="post"
      action="/logout"
      className="flex items-center justify-between gap-2"
    >
      <input type="hidden" name="csrf" value={csrf} />
      <span className="flex min-w-0 flex-col ps-3.5 leading-snug max-sm:hidden">
        <bdi className="truncate font-medium text-sm">{user.login}</bdi>
        <span className="text-muted-foreground text-xs">
          {user.role === 'operator' ? words.shell.operator : words.shell.viewer}
        </span>
      </span>
      <Button
        variant="ghost"
        size="icon"
        aria-label={words.shell.logout}
        title={words.shell.logout}
      >
        <LogOut aria-hidden className="size-4 rtl:-scale-x-100" />
      </Button>
    </form>
  );
};

export function Shell({
  page,
  back,
  viewer,
  children,
}: {
  page: View['page'];
  /** This page, to come back to after a preference changed. */
  back: string;
  viewer?: Viewer;
  children: ReactNode;
}) {
  const { words } = useLanguage();
  const skip = (
    <a
      href="#main"
      className="sr-only z-50 rounded-full bg-primary px-4 py-2 text-primary-foreground text-sm focus:not-sr-only focus:fixed focus:start-4 focus:top-4"
    >
      {words.shell.skip}
    </a>
  );
  if (!viewer) {
    return (
      <div className="flex min-h-dvh flex-col">
        {skip}
        <header className="flex items-center justify-between gap-4 p-4 sm:px-6">
          <Brand />
          <Preferences back={back} />
        </header>
        <main
          id="main"
          className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center px-5 pb-24"
        >
          {children}
        </main>
      </div>
    );
  }
  return (
    <div className="lg:grid lg:grid-cols-[15rem_minmax(0,1fr)]">
      {skip}
      <header className="z-10 flex flex-col gap-3 border-border border-b bg-background p-4 lg:sticky lg:top-0 lg:h-dvh lg:gap-8 lg:border-e lg:border-b-0">
        <div className="flex items-center justify-between gap-2 lg:px-2 lg:pt-2">
          <Brand />
          <div className="flex items-center lg:hidden">
            <Preferences back={back} />
            <Account {...viewer} />
          </div>
        </div>
        <Navigation page={page} />
        <div className="mt-auto hidden flex-col gap-3 lg:flex">
          <Preferences back={back} />
          <Account {...viewer} />
        </div>
      </header>
      <main
        id="main"
        className="mx-auto flex w-full max-w-6xl flex-col gap-10 px-4 py-6 sm:px-6 lg:px-10 lg:py-10"
      >
        {children}
        <p className="px-1 text-muted-foreground text-xs">
          {words.shell.tehran}
        </p>
      </main>
    </div>
  );
}
