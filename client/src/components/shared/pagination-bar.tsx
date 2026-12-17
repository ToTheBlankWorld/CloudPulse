import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { PaginationMeta } from '@/types/api';

interface PaginationBarProps {
  pagination: PaginationMeta;
  onPageChange: (page: number) => void;
  /** Singular noun for the items being counted, e.g. "check" → "checks". */
  itemLabel: string;
  /** When true the count is hidden (e.g. combined with a "Load more" style view). */
  disabled?: boolean;
}

/** Footer for paginated tables: range summary + previous / next controls. */
export function PaginationBar({ pagination, onPageChange, itemLabel, disabled }: PaginationBarProps) {
  const from = pagination.total === 0 ? 0 : (pagination.page - 1) * pagination.limit + 1;
  const to = Math.min(pagination.page * pagination.limit, pagination.total);

  return (
    <div className="flex flex-col gap-3 border-t border-border px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-xs text-muted-foreground">
        Showing{' '}
        <span className="font-numeric text-foreground">
          {from}–{to}
        </span>{' '}
        of <span className="font-numeric text-foreground">{pagination.total}</span>{' '}
        {pagination.total === 1 ? itemLabel : `${itemLabel}s`}
      </p>
      {pagination.totalPages > 1 && (
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => onPageChange(Math.max(1, pagination.page - 1))}
            disabled={disabled || !pagination.hasPreviousPage}
          >
            <ChevronLeft aria-hidden /> Previous
          </Button>
          <span className="font-numeric px-1 text-xs text-muted-foreground">
            Page {pagination.page} of {pagination.totalPages}
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onPageChange(pagination.page + 1)}
            disabled={disabled || !pagination.hasNextPage}
          >
            Next <ChevronRight aria-hidden />
          </Button>
        </div>
      )}
    </div>
  );
}
