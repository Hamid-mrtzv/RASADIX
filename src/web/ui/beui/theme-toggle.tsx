import { Moon, Sun } from 'lucide-react';
import { flushSync } from 'react-dom';
import { Button } from './button.js';

type Theme = 'light' | 'dark';

/** The new theme rises over the old one. The keyframes are in styles.css. */
function change(theme: Theme, save: (theme: Theme) => void) {
  const root = document.documentElement;
  const apply = () =>
    flushSync(() => {
      root.classList.remove('light', 'dark');
      root.classList.add(theme);
      save(theme);
    });
  if (
    !document.startViewTransition ||
    matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    apply();
    return;
  }
  root.dataset.reveal = '';
  document.startViewTransition(apply).finished.finally(() => {
    delete root.dataset.reveal;
  });
}

/**
 * Two buttons, of which the style sheet shows one. So the right one is there from the
 * start, also when the system chose the theme. Without the script they send the form.
 */
export const ThemeToggle = ({
  labels,
  save,
}: {
  labels: Record<Theme, string>;
  save: (theme: Theme) => void;
}) =>
  (['dark', 'light'] as const).map((theme) => (
    <Button
      key={theme}
      name="theme"
      value={theme}
      variant="ghost"
      size="icon"
      aria-label={labels[theme]}
      title={labels[theme]}
      className={theme === 'dark' ? 'dark:hidden' : 'hidden dark:inline-flex'}
      onClick={(event) => {
        event.preventDefault();
        change(theme, save);
      }}
    >
      {theme === 'dark' ? (
        <Moon aria-hidden className="size-4" />
      ) : (
        <Sun aria-hidden className="size-4" />
      )}
    </Button>
  ));
