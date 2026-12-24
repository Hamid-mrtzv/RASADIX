import { motion } from 'motion/react';
import { useId, useState } from 'react';
import { cn, SPRING_LAYOUT } from './lib.js';

/** Real radio buttons under the drawing, so the form and the arrow keys are the browser's. */
export function RadioGroup({
  name,
  legend,
  choices,
}: {
  name: string;
  legend: string;
  choices: [value: string, label: string][];
}) {
  const [value, setValue] = useState('');
  const layoutId = useId();
  return (
    <fieldset className="flex flex-wrap gap-x-5 gap-y-2">
      <legend className="mb-2 px-1 font-medium text-sm">{legend}</legend>
      {choices.map(([choice, label]) => (
        <label
          key={choice}
          className="inline-flex min-h-8 cursor-pointer items-center gap-2.5 text-sm"
        >
          <span className="relative inline-flex size-5 shrink-0">
            <input
              type="radio"
              name={name}
              value={choice}
              required
              checked={value === choice}
              onChange={() => setValue(choice)}
              className={cn(
                'peer size-5 cursor-pointer appearance-none rounded-full border-2 border-muted-foreground/50 outline-none transition-colors duration-200',
                'checked:border-primary hover:border-muted-foreground checked:hover:border-primary',
                'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
              )}
            />
            {value === choice && (
              <motion.span
                layoutId={layoutId}
                transition={SPRING_LAYOUT}
                className="pointer-events-none absolute inset-1 rounded-full bg-primary"
              />
            )}
          </span>
          {label}
        </label>
      ))}
    </fieldset>
  );
}
