import { apiRequest } from '@/services/api';
import type {
  AnalyticsOverview,
  AnalyticsRange,
  AnalyticsServices,
  AnalyticsTrends,
} from '@/types/api';

export interface AnalyticsParams {
  range?: AnalyticsRange;
  serviceId?: string;
}

function queryString(params: AnalyticsParams): string {
  const search = new URLSearchParams();
  if (params.range) search.set('range', params.range);
  if (params.serviceId) search.set('serviceId', params.serviceId);
  const query = search.toString();
  return query ? `?${query}` : '';
}

export const analyticsApi = {
  async overview(params: AnalyticsParams = {}): Promise<AnalyticsOverview> {
    const response = await apiRequest<{ overview: AnalyticsOverview }>(
      `/analytics/overview${queryString(params)}`,
    );
    return response.overview;
  },

  async trends(params: AnalyticsParams = {}): Promise<AnalyticsTrends> {
    const response = await apiRequest<{ trends: AnalyticsTrends }>(
      `/analytics/trends${queryString(params)}`,
    );
    return response.trends;
  },

  async services(params: AnalyticsParams = {}): Promise<AnalyticsServices> {
    const response = await apiRequest<{ services: AnalyticsServices }>(
      `/analytics/services${queryString(params)}`,
    );
    return response.services;
  },
};
