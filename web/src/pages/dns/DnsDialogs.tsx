import { useEffect, useState } from 'react';
import { useI18n } from '@/i18n';
import { Button, Dialog, FormField, InfoBar, Input, Select, Switch, useToast } from '@/components/ui';
import { dnsApi } from '@/api/dns';
import type { DnsDomainDto, DnsDomainInput, DnsRecordDto, DnsRecordInput } from '@/types/dns';
import {
  normalizeRecordName,
  validateDnsDomainForm,
  validateDnsRecordForm,
  type FieldErrors,
} from './model';

const PROVIDER_OPTIONS = [{ value: 'cloudflare', label: 'Cloudflare' }];

export const RECORD_TYPE_OPTIONS = [
  { value: 'A', label: 'A' },
  { value: 'AAAA', label: 'AAAA' },
  { value: 'CNAME', label: 'CNAME' },
  { value: 'TXT', label: 'TXT' },
  { value: 'MX', label: 'MX' },
  { value: 'SRV', label: 'SRV' },
  { value: 'CAA', label: 'CAA' },
  { value: 'NS', label: 'NS' },
];

const PROXIED_TYPES = new Set(['A', 'AAAA', 'CNAME']);

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

export interface DomainFormDialogProps {
  open: boolean;
  /** Which flow the dialog is in; `domain` is required for edit. */
  mode: 'create' | 'edit';
  domain?: DnsDomainDto | null;
  onOpenChange: (open: boolean) => void;
  onSaved: (domain: DnsDomainDto, mode: 'create' | 'edit') => void;
}

/**
 * Create / edit DNS domain dialog. Provider is fixed to Cloudflare; creating
 * requires an API token, editing keeps the stored token when the field is left
 * blank. Validation is local first; server failures stay inside the dialog.
 */
export function DomainFormDialog({ open, mode, domain, onOpenChange, onSaved }: DomainFormDialogProps) {
  const { t } = useI18n();
  const toast = useToast();
  const [name, setName] = useState('');
  const [apiToken, setApiToken] = useState('');
  const [touched, setTouched] = useState<{ name?: boolean; apiToken?: boolean }>({});
  const [serverError, setServerError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(domain?.name ?? '');
    setApiToken('');
    setTouched({});
    setServerError('');
    setSaving(false);
  }, [open, domain, mode]);

  const errors: FieldErrors = validateDnsDomainForm({ name });
  if (mode === 'create' && !apiToken.trim()) errors.apiToken = 'dnsPage.validationTokenRequired';
  const valid = Object.keys(errors).length === 0;
  const visibleErrors: FieldErrors = {
    ...(touched.name && errors.name ? { name: errors.name } : {}),
    ...(touched.apiToken && errors.apiToken ? { apiToken: errors.apiToken } : {}),
  };

  function handleOpenChange(next: boolean) {
    if (saving) return;
    onOpenChange(next);
  }

  async function handleSubmit() {
    if (saving) return;
    if (!valid) {
      setTouched({ name: true, apiToken: true });
      return;
    }
    setSaving(true);
    setServerError('');
    const token = apiToken.trim();
    const input: DnsDomainInput = {
      name: name.trim(),
      provider: 'cloudflare',
      ...(token ? { apiToken: token } : {}),
    };
    try {
      const saved = mode === 'create'
        ? await dnsApi.createDomain(input)
        : await dnsApi.updateDomain(domain?.id ?? '', input);
      toast.success(t(mode === 'create' ? 'dnsPage.domainCreated' : 'dnsPage.domainUpdated'));
      onSaved(saved, mode);
    } catch (error) {
      const message = errorMessage(error, t('common.saveFailed'));
      setServerError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={handleOpenChange}
      title={t(mode === 'create' ? 'dnsPage.addDomain' : 'dnsPage.editDomain')}
      description={t('dnsPage.domainFormHint')}
      closeLabel={t('common.close')}
      dismissible={!saving}
      closeOnBackdrop={!saving}
      footer={
        <div className="page-dialog-actions">
          <Button variant="secondary" disabled={saving} onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" loading={saving} disabled={!valid} onClick={() => void handleSubmit()}>
            {t(mode === 'create' ? 'common.create' : 'common.save')}
          </Button>
        </div>
      }
    >
      <div className="page-form-stack">
        {serverError ? <InfoBar tone="danger" title={t('common.saveFailed')}>{serverError}</InfoBar> : null}
        <FormField label={t('dnsPage.domainName')} required error={visibleErrors.name ? t(visibleErrors.name) : ''}>
          <Input
            value={name}
            placeholder="example.com"
            autoComplete="off"
            spellCheck={false}
            invalid={Boolean(visibleErrors.name)}
            onBlur={() => setTouched((prev) => ({ ...prev, name: true }))}
            onChange={(event) => {
              setName(event.target.value);
              setTouched((prev) => ({ ...prev, name: true }));
              setServerError('');
            }}
          />
        </FormField>
        <FormField label={t('dnsPage.provider')} hint={t('dnsPage.cloudflareNoAccount')}>
          <Select
            value="cloudflare"
            options={PROVIDER_OPTIONS}
            onChange={() => {
              /* Provider is fixed to Cloudflare for now. */
            }}
          />
        </FormField>
        <FormField
          label={t('dnsPage.apiToken')}
          required={mode === 'create'}
          hint={mode === 'edit' ? t('dnsPage.blankTokenKeepsCurrent') : undefined}
          error={visibleErrors.apiToken ? t(visibleErrors.apiToken) : ''}
        >
          <Input
            type="password"
            value={apiToken}
            autoComplete="new-password"
            spellCheck={false}
            invalid={Boolean(visibleErrors.apiToken)}
            onBlur={() => setTouched((prev) => ({ ...prev, apiToken: true }))}
            onChange={(event) => {
              setApiToken(event.target.value);
              setTouched((prev) => ({ ...prev, apiToken: true }));
              setServerError('');
            }}
          />
        </FormField>
      </div>
    </Dialog>
  );
}

