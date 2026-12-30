import { useEffect, useId, useState } from 'react';
import { RefreshCw } from '@/icons';
import {
  Badge,
  Button,
  ConfirmDialog,
  InfoBar,
  RadioGroup,
  Skeleton,
  StatusBadge,
  Switch,
  emitErrorDialog,
  useToast,
} from '@/components/ui';
import type { StatusTone } from '@/components/ui/statusTone';
import { useI18n } from '@/i18n';
import { reverseProxyFacilityApi } from '@/api/facilityApps';
import type { ConfigRecord, GatewayAuthStatus } from '@/types/facilityApps';
import './GatewayAuthSection.css';

export interface GatewayAuthValue {
  authEnabled?: boolean;
  authVer?: number;
  authStrictOffline?: boolean;
}

export interface GatewayAuthSectionProps {
  value: GatewayAuthValue;
  onChange: (patch: GatewayAuthValue) => void;
  /** Backend only accepts platform authentication when HTTPS is actually effective. */
  effectiveHttps: boolean;
  disabled?: boolean;
  /** Domain of an already-saved config record; omit for unsaved/new domains. */
  savedDomain?: string;
  /** Already-translated validation message shown below the switch. */
  error?: string;
  /** Called with the bumped record after forced invalidation succeeds. */
  onInvalidated?: (record: ConfigRecord) => void;
}

function messageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return fallback;
}

function nodeTone(status: string): StatusTone {
  switch (status) {
    case 'active':
      return 'success';
    case 'syncing':
      return 'info';
    case 'incompatible':
    case 'offline':
      return 'warning';
    case 'failed':
      return 'danger';
    default:
      return 'neutral';
  }
}

/**
 * Shared "Platform access authentication" block for facility-domain records and
 * application reverse-proxy rules. The auth policy version is echoed back on
 * save; only forced invalidation bumps it (server-side).
 */
