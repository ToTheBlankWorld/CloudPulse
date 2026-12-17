export const ANALYTICS_RANGES = ['24h', '7d', '30d'] as const;
export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];

export const RANGE_MS: Record<AnalyticsRange, number> = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};

export interface TimeWindow {
  from: Date;
  to: Date;
}

/** Resolves a named dashboard range into an inclusive `[from, to]` window anchored at `now`. */
export function resolveWindow(range: AnalyticsRange, now: Date = new Date()): TimeWindow {
  return { from: new Date(now.getTime() - RANGE_MS[range]), to: now };
}

export function rangeStart(range: AnalyticsRange, now: Date = new Date()): Date {
  return new Date(now.getTime() - RANGE_MS[range]);
}
