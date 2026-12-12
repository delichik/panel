import { apiClient } from './client';
import type { ImageRegistryDto, ImageRegistrySaveInput, ImageRegistryTestResult } from '@/types/registries';
import type { ListPage } from '@/types/pagination';

export const registriesApi = {
  list() {
    const query = new URLSearchParams({ pageSize: '200' });
    return apiClient.get<ListPage<ImageRegistryDto>>(`/image-registries?${query}`).then((result) => result.items);
  },
  listPage(params: { page?: number; pageSize?: number; q?: string } = {}) {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([name, value]) => {
      if (value !== undefined && value !== '') query.set(name, String(value));
    });
    return apiClient.get<ListPage<ImageRegistryDto>>(`/image-registries${query.size ? `?${query}` : ''}`);
  },
  get(id: string) {
    return apiClient.get<ImageRegistryDto>(`/image-registries/${encodeURIComponent(id)}`);
  },
  create(input: ImageRegistrySaveInput) {
    return apiClient.post<ImageRegistryDto>('/image-registries', input);
  },
  update(id: string, input: ImageRegistrySaveInput) {
    return apiClient.put<ImageRegistryDto>(`/image-registries/${encodeURIComponent(id)}`, input);
  },
  remove(id: string) {
    return apiClient.delete<{ deleted: boolean }>(`/image-registries/${encodeURIComponent(id)}`);
  },
  test(id: string) {
    return apiClient.post<ImageRegistryTestResult>(`/image-registries/${encodeURIComponent(id)}/test`, {});
  },
};
