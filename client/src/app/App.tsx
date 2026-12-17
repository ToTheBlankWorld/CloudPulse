import { useQuery } from '@tanstack/react-query';
import { Activity, Database, Moon, Radio, Sun } from 'lucide-react';
import { useTheme } from '@/app/theme-provider';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';

interface HealthResponse {
  status: 'ok' | 'degraded';
  service: string;
  version: string;
  environment: string;
  database: string;
  uptimeSeconds: number;
  timestamp: string;
}

/**
 * Stage 01 foundation screen. It verifies the full-stack wiring (React → Vite proxy →
 * Express → MongoDB) and previews the design tokens. Replaced by the product shell in Stage 06.
 */
export default function App() {
  const { theme, toggleTheme } = useTheme();
  const health = useQuery<HealthResponse>({
    queryKey: ['health'],
    queryFn: async () => {
      const response = await fetch('/api/health');
      const body = (await response.json()) as HealthResponse;
      if (!response.ok) throw new Error(`API unhealthy (${response.status})`);
      return body;
    },
    refetchInterval: 15_000,
  });

  return (
    <div className="relative min-h-dvh overflow-hidden">
      <div className="pointer-events-none absolute inset-0 bg-grid opacity-40 mask-fade-b" aria-hidden />
      <header className="relative z-10 mx-auto flex w-full max-w-5xl items-center justify-between px-6 py-6">
        <div className="flex items-center gap-2.5">
          <span className="grid size-8 place-items-center rounded-lg bg-primary/12 text-primary">
            <Activity className="size-4.5" strokeWidth={2.25} />
          </span>
          <span className="text-[15px] font-semibold tracking-tight">CloudPulse</span>
          <Badge variant="outline" className="ml-1 font-mono text-[10px]">
            FOUNDATION
          </Badge>
        </div>
        <Button variant="ghost" size="icon" onClick={toggleTheme} aria-label="Toggle color theme">
          {theme === 'dark' ? <Sun /> : <Moon />}
        </Button>
      </header>

      <main className="relative z-10 mx-auto flex w-full max-w-5xl flex-col gap-6 px-6 pb-16">
        <div className="max-w-2xl">
          <p className="mb-2 font-mono text-[11px] uppercase tracking-[0.18em] text-primary">
            Infrastructure observability
          </p>
          <h1 className="text-balance text-3xl font-semibold tracking-tight sm:text-4xl">
            Know the moment your services stop responding.
          </h1>
          <p className="mt-3 max-w-xl text-[15px] leading-relaxed text-muted-foreground">
            CloudPulse checks your HTTP endpoints on a real schedule, records every result, opens
            incidents automatically and computes availability from stored data — never mock numbers.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Radio className="size-4 text-primary" /> API connectivity
              </CardTitle>
              <CardDescription>Live probe of the Express API and MongoDB connection.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 pt-4">
              {health.isPending ? (
                <Skeleton className="h-16 w-full" />
              ) : health.isError ? (
                <div className="rounded-lg border border-status-down/30 bg-status-down/10 p-3 text-sm text-status-down">
                  <p className="font-medium">Backend unreachable</p>
                  <p className="mt-1 text-xs opacity-80">{health.error.message}</p>
                </div>
              ) : (
                <dl className="grid grid-cols-2 gap-3 text-sm">
                  <div>
                    <dt className="text-xs text-muted-foreground">API status</dt>
                    <dd className="mt-0.5 flex items-center gap-2 font-medium">
                      <span className="size-2 rounded-full bg-status-operational animate-pulse-dot" />
                      {health.data.status}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Database</dt>
                    <dd className="mt-0.5 flex items-center gap-1.5 font-medium capitalize">
                      <Database className="size-3.5 text-muted-foreground" />
                      {health.data.database}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Environment</dt>
                    <dd className="mt-0.5 font-mono text-xs">{health.data.environment}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">API uptime</dt>
                    <dd className="mt-0.5 font-mono text-xs font-numeric">
                      {Math.floor(health.data.uptimeSeconds / 60)}m {health.data.uptimeSeconds % 60}s
                    </dd>
                  </div>
                </dl>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Status tokens</CardTitle>
              <CardDescription>
                Semantic colors paired with text labels and icons across every surface.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2 pt-4">
              <Badge variant="operational">Operational</Badge>
              <Badge variant="degraded">Degraded</Badge>
              <Badge variant="down">Down</Badge>
              <Badge variant="paused">Paused</Badge>
              <Badge variant="unknown">Pending</Badge>
            </CardContent>
          </Card>
        </div>
      </main>
    </div>
  );
}
