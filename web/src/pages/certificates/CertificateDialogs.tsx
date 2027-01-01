import { useEffect, useId, useMemo, useRef } from 'react';
import { FileDown, Plus, Trash2 } from '@/icons';
import { useI18n } from '@/i18n';
import {
  Badge,
  Button,
  CodeEditor,
  Dialog,
  FormField,
  IconButton,
  InfoBar,
  Input,
  Select,
  Switch,
  Tabs,
} from '@/components/ui';
import type { ImportPreflightDto, KeyAssetType } from '@/types/keyAssets';
import type { FieldErrors } from './model';
import { validateIssueCertificateForm, validateKeyAssetForm, validateSelfSignedForm } from './model';
import { appendEntry, cleanEntries, removeEntry } from './formHelpers';
import { assetImportHasCertificate, type AssetImportMaterialTab } from './assetImportEditor';

/** Move focus to the first invalid field after a failed submit (interaction-model §3). */
function focusFirstInvalid(form: HTMLFormElement | null) {
  if (!form) return;
  const flagged = form.querySelector<HTMLElement>('[aria-invalid="true"]');
  const focusable = flagged?.matches('input, select, textarea, button, [tabindex]')
    ? flagged
    : flagged?.querySelector<HTMLElement>('input, select, textarea, button, [tabindex]') ??
      form.querySelector<HTMLElement>('.ui-field.is-invalid input, .ui-field.is-invalid select, .ui-field.is-invalid textarea');
  focusable?.focus();
}

export interface SelectOptionItem {
  value: string;
  label: string;
}

export interface IssueFormState {
  name: string;
  domainId: string;
  includeRoot: boolean;
  includeWildcard: boolean;
  subdomains: string[];
}

export interface SelfFormState {
  name: string;
  caId: string;
  commonName: string;
  dnsNames: string[];
  ipAddresses: string[];
  years: string;
  days: string;
}

export type AssetAlgorithm = 'ed25519' | 'rsa';

export interface AssetFormState {
  type: KeyAssetType;
  name: string;
  parentAssetId: string;
  commonName: string;
  dnsNames: string[];
  ipAddresses: string[];
  algorithm: AssetAlgorithm;
  keySize: string;
  /** CA validity in years (CA dialog only). */
  years: string;
  /** TLS validity in days (TLS dialog only). */
  days: string;
  comment: string;
  certificatePem: string;
  privateKeyPem: string;
  publicKey: string;
  password: string;
}

export type AssetDialogKind = 'asset-ca' | 'asset-tls' | 'asset-ssh' | 'asset-import';

/** Shared list editor for subdomains / DNS names / IP addresses. */
function StringListEditor({
  label,
  values,
  placeholder,
  addLabel,
  error,
  disabled,
  onChange,
}: {
  label: string;
  values: string[];
  placeholder?: string;
  addLabel: string;
  error?: string;
  disabled?: boolean;
  onChange: (values: string[]) => void;
}) {
  const { t } = useI18n();
  return (
    <FormField label={label} error={error}>
      <div className="cert-entry-list">
        {values.map((value, index) => (
          <div className="cert-entry-row" key={index}>
            <Input
              value={value}
              placeholder={placeholder}
              aria-label={`${label} ${index + 1}`}
              disabled={disabled}
              onChange={(event) => {
                const next = values.slice();
                next[index] = event.target.value;
                onChange(next);
              }}
            />
            <IconButton
              type="button"
              variant="ghost"
              label={t('common.delete')}
              icon={<Trash2 aria-hidden="true" />}
              disabled={disabled || values.length <= 1}
              onClick={() => onChange(removeEntry(values, index))}
            />
          </div>
        ))}
        <div className="cert-entry-add">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            icon={<Plus aria-hidden="true" />}
            disabled={disabled}
            onClick={() => onChange(appendEntry(values))}
          >
            {addLabel}
          </Button>
        </div>
      </div>
    </FormField>
  );
}

