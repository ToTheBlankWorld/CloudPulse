import { apiRequest } from '@/services/api';
import type { CheckResult, Incident, Paginated, Service, ServiceStatus } from '@/types/api';

export interface CheckRunResponse {
  service: Service;
  check: CheckResult;
  incidentOpened: Incident | null;
  incidentResolved: Incident | null;
}

export interface ListServicesParams {
  page?: number;
  limit?: number;
  search?: string;
  status?: ServiceStatus | 'all';
  enabled?: 'true' | 'false' | 'all';
  sort?: 'createdAt' | 'name' | 'status' | 'lastCheckAt' | 'url';
  order?: 'asc' | 'desc';
}

export interface ServiceInput {
  name: string;
  url: string;
  intervalSec: number;
  timeoutMs: number;
  slowThresholdMs: number;
  monitoringEnabled: boolean;
}

export type ServiceUpdateInput = Partial<ServiceInput>;

function toQueryString(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '' && value !== 'all') search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : '';
}

export const servicesApi = {
  async list(params: ListServicesParams = {}): Promise<Paginated<Service>> {
    const query = toQueryString({
      page: params.page,
      limit: params.limit,
      search: params.search,
      status: params.status,
      enabled: params.enabled,
      sort: params.sort,
      order: params.order,
    });
    return apiRequest<Paginated<Service>>(`/services${query}`);
  },

  async get(id: string): Promise<Service> {
    const response = await apiRequest<{ service: Service }>(`/services/${id}`);
    return response.service;
  },

  async create(input: ServiceInput): Promise<Service> {
    const response = await apiRequest<{ service: Service }>('/services', {
      method: 'POST',
      body: input,
    });
    return response.service;
  },

  async update(id: string, input: ServiceUpdateInput): Promise<Service> {
    const response = await apiRequest<{ service: Service }>(`/services/${id}`, {
      method: 'PATCH',
      body: input,
    });
    return response.service;
  },

  async remove(id: string): Promise<void> {
    await apiRequest<void>(`/services/${id}`, { method: 'DELETE' });
  },

  async checkNow(id: string): Promise<CheckRunResponse> {
    return apiRequest<CheckRunResponse>(`/services/${id}/check`, {
      method: 'POST',
    });
  },
};

export function isServiceStatus(value: string): value is ServiceStatus {
  return ['unknown', 'operational', 'degraded', 'down', 'paused'].includes(value);
}