export function GatewayAuthSection({
  value,
  onChange,
  effectiveHttps,
  disabled = false,
  savedDomain,
  error,
  onInvalidated,
}: GatewayAuthSectionProps) {
  const { t } = useI18n();
  const toast = useToast();
  const rawId = useId();
  const radioName = `gateway-auth-offline-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const authEnabled = value.authEnabled === true;
  const strictOffline = value.authStrictOffline === true;

  const [status, setStatus] = useState<GatewayAuthStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [invalidating, setInvalidating] = useState(false);

  useEffect(() => {
    if (!savedDomain) {
      setStatus(null);
      setStatusError('');
      setStatusLoading(false);
      return;
    }
    let active = true;
    setStatus((previous) => (previous && previous.domain === savedDomain ? previous : null));
    setStatusLoading(true);
    setStatusError('');
    reverseProxyFacilityApi
      .getGatewayAuthStatus(savedDomain)
      .then((next) => {
        if (active) setStatus(next);
      })
      .catch((loadError: unknown) => {
        if (!active) return;
        setStatus(null);
        setStatusError(messageOf(loadError, t('common.operationFailed')));
      })
      .finally(() => {
        if (active) setStatusLoading(false);
      });
    return () => {
      active = false;
    };
  }, [savedDomain, refreshKey, t]);

  function nodeLabel(statusValue: string): string {
    switch (statusValue) {
      case 'active':
        return t('gatewayAuth.node.active');
      case 'syncing':
        return t('gatewayAuth.node.syncing');
      case 'incompatible':
        return t('gatewayAuth.node.incompatible');
      case 'offline':
        return t('gatewayAuth.node.offline');
      case 'failed':
        return t('gatewayAuth.node.failed');
      default:
        return statusValue;
    }
  }

  async function confirmInvalidate() {
    if (!savedDomain || invalidating) return;
    setInvalidating(true);
    try {
      const updated = await reverseProxyFacilityApi.invalidateGatewayAuth(savedDomain);
      onInvalidated?.(updated);
      setConfirmOpen(false);
      setRefreshKey((key) => key + 1);
      toast.success(t('gatewayAuth.invalidated'));
    } catch (invalidateError) {
      emitErrorDialog({
        title: t('gatewayAuth.invalidateFailed'),
        message: messageOf(invalidateError, t('common.operationFailed')),
        error: invalidateError,
      });
    } finally {
      setInvalidating(false);
    }
  }

  return (
    <>
      <div className="gw-auth">
        <Switch
          checked={authEnabled}
          onChange={(checked) => onChange({ authEnabled: checked })}
          label={t('gatewayAuth.enabled')}
          description={t('gatewayAuth.enabledHint')}
          disabled={disabled || !effectiveHttps}
        />
        {!effectiveHttps ? <InfoBar tone="warning">{t('gatewayAuth.httpsRequired')}</InfoBar> : null}
        {error ? (
          <p className="gw-auth__error" role="alert">
            {error}
          </p>
        ) : null}

        {authEnabled ? (
          <div className="gw-auth__policy">
            <div className="gw-auth__policy-head">
              <span className="gw-auth__policy-title">{t('gatewayAuth.offlinePolicy')}</span>
              <span className="gw-auth__hint">{t('gatewayAuth.offlinePolicyHint')}</span>
            </div>
            <RadioGroup
              name={radioName}
              value={strictOffline ? 'strict' : 'grace'}
              onChange={(next) => onChange({ authStrictOffline: next === 'strict' })}
              options={[
                {
                  value: 'grace',
                  label: t('gatewayAuth.offline.grace'),
                  description: t('gatewayAuth.offline.graceHint'),
                  disabled,
                },
                {
                  value: 'strict',
                  label: t('gatewayAuth.offline.strict'),
                  description: t('gatewayAuth.offline.strictHint'),
                  disabled,
                },
              ]}
              aria-label={t('gatewayAuth.offlinePolicy')}
            />
          </div>
        ) : null}

        <div className="gw-auth__saved">
          {savedDomain ? (
            <>
              <div className="gw-auth__saved-head">
                <div className="gw-auth__saved-heading">
                  <strong className="gw-auth__policy-title">{t('gatewayAuth.savedTitle')}</strong>
                  <code className="gw-auth__domain">{savedDomain}</code>
                </div>
                <div className="gw-auth__saved-actions">
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<RefreshCw size={14} aria-hidden="true" />}
                    loading={statusLoading}
                    disabled={disabled}
                    onClick={() => setRefreshKey((key) => key + 1)}
                  >
                    {t('gatewayAuth.refreshStatus')}
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={disabled || invalidating}
                    onClick={() => setConfirmOpen(true)}
                  >
                    {t('gatewayAuth.invalidate')}
                  </Button>
                </div>
              </div>
              <p className="gw-auth__hint">{t('gatewayAuth.nodeStatusSavedHint')}</p>

              {statusError ? (
                <InfoBar tone="danger" title={t('gatewayAuth.statusLoadFailed')}>
                  <div className="gw-auth__error-row">
                    <span>{statusError}</span>
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={statusLoading}
                      onClick={() => setRefreshKey((key) => key + 1)}
                    >
                      {t('common.retry')}
                    </Button>
                  </div>
                </InfoBar>
              ) : statusLoading && !status ? (
                <Skeleton lines={2} />
              ) : status ? (
                <>
                  <p className="gw-auth__meta">
                    {t('gatewayAuth.status.version', { version: String(status.authVer) })}
                    {' · '}
                    {status.authEnabled ? t('gatewayAuth.status.on') : t('gatewayAuth.status.off')}
                    {' · '}
                    {status.strictOffline ? t('gatewayAuth.offline.strict') : t('gatewayAuth.offline.grace')}
                  </p>
                  <div className="gw-auth__nodes-block">
                    <span className="gw-auth__policy-title">{t('gatewayAuth.nodesTitle')}</span>
                    {status.nodes.length === 0 ? (
                      <p className="gw-auth__hint">{t('gatewayAuth.node.empty')}</p>
                    ) : (
                      <ul className="gw-auth__nodes">
                        {status.nodes.map((node) => {
                          const behind =
                            typeof node.appliedAuthVer === 'number' && node.appliedAuthVer < status.authVer;
                          return (
                            <li key={node.serverId} className="gw-auth__node">
                              <div className="gw-auth__node-head">
                                <span className="gw-auth__node-name">{node.serverName || node.serverId}</span>
                                <span className="gw-auth__node-id">{node.serverId}</span>
                              </div>
                              <div className="gw-auth__node-badges">
                                {behind ? (
                                  <Badge tone="warning">
                                    {t('gatewayAuth.node.lagging', {
                                      applied: String(node.appliedAuthVer),
                                      current: String(status.authVer),
                                    })}
                                  </Badge>
                                ) : null}
                                <StatusBadge
                                  status={node.status}
                                  label={nodeLabel(node.status)}
                                  tone={nodeTone(node.status)}
                                />
                              </div>
                              {node.detail ? <p className="gw-auth__node-detail">{node.detail}</p> : null}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                </>
              ) : null}
            </>
          ) : (
            <p className="gw-auth__hint">{t('gatewayAuth.saveDomainFirst')}</p>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={(open) => {
          if (!open && !invalidating) setConfirmOpen(false);
        }}
        title={t('gatewayAuth.invalidateConfirmTitle')}
        description={t('gatewayAuth.invalidateConfirmDescription', { domain: savedDomain ?? '' })}
        confirmLabel={t('gatewayAuth.invalidate')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={invalidating}
        onConfirm={confirmInvalidate}
      />
    </>
  );
}

export default GatewayAuthSection;
