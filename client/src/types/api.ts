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
