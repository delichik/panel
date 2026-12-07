export type ImageRegistryScheme = 'https' | 'http';

export interface ImageRegistryDto {
  id: string;
  name: string;
  prefix: string;
  isDefault: boolean;
  scheme: ImageRegistryScheme;
  insecureSkipVerify: boolean;
  caCertPem: string;
  credentialId: string;
  credentialName?: string;
  credentialUsername?: string;
  mirrorEndpoint: string;
  mirrorScheme: ImageRegistryScheme;
  mirrorInsecureSkipVerify: boolean;
  mirrorCaCertPem: string;
  mirrorCredentialId: string;
  mirrorCredentialName?: string;
  mirrorCredentialUsername?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ImageRegistrySaveInput {
  name: string;
  prefix: string;
  scheme: ImageRegistryScheme;
  insecureSkipVerify: boolean;
  caCertPem: string;
  credentialId: string;
  mirrorEndpoint: string;
  mirrorScheme: ImageRegistryScheme;
  mirrorInsecureSkipVerify: boolean;
  mirrorCaCertPem: string;
  mirrorCredentialId: string;
}

export interface ImageRegistryEndpointTestResult {
  ok: boolean;
  endpoint: string;
  scheme: string;
  authenticated: boolean;
  latencyMs: number;
  error?: string;
}

export interface ImageRegistryTestResult {
  ok: boolean;
  primary: ImageRegistryEndpointTestResult;
  mirror?: ImageRegistryEndpointTestResult;
}
