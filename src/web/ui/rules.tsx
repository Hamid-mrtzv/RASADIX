import {
  Archive,
  CircleDashed,
  Database,
  Globe,
  HardDrive,
  type LucideIcon,
  MemoryStick,
  PowerOff,
  RotateCw,
  ShieldAlert,
  TrendingUp,
  Unplug,
} from 'lucide-react';
import { TITLES } from '../../reports/titles.js';
import { useLanguage } from './language.js';

export type Rule = keyof (typeof TITLES)['fa'];

export const RULE_ICON: Record<Rule, LucideIcon> = {
  R1: Database,
  R2: Unplug,
  R3: RotateCw,
  R4: HardDrive,
  R5: TrendingUp,
  R6: PowerOff,
  R7: CircleDashed,
  R8: MemoryStick,
  R9: Globe,
  R10: ShieldAlert,
  R11: Archive,
};

/** The names of problems, each with its sign. */
export function Problems({ rules }: { rules: Rule[] }) {
  const { language } = useLanguage();
  return rules.map((rule) => {
    const Icon = RULE_ICON[rule];
    return (
      <span key={rule} className="flex items-start gap-2 text-start">
        <Icon
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-muted-foreground"
        />
        {TITLES[language][rule]}
      </span>
    );
  });
}
