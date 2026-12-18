// Shared API DTO types mirrored from the CloudPulse server responses.

export interface UserAlertPreferences {
  emailEnabled: boolean;
  notifyOnDown: boolean;
  notifyOnRecovery: boolean;
  alertEmail: string | null;
}

export interface User {
  id: string;
  name: string;
  email: string;
  role: 'user' | 'admin';
  alertPreferences: UserAlertPreferences;
  createdAt: string;
  updatedAt: string;
}

export interface AuthResponse {
  user: User;
}

export interface CsrfResponse {
  csrfToken: string;
}

export type ServiceStatus = 'unknown' | 'operational' | 'degraded' | 'down' | 'paused';

export type CheckStatus = 'up' | 'degraded' | 'down';

export interface CheckResult {
  id: string;
  serviceId: string;
  serviceName: string | null;
  timestamp: string;
  status: CheckStatus;
  statusCode: number | null;
  responseTimeMs: number;
  error: string | null;
  errorType: string | null;
  trigger: 'scheduled' | 'manual';
}

export type IncidentStatus = 'open' | 'acknowledged' | 'resolved';

export interface Incident {
  id: string;
  serviceId: string;
  serviceName?: string | null;
  status: IncidentStatus;
  active: boolean;
  startedAt: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  durationSec: number | null;
  failureReason: string;
  errorType: string | null;
  lastError: string | null;
  lastFailedAt: string;
  failureCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface Service {
  id: string;
  name: string;
  url: string;
  hostname: string;
  intervalSec: number;
  timeoutMs: number;
  slowThresholdMs: number;
  monitoringEnabled: boolean;
  status: ServiceStatus;
  lastCheckAt: string | null;
  lastStatusCode: number | null;
  lastResponseTimeMs: number | null;
  lastError: string | null;
  lastErrorType: string | null;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  lastStatusChangeAt: string | null;
  nextCheckAt: string | null;
  activeIncidentId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export interface Paginated<T> {
  items: T[];
  pagination: PaginationMeta;
}

export type AnalyticsRange = '24h' | '7d' | '30d';

export interface CheckStats {
  total: number;
  up: number;
  degraded: number;
  down: number;
  availabilityPct: number | null;
  avgResponseMs: number | null;
}

export interface AnalyticsOverview {
  range: AnalyticsRange;
  from: string;
  to: string;
  services: {
    total: number;
    enabled: number;
    paused: number;
    byStatus: Record<ServiceStatus, number>;
  };
  checks: CheckStats;
  incidents: {
    active: number;
    openedInRange: number;
    resolvedInRange: number;
    avgResolutionSec: number | null;
  };
}

export interface TrendPoint extends CheckStats {
  bucketStart: string;
}

export interface AnalyticsTrends {
  range: AnalyticsRange;
  granularity: 'hour' | 'day';
  from: string;
  to: string;
  points: TrendPoint[];
}

export interface ServiceAnalyticsItem {
  serviceId: string;
  name: string;
  url: string;
  status: ServiceStatus;
  monitoringEnabled: boolean;
  intervalSec: number;
  lastCheckAt: string | null;
  checks: CheckStats;
}

export interface AnalyticsServices {
  range: AnalyticsRange;
  from: string;
  to: string;
  items: ServiceAnalyticsItem[];
}

export type AlertType = 'down' | 'recovery' | 'test';
export type AlertStatus = 'queued' | 'accepted' | 'delivered' | 'failed' | 'skipped';

export interface AlertRecord {
  id: string;
  serviceId: string | null;
  serviceName?: string | null;
  incidentId: string | null;
  type: AlertType;
  channel: 'email';
  recipient: string;
  subject: string;
  status: AlertStatus;
  provider: string;
  detail: string | null;
  errorCode: string | null;
  attemptCount: number;
  providerMessageId: string | null;
  acceptedAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AlertDeliveryStatus {
  configured: boolean;
  provider: 'agentmail' | 'none';
  alertsEnabled: boolean;
  skipReason: string | null;
}
