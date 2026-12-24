import { Copy } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { cn, EASE_OUT, SPRING_PRESS, SPRING_SWAP } from './lib.js';

const HIDDEN = { opacity: 0, scale: 0.5, filter: 'blur(4px)' };

/** The copy icon blurs away as a check draws its stroke, and comes back later. */
export function CopyButton({
  value,
  labels,
}: {
  value: string;
  labels: { copy: string; copied: string };
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      // Without HTTPS a browser has no clipboard. The text can still be selected.
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1600);
  };
  return (
    <>
      <motion.button
        type="button"
        aria-label={labels.copy}
        whileTap={{ scale: 0.95 }}
        transition={SPRING_PRESS}
        onClick={copy}
        className={cn(
          'relative inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors duration-200',
          copied
            ? 'bg-foreground/10 text-foreground'
            : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground',
        )}
      >
        <AnimatePresence initial={false}>
          <motion.span
            key={String(copied)}
            aria-hidden
            initial={HIDDEN}
            animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
            exit={{ ...HIDDEN, transition: { duration: 0.12 } }}
            transition={SPRING_SWAP}
            className="absolute inset-0 inline-flex items-center justify-center"
          >
            {copied ? (
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2.5}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="size-4"
              >
                <motion.path
                  d="M4.5 12.5l5 5L19.5 7"
                  initial={{ pathLength: 0 }}
                  animate={{ pathLength: 1 }}
                  transition={{ duration: 0.28, ease: EASE_OUT, delay: 0.06 }}
                />
              </svg>
            ) : (
              <Copy className="size-4" />
            )}
          </motion.span>
        </AnimatePresence>
      </motion.button>
      <span aria-live="polite" className="sr-only">
        {copied ? labels.copied : ''}
      </span>
    </>
  );
}
