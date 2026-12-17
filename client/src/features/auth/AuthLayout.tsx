import type { ReactNode } from 'react';
import { Activity, BellRing, ChartLine } from 'lucide-react';
import { Logo } from '@/components/shared/logo';

const FEATURES = [
  {
    icon: Activity,
    title: 'Real HTTP checks',
    description: 'Every endpoint is probed on a schedule you choose, with SSRF-safe requests and timeouts.',
  },
  {
    icon: BellRing,
    title: 'Automatic incidents',
    description: 'Failures open one deduplicated incident and resolve themselves when the service recovers.',
  },
  {
    icon: ChartLine,
    title: 'Honest analytics',
    description: 'Availability and latency are computed from stored check results — never placeholder numbers.',
  },
] as const;

interface AuthLayoutProps {
  title: string;
  subtitle: string;
  children: ReactNode;
  footer?: ReactNode;
}

export function AuthLayout({ title, subtitle, children, footer }: AuthLayoutProps) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]">
      <aside className="relative hidden overflow-hidden border-r border-sidebar-border bg-sidebar lg:flex lg:flex-col lg:justify-between lg:p-10 xl:p-14">
        <div className="pointer-events-none absolute inset-0 bg-grid opacity-40 mask-fade-b" aria-hidden />
        <div
          className="pointer-events-none absolute -left-24 top-1/3 h-64 w-[130%] -rotate-6 border-y border-primary/15 bg-primary/[0.04]"
          aria-hidden
        />
        <div className="relative">
          <Logo />
        </div>

        <div className="relative max-w-md py-10">
          <p className="font-mono text-[11px] font-medium uppercase tracking-[0.2em] text-primary">
            Service monitoring
          </p>
          <h1 className="mt-4 text-balance text-3xl font-semibold leading-[1.15] tracking-tight text-foreground xl:text-[2.45rem]">
            Know the moment your services stop responding.
          </h1>
          <p className="mt-4 text-[15px] leading-relaxed text-muted-foreground">
            CloudPulse checks your endpoints on a real schedule, records every result, and turns
            failures into incidents you can act on.
          </p>

          <ul className="mt-9 space-y-5">
            {FEATURES.map((feature) => (
              <li key={feature.title} className="flex gap-3.5">
                <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-md border border-sidebar-border bg-sidebar-accent text-primary">
                  <feature.icon className="size-4" aria-hidden />
                </span>
                <div>
                  <p className="text-sm font-medium text-foreground">{feature.title}</p>
                  <p className="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">
                    {feature.description}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </div>

        <p className="relative font-mono text-[11px] tracking-wide text-muted-foreground">
          HTTP / HTTPS · Uptime · Incidents · Response time
        </p>
      </aside>

      <main className="flex flex-col justify-center px-5 py-10 sm:px-10 lg:px-16">
        <div className="mx-auto w-full max-w-[380px]">
          <div className="mb-9 lg:hidden">
            <Logo />
          </div>
          <h2 className="text-[26px] font-semibold leading-tight tracking-tight text-foreground">
            {title}
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{subtitle}</p>
          <div className="mt-7">{children}</div>
          {footer && <div className="mt-7 text-sm text-muted-foreground">{footer}</div>}
        </div>
      </main>
    </div>
  );
}
