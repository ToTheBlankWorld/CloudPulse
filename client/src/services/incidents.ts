import { apiRequest } from '@/services/api';
import type {
  AnalyticsRange,
  Incident,
  IncidentStatus,
  Paginated,
} from '@/types/api';

export interface ListIncidentsParams {
  page?: number;
  limit?: number;
  status?: IncidentStatus;
  active?: 'true' | 'false';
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

export const incidentsApi = {
  async list(params: ListIncidentsParams = {}): Promise<Paginated<Incident>> {
    return apiRequest<Paginated<Incident>>(
      `/incidents${toQueryString({
        page: params.page,
        limit: params.limit,
        status: params.status,
        active: params.active,
        serviceId: params.serviceId,
        range: params.range,
      })}`,
    );
  },

  async get(id: string): Promise<Incident> {
    const response = await apiRequest<{ incident: Incident }>(`/incidents/${id}`);
    return response.incident;
  },

  async acknowledge(id: string): Promise<Incident> {
    const response = await apiRequest<{ incident: Incident }>(`/incidents/${id}/acknowledge`, {
      method: 'POST',
    });
    return response.incident;
  },

  async resolve(id: string): Promise<Incident> {
    const response = await apiRequest<{ incident: Incident }>(`/incidents/${id}/resolve`, {
      method: 'POST',
    });
    return response.incident;
  },
};
