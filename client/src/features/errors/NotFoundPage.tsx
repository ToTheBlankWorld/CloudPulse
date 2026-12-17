import { Link } from 'react-router-dom';
import { Compass, Server } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface NotFoundPageProps {
  /** Render the full-page variant for unauthenticated/unknown top-level routes. */
  standalone?: boolean;
}

export function NotFoundPage({ standalone = false }: NotFoundPageProps) {
  const content = (
    <div className="flex flex-col items-center justify-center px-5 py-20 text-center">
      <p className="font-mono text-[11px] font-medium uppercase tracking-[0.2em] text-primary">404</p>
      <div className="mt-5 grid size-12 place-items-center rounded-xl border border-border bg-card text-primary shadow-card">
        <Compass className="size-5" aria-hidden />
      </div>
      <h1 className="mt-5 text-xl font-semibold tracking-tight text-foreground">Page not found</h1>
      <p className="mt-2 max-w-sm text-sm leading-relaxed text-muted-foreground">
        The page you are looking for does not exist or may have been moved.
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
        <Button asChild size="sm">
          <Link to="/">
            <Server aria-hidden /> Back to workspace
          </Link>
        </Button>
      </div>
    </div>
  );

  if (standalone) {
    return <div className="grid min-h-dvh place-items-center">{content}</div>;
  }
  return content;
}
