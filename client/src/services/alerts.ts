import { apiRequest } from '@/services/api';
import type {
  AlertDeliveryStatus,
  AlertRecord,
  AlertStatus,
  AlertType,
  Paginated,
} from '@/types/api';

export interface ListAlertsParams {
  page?: number;
  limit?: number;
  status?: AlertStatus;
  type?: AlertType;
  serviceId?: string;
}

function toQueryString(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : '';
}

export const alertsApi = {
  async deliveryStatus(): Promise<AlertDeliveryStatus> {
    const response = await apiRequest<{ delivery: AlertDeliveryStatus }>('/alerts/status');
    return response.delivery;
  },

  async list(params: ListAlertsParams = {}): Promise<Paginated<AlertRecord>> {
    return apiRequest<Paginated<AlertRecord>>(
      `/alerts${toQueryString({
        page: params.page,
        limit: params.limit,
        status: params.status,
        type: params.type,
        serviceId: params.serviceId,
      })}`,
    );
  },

  async sendTest(): Promise<AlertRecord> {
    const response = await apiRequest<{ alert: AlertRecord }>('/alerts/test', { method: 'POST' });
    return response.alert;
  },
};
