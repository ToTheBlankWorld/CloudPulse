import { apiRequest } from '@/services/api';
import type {
  AnalyticsRange,
  CheckResult,
  CheckStatus,
  Paginated,
} from '@/types/api';

export interface ListChecksParams {
  page?: number;
  limit?: number;
  status?: CheckStatus;
  serviceId?: string;
  range?: AnalyticsRange;
}

function toQueryString(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : '';
}

export const monitoringApi = {
  /** Owner-wide check history across every monitored service. */
  async listChecks(params: ListChecksParams = {}): Promise<Paginated<CheckResult>> {
    return apiRequest<Paginated<CheckResult>>(
      `/monitoring/checks${toQueryString({
        page: params.page,
        limit: params.limit,
        status: params.status,
        serviceId: params.serviceId,
        range: params.range,
      })}`,
    );
  },

  /** Check history for a single owned service. */
  async listServiceChecks(
    serviceId: string,
    params: ListChecksParams = {},
  ): Promise<Paginated<CheckResult>> {
    return apiRequest<Paginated<CheckResult>>(
      `/services/${serviceId}/checks${toQueryString({
        page: params.page,
        limit: params.limit,
        status: params.status,
        range: params.range,
      })}`,
    );
  },
};