/* ── Issue / reissue certificate ─────────────────────────────────────────── */

export interface IssueDialogProps {
  open: boolean;
  editing: boolean;
  form: IssueFormState;
  errors: FieldErrors;
  domainOptions: SelectOptionItem[];
  coverage: string[];
  saving: boolean;
  onChange: (patch: Partial<IssueFormState>) => void;
  onClearError: (field: string) => void;
  onSubmit: () => void;
  onClose: () => void;
}

export function IssueDialog({
  open,
  editing,
  form,
  errors,
  domainOptions,
  coverage,
  saving,
  onChange,
  onClearError,
  onSubmit,
  onClose,
}: IssueDialogProps) {
  const { t } = useI18n();
  const formId = useId();
  const title = editing ? t('certificatesPage.adjustReissue') : t('certificatesPage.issue');
  const errorOf = (field: string) => (errors[field] ? t(errors[field]) : undefined);
  const formRef = useRef<HTMLFormElement | null>(null);
  // Required fields keep the primary action disabled until the form is valid (UI-CERT-003).
  const invalid = Object.keys(validateIssueCertificateForm({ name: form.name, domainId: form.domainId, coverage })).length > 0;
  useEffect(() => {
    if (open && Object.keys(errors).length > 0) focusFirstInvalid(formRef.current);
  }, [errors, open]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={title}
      closeLabel={t('common.close')}
      dismissible={!saving}
      size="lg"
      footer={
        <div className="page-dialog-actions">
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form={formId} variant="primary" loading={saving} disabled={domainOptions.length === 0 || invalid}>
            {title}
          </Button>
        </div>
      }
    >
      <form
        id={formId}
        ref={formRef}
        className="page-form-stack"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        {domainOptions.length === 0 ? (
          <InfoBar tone="warning" title={t('certificatesPage.noDomainsHint')} />
        ) : null}
        <div className="cert-form-grid">
          <FormField label={t('common.name')} required error={errorOf('name')}>
            <Input
              value={form.name}
              autoComplete="off"
              invalid={Boolean(errors.name)}
              disabled={saving}
              onChange={(event) => {
                onChange({ name: event.target.value });
                onClearError('name');
              }}
            />
          </FormField>
          <FormField label={t('routes.dns.title')} required error={errorOf('domainId')}>
            <Select
              value={form.domainId}
              options={domainOptions}
              placeholder={t('certificatesPage.selectPlaceholder')}
              invalid={Boolean(errors.domainId)}
              disabled={saving || domainOptions.length === 0}
              onChange={(event) => {
                onChange({ domainId: event.target.value });
                onClearError('domainId');
                onClearError('coverage');
              }}
            />
          </FormField>
        </div>

        <div className="cert-switch-row">
          <Switch
            id="cert-issue-root"
            checked={form.includeRoot}
            disabled={saving}
            label={t('certificatesPage.rootDomain')}
            onChange={(checked) => {
              onChange({ includeRoot: checked });
              onClearError('coverage');
            }}
          />
          <Switch
            id="cert-issue-wildcard"
            checked={form.includeWildcard}
            disabled={saving}
            label={t('certificatesPage.wildcardDomain')}
            onChange={(checked) => {
              onChange({ includeWildcard: checked });
              onClearError('coverage');
            }}
          />
        </div>

        <StringListEditor
          label={t('certificatesPage.subdomains')}
          values={form.subdomains}
          placeholder={t('certificatesPage.subdomainPlaceholder')}
          addLabel={t('certificatesPage.addSubdomain')}
          error={errorOf('coverage')}
          disabled={saving}
          onChange={(values) => {
            onChange({ subdomains: values });
            onClearError('coverage');
          }}
        />

        <InfoBar tone="info" title={t('certificatesPage.coveragePreview')}>
          {coverage.length ? (
            <div className="cert-coverage-list">
              {coverage.map((domain) => (
                <Badge key={domain} tone="info" size="sm">
                  {domain}
                </Badge>
              ))}
            </div>
          ) : (
            <span>{t('certificatesPage.coverageEmpty')}</span>
          )}
        </InfoBar>
      </form>
    </Dialog>
  );
}

