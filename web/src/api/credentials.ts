import { apiClient } from './client';
import type { CredentialDetailDto, CredentialDto, CredentialInput, CredentialUsage } from '@/types/credentials';
import type { ListPage } from '@/types/pagination';

export const credentialsApi = {
  list(params: { usage?: CredentialUsage } = {}) {
    const query = new URLSearchParams({ pageSize: '200' });
    if (params.usage) query.set('usage', params.usage);
    return apiClient.get<ListPage<CredentialDto>>(`/credentials?${query}`).then((result) => result.items);
  },
  listPage(params: { page?: number; pageSize?: number; q?: string; usage?: CredentialUsage } = {}) {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([name, value]) => { if (value !== undefined && value !== '') query.set(name, String(value)); });
    return apiClient.get<ListPage<CredentialDto>>(`/credentials${query.size ? `?${query}` : ''}`);
  },
  create(input: CredentialInput) {
    return apiClient.post<CredentialDto>('/credentials', input);
  },
  update(id: string, input: CredentialInput) {
    return apiClient.put<CredentialDto>(`/credentials/${encodeURIComponent(id)}`, input);
  },
  get(id: string) {
    return apiClient.get<CredentialDetailDto>(`/credentials/${encodeURIComponent(id)}`);
  },
  secret(id: string) {
    return apiClient.get<{ id: string; type: string; username: string; password?: string; privateKey?: string; passphrase?: string }>(`/credentials/${encodeURIComponent(id)}/secret`);
  },
  delete(id: string) {
    return apiClient.delete<void>(`/credentials/${encodeURIComponent(id)}`);
  },
};
