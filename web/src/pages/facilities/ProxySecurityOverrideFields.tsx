import { FormField, Input, Select } from '@/components/ui';
import { useI18n } from '@/i18n';
import type {
  IpAccessOverrideMode,
  ReverseProxySecurityPolicy,
  SecurityOverrideMode,
} from '@/types/applications';

function parseLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function cleanSecurityPolicy(policy?: ReverseProxySecurityPolicy): ReverseProxySecurityPolicy | undefined {
  if (!policy) return undefined;
  const out: ReverseProxySecurityPolicy = {};
  if (policy.securityHeaders?.mode === 'off') {
    out.securityHeaders = { mode: 'off' };
  } else if (policy.securityHeaders?.mode === 'custom') {
    out.securityHeaders = {
      mode: 'custom',
      xContentTypeOptions: policy.securityHeaders.xContentTypeOptions ?? '',
      xFrameOptions: policy.securityHeaders.xFrameOptions ?? '',
      referrerPolicy: policy.securityHeaders.referrerPolicy ?? '',
      permissionsPolicy: (policy.securityHeaders.permissionsPolicy ?? '').trim(),
      contentSecurityPolicy: (policy.securityHeaders.contentSecurityPolicy ?? '').trim(),
    };
  }
  if (policy.rateLimit?.mode === 'off') {
    out.rateLimit = { mode: 'off' };
  } else if (policy.rateLimit?.mode === 'custom') {
    out.rateLimit = {
      mode: 'custom',
      requestsPerSecond: Number(policy.rateLimit.requestsPerSecond ?? 0) || 0,
      burst: Number(policy.rateLimit.burst ?? 0) || 0,
      maxConnections: Number(policy.rateLimit.maxConnections ?? 0) || 0,
    };
  }
  if (policy.ipAccess?.mode === 'off') {
    out.ipAccess = { mode: 'off', entries: [] };
  } else if (policy.ipAccess?.mode === 'allowlist' || policy.ipAccess?.mode === 'denylist') {
    out.ipAccess = {
      mode: policy.ipAccess.mode,
      entries: (policy.ipAccess.entries ?? []).map((item) => item.trim()).filter(Boolean),
    };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function ProxySecurityOverrideFields({
  value,
  disabled,
  onChange,
}: {
  value?: ReverseProxySecurityPolicy;
  disabled?: boolean;
  onChange: (next?: ReverseProxySecurityPolicy) => void;
}) {
  const { t } = useI18n();
  const headersMode = (value?.securityHeaders?.mode || 'inherit') as SecurityOverrideMode;
  const rateMode = (value?.rateLimit?.mode || 'inherit') as SecurityOverrideMode;
  const ipMode = (value?.ipAccess?.mode || 'inherit') as IpAccessOverrideMode;

  const update = (patch: Partial<ReverseProxySecurityPolicy>) => {
    const merged: ReverseProxySecurityPolicy = { ...(value ?? {}), ...patch };
    onChange(cleanSecurityPolicy(merged));
  };

  return (
    <div className="fac-stack">
      <p className="fac-muted">{t('proxySecurity.override.hint')}</p>

      <div className="fac-form-grid fac-form-grid--two">
        <FormField label={t('proxySecurity.override.headersMode')}>
          <Select
            value={headersMode}
            disabled={disabled}
            onChange={(event) => {
              const mode = event.target.value as SecurityOverrideMode;
              if (mode === 'inherit') {
                update({ securityHeaders: undefined });
              } else if (mode === 'off') {
                update({ securityHeaders: { mode: 'off' } });
              } else {
                update({
                  securityHeaders: {
                    mode: 'custom',
                    xContentTypeOptions: value?.securityHeaders?.xContentTypeOptions ?? 'nosniff',
                    xFrameOptions: value?.securityHeaders?.xFrameOptions ?? 'SAMEORIGIN',
                    referrerPolicy: value?.securityHeaders?.referrerPolicy ?? 'strict-origin-when-cross-origin',
                    permissionsPolicy: value?.securityHeaders?.permissionsPolicy ?? '',
                    contentSecurityPolicy: value?.securityHeaders?.contentSecurityPolicy ?? '',
                  },
                });
              }
            }}
            options={[
              { value: 'inherit', label: t('proxySecurity.override.inherit') },
              { value: 'off', label: t('proxySecurity.override.off') },
              { value: 'custom', label: t('proxySecurity.override.custom') },
            ]}
          />
        </FormField>

        <FormField label={t('proxySecurity.override.rateLimitMode')}>
          <Select
            value={rateMode}
            disabled={disabled}
            onChange={(event) => {
              const mode = event.target.value as SecurityOverrideMode;
              if (mode === 'inherit') {
                update({ rateLimit: undefined });
              } else if (mode === 'off') {
                update({ rateLimit: { mode: 'off' } });
              } else {
                update({
                  rateLimit: {
                    mode: 'custom',
                    requestsPerSecond: value?.rateLimit?.requestsPerSecond ?? 20,
                    burst: value?.rateLimit?.burst ?? 40,
                    maxConnections: value?.rateLimit?.maxConnections ?? 50,
                  },
                });
              }
            }}
            options={[
              { value: 'inherit', label: t('proxySecurity.override.inherit') },
              { value: 'off', label: t('proxySecurity.override.off') },
              { value: 'custom', label: t('proxySecurity.override.custom') },
            ]}
          />
        </FormField>
      </div>

      {headersMode === 'custom' ? (
        <div className="fac-form-grid fac-form-grid--two">
          <FormField label={t('proxySecurity.settings.xcto')}>
            <Select
              value={value?.securityHeaders?.xContentTypeOptions ?? ''}
              disabled={disabled}
              onChange={(event) => update({ securityHeaders: { ...(value?.securityHeaders ?? { mode: 'custom' }), mode: 'custom', xContentTypeOptions: event.target.value } })}
              options={[
                { value: '', label: t('proxySecurity.settings.optionOff') },
                { value: 'nosniff', label: 'nosniff' },
              ]}
            />
          </FormField>
          <FormField label={t('proxySecurity.settings.xfo')}>
            <Select
              value={value?.securityHeaders?.xFrameOptions ?? ''}
              disabled={disabled}
              onChange={(event) => update({ securityHeaders: { ...(value?.securityHeaders ?? { mode: 'custom' }), mode: 'custom', xFrameOptions: event.target.value } })}
              options={[
                { value: '', label: t('proxySecurity.settings.optionOff') },
                { value: 'SAMEORIGIN', label: 'SAMEORIGIN' },
                { value: 'DENY', label: 'DENY' },
              ]}
            />
          </FormField>
          <FormField label={t('proxySecurity.settings.referrerPolicy')}>
            <Select
              value={value?.securityHeaders?.referrerPolicy ?? ''}
              disabled={disabled}
              onChange={(event) => update({ securityHeaders: { ...(value?.securityHeaders ?? { mode: 'custom' }), mode: 'custom', referrerPolicy: event.target.value } })}
              options={[
                { value: '', label: t('proxySecurity.settings.optionOff') },
                { value: 'strict-origin-when-cross-origin', label: 'strict-origin-when-cross-origin' },
                { value: 'no-referrer', label: 'no-referrer' },
                { value: 'same-origin', label: 'same-origin' },
                { value: 'strict-origin', label: 'strict-origin' },
              ]}
            />
          </FormField>
          <FormField label={t('proxySecurity.settings.permissionsPolicy')}>
            <Input
              value={value?.securityHeaders?.permissionsPolicy ?? ''}
              disabled={disabled}
              placeholder="geolocation=(), microphone=()"
              onChange={(event) => update({ securityHeaders: { ...(value?.securityHeaders ?? { mode: 'custom' }), mode: 'custom', permissionsPolicy: event.target.value } })}
            />
          </FormField>
          <FormField label={t('proxySecurity.settings.csp')}>
            <Input
              value={value?.securityHeaders?.contentSecurityPolicy ?? ''}
              disabled={disabled}
              placeholder="default-src 'self'"
              onChange={(event) => update({ securityHeaders: { ...(value?.securityHeaders ?? { mode: 'custom' }), mode: 'custom', contentSecurityPolicy: event.target.value } })}
            />
          </FormField>
        </div>
      ) : null}

      {rateMode === 'custom' ? (
        <div className="fac-form-grid fac-form-grid--two">
          <FormField label={t('proxySecurity.settings.rps')}>
            <Input
              type="number"
              min={0}
              max={100000}
              value={String(value?.rateLimit?.requestsPerSecond ?? 0)}
              disabled={disabled}
              onChange={(event) => update({ rateLimit: { ...(value?.rateLimit ?? { mode: 'custom' }), mode: 'custom', requestsPerSecond: Number(event.target.value) || 0 } })}
            />
          </FormField>
          <FormField label={t('proxySecurity.settings.burst')}>
            <Input
              type="number"
              min={0}
              max={100000}
              value={String(value?.rateLimit?.burst ?? 0)}
              disabled={disabled}
              onChange={(event) => update({ rateLimit: { ...(value?.rateLimit ?? { mode: 'custom' }), mode: 'custom', burst: Number(event.target.value) || 0 } })}
            />
          </FormField>
          <FormField label={t('proxySecurity.settings.maxConns')}>
            <Input
              type="number"
              min={0}
              max={10000}
              value={String(value?.rateLimit?.maxConnections ?? 0)}
              disabled={disabled}
              onChange={(event) => update({ rateLimit: { ...(value?.rateLimit ?? { mode: 'custom' }), mode: 'custom', maxConnections: Number(event.target.value) || 0 } })}
            />
          </FormField>
        </div>
      ) : null}

      <FormField label={t('proxySecurity.override.ipAccessMode')}>
        <Select
          value={ipMode}
          disabled={disabled}
          onChange={(event) => {
            const mode = event.target.value as IpAccessOverrideMode;
            if (mode === 'inherit') {
              update({ ipAccess: undefined });
            } else if (mode === 'off') {
              update({ ipAccess: { mode: 'off', entries: [] } });
            } else {
              update({ ipAccess: { mode, entries: value?.ipAccess?.entries ?? [] } });
            }
          }}
          options={[
            { value: 'inherit', label: t('proxySecurity.override.inherit') },
            { value: 'off', label: t('proxySecurity.override.off') },
            { value: 'allowlist', label: t('proxySecurity.settings.ipAccessAllowlist') },
            { value: 'denylist', label: t('proxySecurity.settings.ipAccessDenylist') },
          ]}
        />
      </FormField>

      {ipMode === 'allowlist' || ipMode === 'denylist' ? (
        <FormField label={t('proxySecurity.settings.ipAccessEntries')} hint={t('proxySecurity.settings.ipAccessHint')}>
          <textarea
            className="fac-rp-textarea"
            rows={4}
            spellCheck={false}
            disabled={disabled}
            placeholder={t('proxySecurity.settings.ipAccessPlaceholder')}
            value={(value?.ipAccess?.entries ?? []).join('\n')}
            onChange={(event) => update({ ipAccess: { mode: ipMode, entries: parseLines(event.target.value) } })}
          />
        </FormField>
      ) : null}
    </div>
  );
}