/* ── Self-signed CA / leaf ───────────────────────────────────────────────── */

export interface SelfDialogProps {
  open: boolean;
  kind: 'self-ca' | 'self-leaf';
  form: SelfFormState;
  errors: FieldErrors;
  caOptions: SelectOptionItem[];
  saving: boolean;
  onChange: (patch: Partial<SelfFormState>) => void;
  onClearError: (field: string) => void;
  onSubmit: () => void;
  onClose: () => void;
}

export function SelfSignedDialog({
  open,
  kind,
  form,
  errors,
  caOptions,
  saving,
  onChange,
  onClearError,
  onSubmit,
  onClose,
}: SelfDialogProps) {
  const { t } = useI18n();
  const formId = useId();
  const isLeaf = kind === 'self-leaf';
  const title = isLeaf ? t('certificatesPage.generateLeaf') : t('certificatesPage.generateCa');
  const errorOf = (field: string) => (errors[field] ? t(errors[field]) : undefined);
  const formRef = useRef<HTMLFormElement | null>(null);
  const localErrors = validateSelfSignedForm({
    name: form.name,
    commonName: form.commonName,
    caId: form.caId,
    requireCa: isLeaf,
  });
  if (isLeaf) {
    const days = Number(form.days);
    if (!Number.isInteger(days) || days < 1 || days > 3650) localErrors.days = 'certificatesPage.validationDays';
    if (!cleanEntries(form.dnsNames).length && !cleanEntries(form.ipAddresses).length) {
      localErrors.dnsNames = 'certificatesPage.validationIdentityRequired';
    }
  } else {
    const years = Number(form.years);
    if (!Number.isInteger(years) || years < 1 || years > 30) localErrors.years = 'certificatesPage.validationYears';
  }
  const invalid = Object.keys(localErrors).length > 0;
  useEffect(() => {
    if (open && Object.keys(errors).length > 0) focusFirstInvalid(formRef.current);
  }, [errors, open]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={title}
      closeLabel={t('common.close')}
      dismissible={!saving}
      size="lg"
      footer={
        <div className="page-dialog-actions">
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form={formId} variant="primary" loading={saving} disabled={(isLeaf && caOptions.length === 0) || invalid}>
            {t('common.create')}
          </Button>
        </div>
      }
    >
      <form
        id={formId}
        ref={formRef}
        className="page-form-stack"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        {isLeaf && caOptions.length === 0 ? (
          <InfoBar tone="warning" title={t('certificatesPage.noCaHint')} />
        ) : null}
        <div className="cert-form-grid">
          <FormField label={t('common.name')} required error={errorOf('name')}>
            <Input
              value={form.name}
              autoComplete="off"
              invalid={Boolean(errors.name)}
              disabled={saving}
              onChange={(event) => {
                onChange({ name: event.target.value });
                onClearError('name');
              }}
            />
          </FormField>
          {isLeaf ? (
            <FormField label={t('certificatesPage.kindCa')} required error={errorOf('caId')}>
              <Select
                value={form.caId}
                options={caOptions}
                placeholder={t('certificatesPage.selectPlaceholder')}
                invalid={Boolean(errors.caId)}
                disabled={saving || caOptions.length === 0}
                onChange={(event) => {
                  onChange({ caId: event.target.value });
                  onClearError('caId');
                }}
              />
            </FormField>
          ) : null}
          <FormField label={t('certificatesPage.commonName')} required error={errorOf('commonName')} className={isLeaf ? 'cert-span-2' : undefined}>
            <Input
              value={form.commonName}
              autoComplete="off"
              invalid={Boolean(errors.commonName)}
              disabled={saving}
              onChange={(event) => {
                onChange({ commonName: event.target.value });
                onClearError('commonName');
              }}
            />
          </FormField>
          {isLeaf ? (
            <FormField label={t('certificatesPage.days')} required error={errorOf('days')}>
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                step={1}
                value={form.days}
                invalid={Boolean(errors.days)}
                disabled={saving}
                onChange={(event) => {
                  onChange({ days: event.target.value });
                  onClearError('days');
                }}
              />
            </FormField>
          ) : (
            <FormField label={t('certificatesPage.years')} required error={errorOf('years')}>
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                step={1}
                value={form.years}
                invalid={Boolean(errors.years)}
                disabled={saving}
                onChange={(event) => {
                  onChange({ years: event.target.value });
                  onClearError('years');
                }}
              />
            </FormField>
          )}
        </div>

        {isLeaf ? (
          <>
            <StringListEditor
              label={t('certificatesPage.dnsNames')}
              values={form.dnsNames}
              placeholder="app.example.com"
              addLabel={t('certificatesPage.addDnsName')}
              error={errorOf('dnsNames')}
              disabled={saving}
              onChange={(values) => {
                onChange({ dnsNames: values });
                onClearError('dnsNames');
              }}
            />
            <StringListEditor
              label={t('certificatesPage.ipAddresses')}
              values={form.ipAddresses}
              placeholder="10.0.0.10"
              addLabel={t('certificatesPage.addIpAddress')}
              error={errorOf('ipAddresses')}
              disabled={saving}
              onChange={(values) => {
                onChange({ ipAddresses: values });
                onClearError('ipAddresses');
              }}
            />
          </>
        ) : null}
      </form>
    </Dialog>
  );
}

