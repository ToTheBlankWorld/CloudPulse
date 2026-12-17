import type { AnalyticsRange } from '@/types/api';
import { cn } from '@/lib/utils';

export const RANGE_OPTIONS: { value: AnalyticsRange; label: string; short: string }[] = [
  { value: '24h', label: 'Last 24 hours', short: '24h' },
  { value: '7d', label: 'Last 7 days', short: '7d' },
  { value: '30d', label: 'Last 30 days', short: '30d' },
];

interface RangeTabsProps {
  value: AnalyticsRange;
  onChange: (value: AnalyticsRange) => void;
  className?: string;
  /** Accessible label describing what the range applies to. */
  label?: string;
}

/** Segmented control for the shared 24h / 7d / 30d analytics windows. */
export function RangeTabs({ value, onChange, className, label = 'Time range' }: RangeTabsProps) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        'inline-flex items-center rounded-md border border-border bg-muted/50 p-0.5',
        className,
      )}
    >
      {RANGE_OPTIONS.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            title={option.label}
            onClick={() => onChange(option.value)}
            className={cn(
              'rounded px-2.5 py-1 font-mono text-[11px] font-medium tracking-wide transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
              active
                ? 'bg-card text-foreground shadow-card'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {option.short}
          </button>
        );
      })}
    </div>
  );
}
