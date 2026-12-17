import { Link } from 'react-router-dom';
import { CheckStatusBadge } from '@/components/shared/status-badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatDateTime, formatRelativeTime, formatResponseTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { CheckResult } from '@/types/api';

interface ChecksTableProps {
  checks: CheckResult[];
  /** Show the service column (used on the owner-wide history page). */
  showService?: boolean;
  className?: string;
}

/** Tabular list of recorded check results shared by service detail and history views. */
export function ChecksTable({ checks, showService = false, className }: ChecksTableProps) {
  return (
    <div className={cn('overflow-x-auto', className)}>
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>Status</TableHead>
            {showService && <TableHead>Service</TableHead>}
            <TableHead>Checked</TableHead>
            <TableHead className="hidden sm:table-cell">Code</TableHead>
            <TableHead>Response</TableHead>
            <TableHead className="hidden md:table-cell">Trigger</TableHead>
            <TableHead className="hidden lg:table-cell">Details</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {checks.map((check) => (
            <TableRow key={check.id}>
              <TableCell>
                <CheckStatusBadge status={check.status} />
              </TableCell>
              {showService && (
                <TableCell className="max-w-[220px]">
                  <Link
                    to={`/services/${check.serviceId}`}
                    className="block truncate text-[13px] font-medium text-foreground hover:text-primary hover:underline"
                  >
                    {check.serviceName ?? 'Service'}
                  </Link>
                </TableCell>
              )}
              <TableCell>
                <span
                  className="font-numeric whitespace-nowrap text-[13px] text-foreground"
                  title={formatDateTime(check.timestamp)}
                >
                  {formatRelativeTime(check.timestamp)}
                </span>
                <span className="font-numeric block whitespace-nowrap text-[11px] text-muted-foreground">
                  {formatDateTime(check.timestamp)}
                </span>
              </TableCell>
              <TableCell className="hidden sm:table-cell">
                <span className="font-mono text-[12px] text-muted-foreground">
                  {check.statusCode !== null ? `HTTP ${check.statusCode}` : '—'}
                </span>
              </TableCell>
              <TableCell>
                <span className="font-numeric whitespace-nowrap text-[13px] text-foreground">
                  {formatResponseTime(check.responseTimeMs)}
                </span>
              </TableCell>
              <TableCell className="hidden md:table-cell">
                <span className="text-[12px] capitalize text-muted-foreground">{check.trigger}</span>
              </TableCell>
              <TableCell className="hidden max-w-[260px] lg:table-cell">
                {check.error ? (
                  <span
                    className="block truncate text-[12px] text-status-down"
                    title={check.error}
                  >
                    {check.error}
                  </span>
                ) : (
                  <span className="text-[12px] text-muted-foreground">—</span>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