/* ── Key assets: generate CA / TLS / SSH and single import ────────────────── */

export interface AssetDialogProps {
  open: boolean;
  kind: AssetDialogKind;
  form: AssetFormState;
  errors: FieldErrors;
  caOptions: SelectOptionItem[];
  saving: boolean;
  actionError: string;
  materialTab: AssetImportMaterialTab;
  onChange: (patch: Partial<AssetFormState>) => void;
  onClearError: (field: string) => void;
  onMaterialTabChange: (tab: AssetImportMaterialTab) => void;
  onSubmit: () => void;
  onClose: () => void;
}

export function AssetDialog({
  open,
  kind,
  form,
  errors,
  caOptions,
  saving,
  actionError,
  materialTab,
  onChange,
  onClearError,
  onMaterialTabChange,
  onSubmit,
  onClose,
}: AssetDialogProps) {
  const { t, locale } = useI18n();
  const formId = useId();
  // Tabs re-measures whenever its `tabs` prop identity changes; keep it stable
  // across unrelated re-renders (e.g. typing in the editor) to avoid a loop.
  const materialTabs = useMemo(
    () => [
      { value: 'privateKey', label: t('certificatesPage.privateKeyPem') },
      { value: 'certificate', label: t('certificatesPage.certificatePem') },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locale],
  );
  const isImport = kind === 'asset-import';
  const errorOf = (field: string) => (errors[field] ? t(errors[field]) : undefined);

  const effectiveType: KeyAssetType =
    kind === 'asset-ca' ? 'ca_certificate' : kind === 'asset-tls' ? 'tls_certificate' : kind === 'asset-ssh' ? 'ssh_key_pair' : form.type;
  const isSsh = effectiveType === 'ssh_key_pair';
  const isTls = effectiveType === 'tls_certificate';
  const needsCommonName = !isSsh;
  const needsParent = isTls;
  const formRef = useRef<HTMLFormElement | null>(null);
  // Required fields keep the primary action disabled until the form is valid (UI-CERT-005/009).
  const localErrors = validateKeyAssetForm({
    name: form.name,
    commonName: form.commonName,
    requireCommonName: needsCommonName,
    parentAssetId: form.parentAssetId,
    requireParent: needsParent,
  });
  const keySize = Number(form.keySize);
  if (form.algorithm === 'rsa' && (!Number.isInteger(keySize) || keySize < 1024 || keySize > 8192)) {
    localErrors.keySize = 'certificatesPage.validationKeySize';
  }
  if (kind === 'asset-ca') {
    const years = Number(form.years);
    if (!Number.isInteger(years) || years < 1 || years > 30) localErrors.years = 'certificatesPage.validationYears';
  }
  if (kind === 'asset-tls') {
    const days = Number(form.days);
    if (!Number.isInteger(days) || days < 1 || days > 3650) localErrors.days = 'certificatesPage.validationDays';
  }
  const invalid = Object.keys(localErrors).length > 0;
  useEffect(() => {
    if (open && Object.keys(errors).length > 0) focusFirstInvalid(formRef.current);
  }, [errors, open]);
  const algorithmOptions: SelectOptionItem[] = [
    { value: 'ed25519', label: 'Ed25519' },
    { value: 'rsa', label: 'RSA' },
  ];
  const typeOptions: SelectOptionItem[] = [
    { value: 'ca_certificate', label: t('certificatesPage.assetCa') },
    { value: 'tls_certificate', label: t('certificatesPage.assetTls') },
    { value: 'ssh_key_pair', label: t('certificatesPage.assetSsh') },
  ];
  const showMaterial = isImport && assetImportHasCertificate(effectiveType);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={isImport ? t('certificatesPage.importAsset') : t('certificatesPage.assetForm')}
      closeLabel={t('common.close')}
      dismissible={!saving}
      size="lg"
      footer={
        <div className="page-dialog-actions">
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form={formId} variant="primary" loading={saving} disabled={invalid}>
            {t('common.save')}
          </Button>
        </div>
      }
    >
      <form
        id={formId}
        ref={formRef}
        className="page-form-stack"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        {actionError ? (
          <InfoBar tone="danger" title={t('common.saveFailed')}>
            <p>{actionError}</p>
          </InfoBar>
        ) : null}
        {isImport ? (
          <div className="cert-form-grid">
            <FormField label={t('common.type')} required error={errorOf('type')}>
              <Select
                value={form.type}
                options={typeOptions}
                disabled={saving}
                invalid={Boolean(errors.type)}
                onChange={(event) => {
                  onChange({ type: event.target.value as KeyAssetType });
                  onClearError('type');
                  onClearError('commonName');
                  onClearError('parentAssetId');
                }}
              />
            </FormField>
            <FormField label={t('common.name')} required error={errorOf('name')}>
              <Input
                value={form.name}
                autoComplete="off"
                invalid={Boolean(errors.name)}
                disabled={saving}
                onChange={(event) => {
                  onChange({ name: event.target.value });
                  onClearError('name');
                }}
              />
            </FormField>
          </div>
        ) : (
          <div className="cert-form-grid">
            <FormField label={t('common.name')} required error={errorOf('name')}>
              <Input
                value={form.name}
                autoComplete="off"
                invalid={Boolean(errors.name)}
                disabled={saving}
                onChange={(event) => {
                  onChange({ name: event.target.value });
                  onClearError('name');
                }}
              />
            </FormField>
            {needsParent ? (
              <FormField label={t('certificatesPage.kindCa')} required error={errorOf('parentAssetId')}>
                <Select
                  value={form.parentAssetId}
                  options={caOptions}
                  placeholder={t('certificatesPage.selectPlaceholder')}
                  invalid={Boolean(errors.parentAssetId)}
                  disabled={saving || caOptions.length === 0}
                  onChange={(event) => {
                    onChange({ parentAssetId: event.target.value });
                    onClearError('parentAssetId');
                  }}
                />
              </FormField>
            ) : null}
          </div>
        )}

        {isImport && needsParent ? (
          <FormField label={t('certificatesPage.kindCa')} required error={errorOf('parentAssetId')}>
            <Select
              value={form.parentAssetId}
              options={caOptions}
              placeholder={t('certificatesPage.selectPlaceholder')}
              invalid={Boolean(errors.parentAssetId)}
              disabled={saving || caOptions.length === 0}
              onChange={(event) => {
                onChange({ parentAssetId: event.target.value });
                onClearError('parentAssetId');
              }}
            />
          </FormField>
        ) : null}
        {needsParent && caOptions.length === 0 ? (
          <InfoBar tone="warning" title={t('certificatesPage.noCaHint')} />
        ) : null}

        {needsCommonName ? (
          <FormField label={t('certificatesPage.commonName')} required error={errorOf('commonName')}>
            <Input
              value={form.commonName}
              autoComplete="off"
              invalid={Boolean(errors.commonName)}
              disabled={saving}
              onChange={(event) => {
                onChange({ commonName: event.target.value });
                onClearError('commonName');
              }}
            />
          </FormField>
        ) : null}

        <div className="cert-form-grid">
          <FormField label={t('certificatesPage.algorithm')} required>
            <Select
              value={form.algorithm}
              options={algorithmOptions}
              disabled={saving}
              onChange={(event) => {
                onChange({ algorithm: event.target.value as AssetAlgorithm });
                onClearError('keySize');
              }}
            />
          </FormField>
          {form.algorithm === 'rsa' ? (
            <FormField label={t('certificatesPage.keySize')} required error={errorOf('keySize')}>
              <Input
                type="number"
                inputMode="numeric"
                min={1024}
                max={8192}
                step={1024}
                value={form.keySize}
                invalid={Boolean(errors.keySize)}
                disabled={saving}
                onChange={(event) => {
                  onChange({ keySize: event.target.value });
                  onClearError('keySize');
                }}
              />
            </FormField>
          ) : null}
          {kind === 'asset-ca' ? (
            <FormField label={t('certificatesPage.years')} required error={errorOf('years')}>
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                max={100}
                step={1}
                value={form.years}
                invalid={Boolean(errors.years)}
                disabled={saving}
                onChange={(event) => {
                  onChange({ years: event.target.value });
                  onClearError('years');
                }}
              />
            </FormField>
          ) : null}
          {kind === 'asset-tls' ? (
            <FormField label={t('certificatesPage.days')} required error={errorOf('days')}>
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                max={3650}
                step={1}
                value={form.days}
                invalid={Boolean(errors.days)}
                disabled={saving}
                onChange={(event) => {
                  onChange({ days: event.target.value });
                  onClearError('days');
                }}
              />
            </FormField>
          ) : null}
        </div>

        {kind === 'asset-ssh' ? (
          <FormField label={t('certificatesPage.comment')} optional>
            <Input
              value={form.comment}
              autoComplete="off"
              maxLength={255}
              disabled={saving}
              onChange={(event) => onChange({ comment: event.target.value })}
            />
          </FormField>
        ) : null}

        {kind === 'asset-tls' ? (
          <>
            <StringListEditor
              label={t('certificatesPage.dnsNames')}
              values={form.dnsNames}
              placeholder="app.example.com"
              addLabel={t('certificatesPage.addDnsName')}
              error={errorOf('dnsNames')}
              disabled={saving}
              onChange={(values) => {
                onChange({ dnsNames: values });
                onClearError('dnsNames');
              }}
            />
            <StringListEditor
              label={t('certificatesPage.ipAddresses')}
              values={form.ipAddresses}
              placeholder="10.0.0.10"
              addLabel={t('certificatesPage.addIpAddress')}
              error={errorOf('ipAddresses')}
              disabled={saving}
              onChange={(values) => {
                onChange({ ipAddresses: values });
                onClearError('ipAddresses');
              }}
            />
          </>
        ) : null}

        {isImport && !showMaterial ? (
          <FormField
            label={t('certificatesPage.privateKeyPem')}
            hint={t('certificatesPage.importMaterialHint')}
          >
            <CodeEditor
              value={form.privateKeyPem}
              onChange={(value) => onChange({ privateKeyPem: value })}
              language="plain"
              minHeight={160}
              height={200}
              ariaLabel={t('certificatesPage.privateKeyPem')}
              placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
            />
          </FormField>
        ) : null}

        {showMaterial ? (
          <div className="cert-material">
            <Tabs
              ariaLabel={t('certificatesPage.importMaterial')}
              value={materialTab}
              onChange={(value) => onMaterialTabChange(value === 'certificate' ? 'certificate' : 'privateKey')}
              tabs={materialTabs}
            />
            {materialTab === 'privateKey' ? (
              <FormField label={t('certificatesPage.privateKeyPem')} hint={t('certificatesPage.importMaterialHint')}>
                <CodeEditor
                  value={form.privateKeyPem}
                  onChange={(value) => onChange({ privateKeyPem: value })}
                  language="plain"
                  minHeight={160}
                  height={200}
                  ariaLabel={t('certificatesPage.privateKeyPem')}
                  placeholder="-----BEGIN PRIVATE KEY-----"
                />
              </FormField>
            ) : (
              <FormField label={t('certificatesPage.certificatePem')} hint={t('certificatesPage.importMaterialHint')}>
                <CodeEditor
                  value={form.certificatePem}
                  onChange={(value) => onChange({ certificatePem: value })}
                  language="plain"
                  minHeight={160}
                  height={200}
                  ariaLabel={t('certificatesPage.certificatePem')}
                  placeholder="-----BEGIN CERTIFICATE-----"
                />
              </FormField>
            )}
          </div>
        ) : null}
      </form>
    </Dialog>
  );
}