export interface RecordFormDialogProps {
  open: boolean;
  domain: DnsDomainDto | null;
  /** `null` creates a record; an existing record switches the dialog to edit. */
  record: DnsRecordDto | null;
  onOpenChange: (open: boolean) => void;
  onSaved: (record: DnsRecordDto, mode: 'create' | 'edit') => void;
}

interface RecordFormState {
  type: string;
  name: string;
  value: string;
  ttl: string;
  proxied: boolean;
}

function initialRecordForm(record: DnsRecordDto | null): RecordFormState {
  if (record) {
    return {
      type: record.type,
      name: record.name,
      value: record.value,
      ttl: String(record.ttl ?? ''),
      proxied: Boolean(record.proxied),
    };
  }
  return { type: 'A', name: '@', value: '', ttl: '300', proxied: false };
}

/**
 * Create / edit DNS record dialog. Type, name and content are validated
 * locally; an empty TTL falls back to 300; proxying is only offered for
 * A/AAAA/CNAME. Server failures keep the dialog open with the user's input.
 */
export function RecordFormDialog({ open, domain, record, onOpenChange, onSaved }: RecordFormDialogProps) {
  const { t } = useI18n();
  const toast = useToast();
  const [form, setForm] = useState<RecordFormState>(() => initialRecordForm(record));
  const [touched, setTouched] = useState<{ type?: boolean; name?: boolean; value?: boolean; ttl?: boolean }>({});
  const [serverError, setServerError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm(initialRecordForm(record));
    setTouched({});
    setServerError('');
    setSaving(false);
  }, [open, record, domain]);

  const editing = Boolean(record);
  const baseErrors = validateDnsRecordForm({ type: form.type, name: form.name, value: form.value });
  const ttlText = form.ttl.trim();
  const ttlValid = ttlText === '' || (/^\d+$/.test(ttlText) && Number(ttlText) >= 0);
  const errors: FieldErrors = {
    ...baseErrors,
    ...(ttlValid ? {} : { ttl: 'dnsPage.validationTtl' }),
  };
  const visibleErrors: FieldErrors = {
    ...(touched.type && errors.type ? { type: errors.type } : {}),
    ...(touched.name && errors.name ? { name: errors.name } : {}),
    ...(touched.value && errors.value ? { value: errors.value } : {}),
    ...(touched.ttl && errors.ttl ? { ttl: errors.ttl } : {}),
  };
  const valid = Object.keys(errors).length === 0;
  const proxiedEligible = PROXIED_TYPES.has(form.type);

  function patch(next: Partial<RecordFormState>) {
    setForm((previous) => ({ ...previous, ...next }));
    setServerError('');
  }

  function touch(field: 'type' | 'name' | 'value' | 'ttl') {
    setTouched((previous) => (previous[field] ? previous : { ...previous, [field]: true }));
  }

  function handleOpenChange(next: boolean) {
    if (saving) return;
    onOpenChange(next);
  }

  async function handleSubmit() {
    if (saving || !domain) return;
    if (!valid) {
      setTouched({ type: true, name: true, value: true, ttl: true });
      return;
    }
    setSaving(true);
    setServerError('');
    const input: DnsRecordInput = {
      type: form.type,
      name: normalizeRecordName(form.name),
      value: form.value.trim(),
      ttl: ttlText === '' ? 300 : Number(ttlText),
      ...(proxiedEligible ? { proxied: form.proxied } : {}),
    };
    try {
      const saved = record
        ? await dnsApi.updateRecord(domain.id, record.id, input)
        : await dnsApi.createRecord(domain.id, input);
      toast.success(t(editing ? 'dnsPage.recordUpdated' : 'dnsPage.recordCreated'));
      onSaved(saved, editing ? 'edit' : 'create');
    } catch (error) {
      const message = errorMessage(error, t('common.saveFailed'));
      setServerError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={handleOpenChange}
      title={t(editing ? 'dnsPage.editRecord' : 'dnsPage.addRecord')}
      description={domain ? `${domain.name} · ${t('dnsPage.recordsHint')}` : undefined}
      closeLabel={t('common.close')}
      dismissible={!saving}
      closeOnBackdrop={!saving}
      footer={
        <div className="page-dialog-actions">
          <Button variant="secondary" disabled={saving} onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" loading={saving} disabled={!valid} onClick={() => void handleSubmit()}>
            {t(editing ? 'common.save' : 'common.create')}
          </Button>
        </div>
      }
    >
      <div className="page-form-stack">
        {serverError ? <InfoBar tone="danger" title={t('common.saveFailed')}>{serverError}</InfoBar> : null}
        <div className="dns-form-grid">
          <FormField label={t('common.type')} required error={visibleErrors.type ? t(visibleErrors.type) : ''}>
            <Select
              value={form.type}
              options={RECORD_TYPE_OPTIONS}
              invalid={Boolean(visibleErrors.type)}
              onBlur={() => touch('type')}
              onChange={(event) => {
                const type = event.target.value;
                touch('type');
                patch({ type, ...(PROXIED_TYPES.has(type) ? {} : { proxied: false }) });
              }}
            />
          </FormField>
          <FormField label={t('dnsPage.recordName')} required error={visibleErrors.name ? t(visibleErrors.name) : ''}>
            <Input
              value={form.name}
              placeholder={t('dnsPage.recordNamePlaceholder')}
              autoComplete="off"
              spellCheck={false}
              invalid={Boolean(visibleErrors.name)}
              onBlur={() => touch('name')}
              onChange={(event) => {
                touch('name');
                patch({ name: event.target.value });
              }}
            />
          </FormField>
        </div>
        <FormField label={t('dnsPage.content')} required error={visibleErrors.value ? t(visibleErrors.value) : ''}>
          <Input
            value={form.value}
            autoComplete="off"
            spellCheck={false}
            invalid={Boolean(visibleErrors.value)}
            onBlur={() => touch('value')}
            onChange={(event) => {
              touch('value');
              patch({ value: event.target.value });
            }}
          />
        </FormField>
        <div className="dns-form-grid">
          <FormField label={t('dnsPage.ttl')} hint={t('dnsPage.ttlHint')} error={visibleErrors.ttl ? t(visibleErrors.ttl) : ''}>
            <Input
              type="number"
              inputMode="numeric"
              min={0}
              step={1}
              value={form.ttl}
              invalid={Boolean(visibleErrors.ttl)}
              onBlur={() => touch('ttl')}
              onChange={(event) => {
                touch('ttl');
                patch({ ttl: event.target.value });
              }}
            />
          </FormField>
          <FormField label={t('dnsPage.proxyMode')} hint={t('dnsPage.proxyHint')}>
            <Switch
              checked={proxiedEligible && form.proxied}
              disabled={!proxiedEligible}
              label={t('dnsPage.proxied')}
              onChange={(checked) => patch({ proxied: checked })}
            />
          </FormField>
        </div>
      </div>
    </Dialog>
  );
}
