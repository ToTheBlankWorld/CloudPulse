import { cn } from '@/lib/utils';

export function LogoMark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        'grid size-8 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.18)]',
        className,
      )}
    >
      <svg viewBox="0 0 24 24" fill="none" className="size-[68%]">
        <path
          d="M2.5 12.5h4.2l2.3-6.3 4.2 12 2.6-7.1h5.7"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

export function Logo({ className, compact = false }: { className?: string; compact?: boolean }) {
  return (
    <span className={cn('inline-flex items-center gap-2.5', className)}>
      <LogoMark />
      {!compact && (
        <span className="text-[15px] font-semibold leading-none tracking-tight text-foreground">
          CloudPulse
        </span>
      )}
    </span>
  );
}