/* ── Export key assets ───────────────────────────────────────────────────── */

export interface ExportDialogProps {
  open: boolean;
  /** Name of the single selected asset, or null when exporting every user asset. */
  targetName: string | null;
  password: string;
  error?: string;
  saving: boolean;
  onChangePassword: (value: string) => void;
  onSubmit: () => void;
  onClose: () => void;
}

export function ExportDialog({
  open,
  targetName,
  password,
  error,
  saving,
  onChangePassword,
  onSubmit,
  onClose,
}: ExportDialogProps) {
  const { t } = useI18n();
  const formId = useId();
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={t('certificatesPage.exportAsset')}
      closeLabel={t('common.close')}
      dismissible={!saving}
      size="md"
      footer={
        <div className="page-dialog-actions">
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form={formId} variant="primary" loading={saving}>
            {t('certificatesPage.exportAsset')}
          </Button>
        </div>
      }
    >
      <form
        id={formId}
        className="page-form-stack"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <InfoBar tone="info" title={t('certificatesPage.exportScope')}>
          <p>{targetName ? t('certificatesPage.exportScopeSingle', { name: targetName }) : t('certificatesPage.exportScopeAll')}</p>
        </InfoBar>
        <FormField
          label={t('certificatesPage.archivePassword')}
          required
          error={error ? t(error) : undefined}
          hint={t('certificatesPage.exportPasswordHint')}
        >
          <Input
            type="password"
            autoComplete="new-password"
            value={password}
            invalid={Boolean(error)}
            disabled={saving}
            onChange={(event) => onChangePassword(event.target.value)}
          />
        </FormField>
        <p className="cert-form-note">{t('certificatesPage.exportHint')}</p>
      </form>
    </Dialog>
  );
}

