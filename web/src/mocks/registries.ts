import type { ImageRegistryDto, ImageRegistrySaveInput, ImageRegistryTestResult } from '@/types/registries';
import { mockCredentials } from './servers';

export let mockImageRegistries: ImageRegistryDto[] = [
  {
    id: 'reg_docker_io',
    name: 'Docker Hub',
    prefix: 'docker.io',
    isDefault: true,
    scheme: 'https',
    insecureSkipVerify: false,
    caCertPem: '',
    credentialId: '',
    mirrorEndpoint: '',
    mirrorScheme: 'https',
    mirrorInsecureSkipVerify: false,
    mirrorCaCertPem: '',
    mirrorCredentialId: '',
    createdAt: '2026-07-20T08:00:00.000Z',
    updatedAt: '2026-07-20T08:00:00.000Z',
  },
  {
    id: 'reg_ghcr_org',
    name: 'GHCR Organization',
    prefix: 'ghcr.io/example',
    isDefault: false,
    scheme: 'https',
    insecureSkipVerify: false,
    caCertPem: '',
    credentialId: 'cred-ops-password',
    credentialName: 'Ops password fallback',
    credentialUsername: 'ops',
    mirrorEndpoint: '',
    mirrorScheme: 'https',
    mirrorInsecureSkipVerify: false,
    mirrorCaCertPem: '',
    mirrorCredentialId: '',
    createdAt: '2026-07-21T08:00:00.000Z',
    updatedAt: '2026-07-21T08:00:00.000Z',
  },
];

function hydrateRegistry(item: ImageRegistryDto): ImageRegistryDto {
  const cred = item.credentialId ? mockCredentials.find((c) => c.id === item.credentialId) : undefined;
  const mirrorCred = item.mirrorCredentialId ? mockCredentials.find((c) => c.id === item.mirrorCredentialId) : undefined;
  return {
    ...item,
    credentialName: cred?.name,
    credentialUsername: cred?.username,
    mirrorCredentialName: mirrorCred?.name,
    mirrorCredentialUsername: mirrorCred?.username,
  };
}

export function listMockImageRegistries(): ImageRegistryDto[] {
  return mockImageRegistries.map(hydrateRegistry);
}

export function getMockImageRegistry(id: string): ImageRegistryDto | null {
  const found = mockImageRegistries.find((item) => item.id === id);
  return found ? hydrateRegistry(found) : null;
}

export function createMockImageRegistry(input: ImageRegistrySaveInput): ImageRegistryDto {
  const now = new Date().toISOString();
  const created: ImageRegistryDto = {
    id: `reg_${Date.now()}`,
    name: input.name.trim(),
    prefix: input.prefix.trim().toLowerCase(),
    isDefault: false,
    scheme: input.scheme || 'https',
    insecureSkipVerify: Boolean(input.insecureSkipVerify),
    caCertPem: input.caCertPem || '',
    credentialId: input.credentialId || '',
    mirrorEndpoint: '',
    mirrorScheme: 'https',
    mirrorInsecureSkipVerify: false,
    mirrorCaCertPem: '',
    mirrorCredentialId: '',
    createdAt: now,
    updatedAt: now,
  };
  mockImageRegistries = [...mockImageRegistries, created];
  return hydrateRegistry(created);
}

export function updateMockImageRegistry(id: string, input: ImageRegistrySaveInput): ImageRegistryDto | null {
  let saved: ImageRegistryDto | null = null;
  mockImageRegistries = mockImageRegistries.map((item) => {
    if (item.id !== id) return item;
    saved = {
      ...item,
      name: input.name.trim() || item.name,
      prefix: item.isDefault ? item.prefix : input.prefix.trim().toLowerCase(),
      scheme: input.scheme || 'https',
      insecureSkipVerify: Boolean(input.insecureSkipVerify),
      caCertPem: input.caCertPem || '',
      credentialId: input.credentialId || '',
      mirrorEndpoint: item.isDefault ? (input.mirrorEndpoint || '').trim().toLowerCase() : '',
      mirrorScheme: item.isDefault ? (input.mirrorScheme || 'https') : 'https',
      mirrorInsecureSkipVerify: item.isDefault ? Boolean(input.mirrorInsecureSkipVerify) : false,
      mirrorCaCertPem: item.isDefault ? (input.mirrorCaCertPem || '') : '',
      mirrorCredentialId: item.isDefault ? (input.mirrorCredentialId || '') : '',
      updatedAt: new Date().toISOString(),
    };
    return saved;
  });
  return saved ? hydrateRegistry(saved) : null;
}

export function deleteMockImageRegistry(id: string): 'deleted' | 'default' | 'missing' {
  const found = mockImageRegistries.find((item) => item.id === id);
  if (!found) return 'missing';
  if (found.isDefault) return 'default';
  mockImageRegistries = mockImageRegistries.filter((item) => item.id !== id);
  return 'deleted';
}

export function testMockImageRegistry(id: string): ImageRegistryTestResult | null {
  const found = mockImageRegistries.find((item) => item.id === id);
  if (!found) return null;
  const primary = {
    ok: true,
    endpoint: found.prefix === 'docker.io' ? 'registry-1.docker.io' : found.prefix.split('/')[0]!,
    scheme: found.scheme,
    authenticated: Boolean(found.credentialId),
    latencyMs: 42,
  };
  if (found.isDefault && found.mirrorEndpoint) {
    return {
      ok: true,
      primary,
      mirror: {
        ok: true,
        endpoint: found.mirrorEndpoint,
        scheme: found.mirrorScheme,
        authenticated: Boolean(found.mirrorCredentialId),
        latencyMs: 18,
      },
    };
  }
  return { ok: true, primary };
}
