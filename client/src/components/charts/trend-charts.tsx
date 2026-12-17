import type { ReactElement, ReactNode } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatPercent, formatResponseTime } from '@/lib/format';

export interface SeriesPoint {
  label: string;
  value: number | null;
}

export interface OutcomePoint {
  label: string;
  up: number;
  degraded: number;
  down: number;
}

const AXIS_TICK = { fill: 'var(--muted-foreground)', fontSize: 11 };
const TOOLTIP_STYLE = {
  backgroundColor: 'var(--chart-tooltip-bg)',
  border: '1px solid var(--border)',
  borderRadius: '10px',
  boxShadow: 'var(--shadow-popover)',
  color: 'var(--foreground)',
  fontSize: '12px',
  padding: '8px 10px',
};
const TOOLTIP_LABEL_STYLE = { color: 'var(--muted-foreground)', marginBottom: '4px' };

function ChartFrame({
  height,
  label,
  children,
}: {
  height: number;
  label: string;
  children: ReactNode;
}) {
  return (
    <div role="img" aria-label={label} className="w-full" style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        {children as ReactElement}
      </ResponsiveContainer>
    </div>
  );
}

/** Average response time line/area chart. `null` values are left as gaps, never plotted as zero. */
export function ResponseTimeChart({
  data,
  height = 220,
  ariaLabel = 'Average response time over time',
}: {
  data: SeriesPoint[];
  height?: number;
  ariaLabel?: string;
}) {
  return (
    <ChartFrame height={height} label={ariaLabel}>
      <AreaChart data={data} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
        <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="label" tick={AXIS_TICK} tickLine={false} axisLine={false} minTickGap={24} />
        <YAxis
          tick={AXIS_TICK}
          tickLine={false}
          axisLine={false}
          width={56}
          tickFormatter={(value) => formatResponseTime(Number(value))}
        />
        <Tooltip
          contentStyle={TOOLTIP_STYLE}
          labelStyle={TOOLTIP_LABEL_STYLE}
          cursor={{ stroke: 'var(--chart-grid)', strokeWidth: 1 }}
          formatter={(value) => [
            value === null || value === undefined ? 'No checks' : formatResponseTime(Number(value)),
            'Avg response',
          ]}
        />
        <Area
          type="monotone"
          dataKey="value"
          name="Avg response"
          stroke="var(--chart-1)"
          strokeWidth={1.75}
          fill="var(--chart-1)"
          fillOpacity={0.14}
          connectNulls={false}
          dot={false}
          activeDot={{ r: 3, strokeWidth: 0, fill: 'var(--chart-1)' }}
        />
      </AreaChart>
    </ChartFrame>
  );
}

function availabilityColor(value: number): string {
  if (value >= 99) return 'var(--status-operational)';
  if (value >= 95) return 'var(--chart-3)';
  return 'var(--status-down)';
}

/** Availability percentage per bucket; empty buckets have no bar and report "No checks". */
export function AvailabilityChart({
  data,
  height = 220,
  ariaLabel = 'Availability percentage over time',
}: {
  data: SeriesPoint[];
  height?: number;
  ariaLabel?: string;
}) {
  return (
    <ChartFrame height={height} label={ariaLabel}>
      <BarChart data={data} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
        <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="label" tick={AXIS_TICK} tickLine={false} axisLine={false} minTickGap={24} />
        <YAxis
          domain={[0, 100]}
          ticks={[0, 25, 50, 75, 100]}
          tick={AXIS_TICK}
          tickLine={false}
          axisLine={false}
          width={44}
          tickFormatter={(value) => `${Number(value)}%`}
        />
        <Tooltip
          contentStyle={TOOLTIP_STYLE}
          labelStyle={TOOLTIP_LABEL_STYLE}
          cursor={{ fill: 'var(--muted)', fillOpacity: 0.5 }}
          formatter={(value) => [
            value === null || value === undefined ? 'No checks' : formatPercent(Number(value)),
            'Availability',
          ]}
        />
        <Bar dataKey="value" name="Availability" radius={[3, 3, 0, 0]} maxBarSize={26}>
          {data.map((point, index) => (
            <Cell
              key={`${point.label}-${index}`}
              fill={point.value === null ? 'transparent' : availabilityColor(point.value)}
            />
          ))}
        </Bar>
      </BarChart>
    </ChartFrame>
  );
}

/** Stacked counts of up / degraded / down checks per bucket. */
export function OutcomeBarsChart({
  data,
  height = 220,
  ariaLabel = 'Check outcomes over time',
}: {
  data: OutcomePoint[];
  height?: number;
  ariaLabel?: string;
}) {
  return (
    <ChartFrame height={height} label={ariaLabel}>
      <BarChart data={data} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
        <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="label" tick={AXIS_TICK} tickLine={false} axisLine={false} minTickGap={24} />
        <YAxis
          allowDecimals={false}
          tick={AXIS_TICK}
          tickLine={false}
          axisLine={false}
          width={40}
        />
        <Tooltip
          contentStyle={TOOLTIP_STYLE}
          labelStyle={TOOLTIP_LABEL_STYLE}
          cursor={{ fill: 'var(--muted)', fillOpacity: 0.5 }}
        />
        <Bar dataKey="up" name="Up" stackId="checks" fill="var(--status-operational)" maxBarSize={26} />
        <Bar
          dataKey="degraded"
          name="Degraded"
          stackId="checks"
          fill="var(--status-degraded)"
          maxBarSize={26}
        />
        <Bar
          dataKey="down"
          name="Down"
          stackId="checks"
          fill="var(--status-down)"
          radius={[3, 3, 0, 0]}
          maxBarSize={26}
        />
      </BarChart>
    </ChartFrame>
  );
}