/* ── Encrypted archive batch import (preflight + execute) ────────────────── */

export interface ImportDialogProps {
  open: boolean;
  file: File | null;
  password: string;
  errors: FieldErrors;
  plan: ImportPreflightDto | null;
  saving: boolean;
  actionError: string;
  onFileChange: (file: File | null) => void;
  onPasswordChange: (value: string) => void;
  onClearError: (field: string) => void;
  onPreflight: () => void;
  onRequestExecute: () => void;
  onClose: () => void;
}

const IMPORT_ACCEPT =
  '.zip,.tar,.tar.gz,.tgz,.gz,.panel-key-assets,application/zip,application/x-tar,application/gzip,application/octet-stream';

export function ImportDialog({
  open,
  file,
  password,
  errors,
  plan,
  saving,
  actionError,
  onFileChange,
  onPasswordChange,
  onClearError,
  onPreflight,
  onRequestExecute,
  onClose,
}: ImportDialogProps) {
  const { t } = useI18n();
  const errorOf = (field: string) => (errors[field] ? t(errors[field]) : undefined);
  const canPreflight = Boolean(file) && Boolean(password) && !saving;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={t('certificatesPage.batchImport')}
      description={t('certificatesPage.batchImportHint')}
      closeLabel={t('common.close')}
      dismissible={!saving}
      size="lg"
      footer={
        <div className="page-dialog-actions">
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
            {t('common.cancel')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            icon={<FileDown aria-hidden="true" />}
            loading={saving && !plan}
            disabled={!canPreflight}
            onClick={onPreflight}
          >
            {t('certificatesPage.preflightImport')}
          </Button>
          {plan ? (
            <Button
              type="button"
              variant={plan.requiresDangerConfirm ? 'danger' : 'primary'}
              loading={saving}
              onClick={onRequestExecute}
            >
              {t('certificatesPage.executeImport')}
            </Button>
          ) : null}
        </div>
      }
    >
      <div className="page-form-stack">
        {actionError ? (
          <InfoBar tone="danger" title={t('certificatesPage.importPreflightFailed')}>
            <p>{actionError}</p>
          </InfoBar>
        ) : null}
        <FormField
          label={t('certificatesPage.importArchive')}
          required
          error={errorOf('archive')}
          hint={t('certificatesPage.importArchiveHint')}
        >
          <input
            type="file"
            className="cert-file-input"
            accept={IMPORT_ACCEPT}
            disabled={saving}
            aria-label={t('certificatesPage.importArchive')}
            onChange={(event) => {
              onFileChange(event.target.files?.[0] ?? null);
              onClearError('archive');
            }}
          />
        </FormField>
        <p className="cert-file-name" aria-live="polite">
          {file ? file.name : t('certificatesPage.chooseImportArchive')}
        </p>
        <FormField
          label={t('certificatesPage.archivePassword')}
          required
          error={errorOf('password')}
          hint={t('certificatesPage.importPasswordHint')}
        >
          <Input
            type="password"
            autoComplete="off"
            value={password}
            invalid={Boolean(errors.password)}
            disabled={saving}
            onChange={(event) => {
              onPasswordChange(event.target.value);
              onClearError('password');
            }}
          />
        </FormField>

        {plan ? (
          <section className="cert-import-plan" aria-live="polite">
            <h3 className="cert-section-title">{t('certificatesPage.importPlan')}</h3>
            <dl className="cert-plan-stats">
              <div>
                <dt>{t('certificatesPage.importTotal')}</dt>
                <dd>{plan.summary.totalAssets}</dd>
              </div>
              <div>
                <dt>{t('certificatesPage.assetCa')}</dt>
                <dd>{plan.summary.caCount}</dd>
              </div>
              <div>
                <dt>{t('certificatesPage.assetTls')}</dt>
                <dd>{plan.summary.tlsCount}</dd>
              </div>
              <div>
                <dt>{t('certificatesPage.assetSsh')}</dt>
                <dd>{plan.summary.sshCount}</dd>
              </div>
              <div>
                <dt>{t('certificatesPage.standaloneTls')}</dt>
                <dd>{plan.summary.standaloneTlsCount}</dd>
              </div>
            </dl>
            {plan.conflicts.length > 0 ? (
              <InfoBar tone="warning" title={t('certificatesPage.importConflicts', { count: plan.conflicts.length })}>
                <p>{t('certificatesPage.importConflictImpact')}</p>
              </InfoBar>
            ) : null}
            {!plan.requiresDangerConfirm ? (
              <InfoBar tone="info" title={t('certificatesPage.importReady')} />
            ) : null}
          </section>
        ) : null}
      </div>
    </Dialog>
  );
}
