import type { LifecycleOperation } from '@/types/applications';
import type { FacilityDeployment, ReverseProxyConfig } from '@/types/facilityApps';
import { operationStageLabel, operationStatusLabel, type TranslateFn } from '@/pages/applications/statusText';

const FAILED_STATUSES = new Set(['failed', 'failed_retryable', 'cancelled', 'needs_attention']);

export interface GatewayFailure {
  serverId?: string;
  serverName?: string;
  status?: string;
  stage?: string;
  code?: string;
  error?: string;
  detail?: string;
  updatedAt?: string;
}

function describeOperation(operation: LifecycleOperation, deployment?: FacilityDeployment): GatewayFailure | null {
  const error = operation.error?.trim() ?? '';
  const detail = operation.errorDetail?.trim() ?? '';
  const code = operation.errorCode?.trim() ?? '';
  if (!error && !detail && !code && !FAILED_STATUSES.has(operation.status)) return null;
  return {
    serverId: deployment?.serverId,
    serverName: deployment?.serverName,
    status: operation.status,
    stage: operation.stage?.trim() || undefined,
    code: code || undefined,
    error: error || undefined,
    detail: detail && detail !== error ? detail : undefined,
    updatedAt: operation.updatedAt,
  };
}

/** One node's failed deployment, if its latest operation carries a failure. */
export function gatewayDeploymentFailure(deployment: FacilityDeployment): GatewayFailure | null {
  return deployment.operation ? describeOperation(deployment.operation, deployment) : null;
}

/**
 * The actual failure behind a stopped gateway reconcile. Prefer the aggregate
 * operation selected by the backend, then the newest failed node, and finally
 * the persisted configuration error. Returns null when nothing was recorded.
 */
export function gatewayReconcileFailure(config: Pick<ReverseProxyConfig, 'lastError' | 'deployments' | 'operation'> | null | undefined): GatewayFailure | null {
  if (!config) return null;
  const deployments = config.deployments ?? [];
  if (config.operation) {
    const matched = deployments.find((deployment) => deployment.operation?.id === config.operation?.id);
    if (matched) {
      const failure = gatewayDeploymentFailure(matched);
      if (failure) return failure;
    }
    const failure = describeOperation(config.operation);
    if (failure) return failure;
  }
  const failures = deployments
    .map(gatewayDeploymentFailure)
    .filter((failure): failure is GatewayFailure => failure !== null)
    .sort((left, right) => (right.updatedAt ?? '').localeCompare(left.updatedAt ?? ''));
  if (failures.length > 0) return failures[0];
  const lastError = config.lastError?.trim();
  return lastError ? { error: lastError } : null;
}

/** Concise, localized node + step + reason line for alert bodies. */
export function gatewayFailureMessage(failure: GatewayFailure, t: TranslateFn): string {
  // Keep the summary and the first meaningful output line together: the former
  // often says only "exited with code 1", while the latter names the real cause.
  const detailLine = failure.detail?.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  const reason = failure.error && detailLine && !failure.error.includes(detailLine)
    ? `${failure.error}: ${detailLine}`
    : failure.error
      || detailLine
      || failure.code
      || (failure.status ? operationStatusLabel(failure.status, t) : '');
  const parts = [
    failure.serverName || failure.serverId,
    failure.stage ? operationStageLabel(failure.stage, t) : undefined,
    reason,
  ].filter((part): part is string => Boolean(part && part.trim()));
  const line = parts.join(' · ');
  return line.length > 360 ? `${line.slice(0, 357)}…` : line;
}
