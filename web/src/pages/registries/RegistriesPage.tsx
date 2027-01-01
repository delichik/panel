import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Globe,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Wifi,
} from '@/icons';
import {
  Badge,
  Button,
  ConfirmDialog,
  Dialog,
  Drawer,
  EmptyState,
  FormField,
  IconButton,
  InfoBar,
  Input,
  Menu,
  PropertyList,
  SearchInput,
  Select,
  Skeleton,
  Switch,
  Table,
  Textarea,
  useToast,
  type MenuItem,
} from '@/components/ui';
import { Page, PageBody, PageHeader, PageToolbar } from '@/components/layout/Page';
import { useI18n } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import { registriesApi } from '@/api/registries';
import { credentialsApi } from '@/api/credentials';
import { formatDateTime } from '@/utils/datetime';
import type { CredentialDto } from '@/types/credentials';
import type {
  ImageRegistryDto,
  ImageRegistryEndpointTestResult,
  ImageRegistryScheme,
  ImageRegistrySaveInput,
  ImageRegistryTestResult,
} from '@/types/registries';

import './registries.css';

interface RegistryForm {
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

type FormFieldName = keyof RegistryForm;
type FormErrors = Partial<Record<FormFieldName | 'form', string>>;

const EMPTY_FORM: RegistryForm = {
  name: '',
  prefix: '',
  scheme: 'https',
  insecureSkipVerify: false,
  caCertPem: '',
  credentialId: '',
  mirrorEndpoint: '',
  mirrorScheme: 'https',
  mirrorInsecureSkipVerify: false,
  mirrorCaCertPem: '',
  mirrorCredentialId: '',
};

const HOST_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:[0-9]{1,5})?$/;
const CERT_BEGIN = '-----BEGIN CERTIFICATE-----';
const CERT_END = '-----END CERTIFICATE-----';

/** Validate a registry prefix (bare `host[:port][/path]`). Returns an i18n key when invalid. */
function prefixError(raw: string): string | null {
  const value = raw.trim();
  if (!value) return 'registriesPage.validation.prefixRequired';
  if (/\s/.test(value)) return 'registriesPage.validation.prefixWhitespace';
  if (value.includes('://')) return 'registriesPage.validation.prefixScheme';
  if (/[?#]/.test(value)) return 'registriesPage.validation.prefixQuery';
  if (value.includes('@')) return 'registriesPage.validation.prefixUserinfo';
  if (value.startsWith('/') || value.endsWith('/') || value.includes('//')) return 'registriesPage.validation.prefixSegment';
  const segments = value.toLowerCase().split('/');
  if (segments.some((segment) => !segment)) return 'registriesPage.validation.prefixSegment';
  if (!HOST_PATTERN.test(segments[0] ?? '')) return 'registriesPage.validation.prefixInvalid';
  if (segments.slice(1).some((segment) => !/^[a-z0-9]+([._-][a-z0-9]+)*$/.test(segment))) return 'registriesPage.validation.prefixInvalid';
  return null;
}

/** Validate a mirror host (`host[:port]`, no scheme/path). */
function mirrorError(raw: string): string | null {
  const value = raw.trim().toLowerCase();
  if (!value) return null;
  if (value.includes('://')) return 'registriesPage.validation.mirrorScheme';
  if (/[/?#@\s]/.test(value)) return 'registriesPage.validation.mirrorInvalid';
  if (!HOST_PATTERN.test(value)) return 'registriesPage.validation.mirrorInvalid';
  return null;
}

function caError(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (!value.includes(CERT_BEGIN) || !value.includes(CERT_END)) return 'registriesPage.validation.caCertInvalid';
  return null;
}

function errorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object') {
    const candidate = error as { message?: unknown; code?: unknown; status?: unknown };
    if (typeof candidate.message === 'string' && candidate.message.trim()) return candidate.message;
    if (typeof candidate.code === 'string') return candidate.code;
  }
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

function statusOf(error: unknown): number | null {
  if (error && typeof error === 'object' && 'status' in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === 'number') return status;
  }
  return null;
}

function codeOf(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return '';
}

/** Delete failures use one channel (the blocking dialog) and keep the server's reason. */
function deleteFailureMessage(
  error: unknown,
  name: string,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  if (codeOf(error) === 'image_registry_default_immutable') return t('registriesPage.deleteDefaultHint');
  const fallback = statusOf(error) === 409 ? t('registriesPage.deleteConflict', { name }) : t('common.operationFailed');
  return errorMessage(error, fallback);
}

function formFromRegistry(item: ImageRegistryDto): RegistryForm {
  return {
    name: item.name,
    prefix: item.prefix,
    scheme: item.scheme || 'https',
    insecureSkipVerify: Boolean(item.insecureSkipVerify),
    caCertPem: item.caCertPem || '',
    credentialId: item.credentialId || '',
    mirrorEndpoint: item.mirrorEndpoint || '',
    mirrorScheme: item.mirrorScheme || 'https',
    mirrorInsecureSkipVerify: Boolean(item.mirrorInsecureSkipVerify),
    mirrorCaCertPem: item.mirrorCaCertPem || '',
    mirrorCredentialId: item.mirrorCredentialId || '',
  };
}

function formsEqual(a: RegistryForm, b: RegistryForm): boolean {
  return (Object.keys(a) as FormFieldName[]).every((key) => a[key] === b[key]);
}

function formatWhen(value: string | null | undefined): string {
  return formatDateTime(value, '—');
}

function credentialLabel(credential: CredentialDto): string {
  return credential.username ? `${credential.name} / ${credential.username}` : credential.name;
}

interface TestState {
  id: string;
  ok: boolean;
  result?: ImageRegistryTestResult;
  error?: string;
}

function EndpointSummary({
  label,
  endpoint,
  scheme,
  insecureSkipVerify,
  authenticated,
  latencyMs,
  error,
}: {
  label: string;
  endpoint?: string;
  scheme?: string;
  insecureSkipVerify?: boolean;
  authenticated?: boolean;
  latencyMs?: number;
  error?: string;
} & Partial<ImageRegistryEndpointTestResult>) {
  const { t } = useI18n();
  return (
    <div className="reg-test-endpoint">
      <div className="reg-test-endpoint__head">
        <span className="reg-test-endpoint__label">{label}</span>
        {endpoint ? <span className="u-mono reg-test-endpoint__host">{endpoint}</span> : null}
        {scheme ? <Badge tone="neutral" size="sm">{scheme.toUpperCase()}</Badge> : null}
        {insecureSkipVerify ? <Badge tone="warning" size="sm">{t('registriesPage.tlsSkipVerify')}</Badge> : null}
      </div>
      {error ? (
        <p className="reg-test-endpoint__error" role="alert">{error}</p>
      ) : (
        <p className="reg-test-endpoint__meta">
          <span>{t('registriesPage.testLatency', { latency: latencyMs ?? 0 })}</span>
          <span aria-hidden="true">·</span>
          <span>{authenticated ? t('registriesPage.testAuthenticated') : t('registriesPage.testAnonymous')}</span>
        </p>
      )}
    </div>
  );
}

export default function RegistriesPage() {
  const { t } = useI18n();
  const toast = useToast();
  const permissions = useSessionStore((state) => state.permissions);
  const canManage = permissions.includes('registries.manage');
  const canView = canManage || permissions.includes('registries.view');

  const [searchParams, setSearchParams] = useSearchParams();
  const query = searchParams.get('q') ?? '';
  const selectedId = searchParams.get('selected') ?? '';

  const [items, setItems] = useState<ImageRegistryDto[]>([]);
  const [credentials, setCredentials] = useState<CredentialDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [credentialsUnavailable, setCredentialsUnavailable] = useState(false);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ImageRegistryDto | null>(null);
  const [initialForm, setInitialForm] = useState<RegistryForm>(EMPTY_FORM);
  const [form, setForm] = useState<RegistryForm>(EMPTY_FORM);
  const [errors, setErrors] = useState<FormErrors>({});
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [pendingDiscard, setPendingDiscard] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<ImageRegistryDto | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [testingId, setTestingId] = useState('');
  const [testState, setTestState] = useState<TestState | null>(null);

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async (mode: 'initial' | 'refresh' = 'initial') => {
    if (mode === 'initial') setLoading(true);
    else setRefreshing(true);
    setLoadError('');
    try {
      const [registries, creds] = await Promise.all([
        registriesApi.list(),
        credentialsApi.list({ usage: 'image_registry' }).catch(() => {
          setCredentialsUnavailable(true);
          return [] as CredentialDto[];
        }),
      ]);
      if (!mounted.current) return;
      setItems(Array.isArray(registries) ? registries : []);
      setCredentials(Array.isArray(creds) ? creds : []);
    } catch (error) {
      if (mounted.current) setLoadError(errorMessage(error, t('common.loadFailed')));
    } finally {
      if (mounted.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [t]);

  useEffect(() => {
    if (!canView) {
      setLoading(false);
      return;
    }
    void load();
  }, [canView, load]);

  const filteredItems = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return items;
    return items.filter((item) =>
      [item.name, item.prefix, item.mirrorEndpoint, item.credentialName, item.credentialUsername, item.id]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(needle)),
    );
  }, [items, query]);

  const setQuery = (value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value) next.set('q', value);
    else next.delete('q');
    setSearchParams(next, { replace: true });
  };

  /** Opening a registry detail pushes `?selected=`; closing replaces it away. */
  const openDetail = (item: ImageRegistryDto) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('selected', item.id);
      return next;
    });
  };

  const closeDetail = () => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('selected');
      return next;
    }, { replace: true });
  };

  // Drop a selection that no longer matches a loaded registry (deleted or bad link).
  useEffect(() => {
    if (loading || loadError || !selectedId) return;
    if (items.some((item) => item.id === selectedId)) return;
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('selected');
      return next;
    }, { replace: true });
  }, [items, loadError, loading, selectedId, setSearchParams]);

  // If the list reloads while a test result is showing, keep it only when the row still exists.
  useEffect(() => {
    if (testState && !items.some((item) => item.id === testState.id)) setTestState(null);
  }, [items, testState]);

  const credentialOptions = useMemo(
    () => [
      { value: '', label: t('registriesPage.authAnonymous') },
      ...credentials.map((credential) => ({ value: credential.id, label: credentialLabel(credential) })),
    ],
    [credentials, t],
  );

  const formDirty = formOpen && !formsEqual(form, initialForm);
  const isDefaultEditing = Boolean(editing?.isDefault);

  function patch<K extends FormFieldName>(key: K, value: RegistryForm[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => {
      if (!prev[key] && !prev.form) return prev;
      const next = { ...prev };
      delete next[key];
      delete next.form;
      return next;
    });
    setFormError('');
  }

  function openCreate() {
    setEditing(null);
    setForm(EMPTY_FORM);
    setInitialForm(EMPTY_FORM);
    setErrors({});
    setFormError('');
    setFormOpen(true);
  }

  function openEdit(item: ImageRegistryDto) {
    const next = formFromRegistry(item);
    setEditing(item);
    setForm(next);
    setInitialForm(next);
    setErrors({});
    setFormError('');
    setFormOpen(true);
  }

  /** Called by Drawer after Esc / close button / backdrop; keeps the draft when dirty and asks first. */
  function handleFormOpenChange(open: boolean) {
    if (open) {
      setFormOpen(true);
      return;
    }
    if (saving) return;
    if (formDirty) {
      // Keep the form mounted underneath the confirm so Esc on the confirm
      // only dismisses the confirm and the draft survives (UI-SHELL-038).
      setPendingDiscard(true);
      return;
    }
    setFormOpen(false);
  }

  function keepEditing() {
    setPendingDiscard(false);
    setFormOpen(true);
  }

  function discardDraft() {
    setPendingDiscard(false);
    setFormOpen(false);
    setEditing(null);
    setForm(EMPTY_FORM);
    setInitialForm(EMPTY_FORM);
    setErrors({});
    setFormError('');
  }

  function validateForm(value: RegistryForm, currentEditing: ImageRegistryDto | null): FormErrors {
    const next: FormErrors = {};
    if (!value.name.trim()) next.name = t('registriesPage.validation.nameRequired');
    const pErr = prefixError(value.prefix);
    if (pErr) next.prefix = t(pErr);
    else if (!currentEditing?.isDefault) {
      const normalized = value.prefix.trim().toLowerCase();
      if (items.some((item) => item.id !== currentEditing?.id && item.prefix.toLowerCase() === normalized)) {
        next.prefix = t('registriesPage.validation.prefixDuplicate');
      }
    }
    const ca = caError(value.caCertPem);
    if (ca) next.caCertPem = t(ca);
    if (currentEditing?.isDefault) {
      const mErr = mirrorError(value.mirrorEndpoint);
      if (mErr) next.mirrorEndpoint = t(mErr);
      const mCa = caError(value.mirrorCaCertPem);
      if (mCa) next.mirrorCaCertPem = t(mCa);
    }
    return next;
  }

  function focusFirstError(nextErrors: FormErrors) {
    const order: FormFieldName[] = [
      'name',
      'prefix',
      'scheme',
      'credentialId',
      'caCertPem',
      'mirrorEndpoint',
      'mirrorCredentialId',
      'mirrorCaCertPem',
    ];
    const first = order.find((key) => nextErrors[key]);
    if (!first) return;
    window.requestAnimationFrame(() => {
      document.getElementById(`registry-${first}`)?.focus();
    });
  }

  function buildInput(value: RegistryForm, isDefault: boolean): ImageRegistrySaveInput {
    return {
      name: value.name.trim(),
      prefix: value.prefix.trim().toLowerCase(),
      scheme: value.scheme,
      insecureSkipVerify: value.insecureSkipVerify,
      caCertPem: value.caCertPem.trim(),
      credentialId: value.credentialId,
      mirrorEndpoint: isDefault ? value.mirrorEndpoint.trim().toLowerCase() : '',
      mirrorScheme: isDefault ? value.mirrorScheme : 'https',
      mirrorInsecureSkipVerify: isDefault ? value.mirrorInsecureSkipVerify : false,
      mirrorCaCertPem: isDefault ? value.mirrorCaCertPem.trim() : '',
      mirrorCredentialId: isDefault ? value.mirrorCredentialId : '',
    };
  }

  async function save() {
    if (saving) return;
    const nextErrors = validateForm(form, editing);
    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      setFormError(t('registriesPage.validation.fixErrors'));
      focusFirstError(nextErrors);
      return;
    }
    setSaving(true);
    setFormError('');
    try {
      const input = buildInput(form, Boolean(editing?.isDefault));
      if (editing) await registriesApi.update(editing.id, input);
      else await registriesApi.create(input);
      toast.success(t('common.saved'));
      setFormOpen(false);
      setEditing(null);
      setInitialForm(EMPTY_FORM);
      setForm(EMPTY_FORM);
      await load('refresh');
    } catch (error) {
      const status = statusOf(error);
      const code = codeOf(error);
      if (status === 409 || code === 'image_registry_prefix_conflict') {
        // Field-level conflicts stay inline on the prefix field only.
        const message = t('registriesPage.validation.prefixDuplicate');
        setErrors((prev) => ({ ...prev, prefix: message }));
        setFormError('');
        focusFirstError({ prefix: message });
      } else {
        // Blocking action failure: one channel, the global error dialog.
        setFormError('');
        toast.error(errorMessage(error, t('common.saveFailed')), t('registriesPage.saveErrorTitle'));
      }
    } finally {
      if (mounted.current) setSaving(false);
    }
  }

  async function runTest(item: ImageRegistryDto) {
    if (testingId) return;
    setTestingId(item.id);
    try {
      const result = await registriesApi.test(item.id);
      if (!mounted.current) return;
      setTestState({ id: item.id, ok: result.ok, result: result.ok ? result : undefined, error: result.ok ? undefined : result.primary.error || t('registriesPage.testFailed') });
    } catch (error) {
      if (!mounted.current) return;
      setTestState({ id: item.id, ok: false, error: errorMessage(error, t('registriesPage.testFailed')) });
    } finally {
      if (mounted.current) setTestingId('');
    }
  }

  function requestDelete(item: ImageRegistryDto) {
    if (item.isDefault) return;
    setDeleteTarget(item);
  }

  async function confirmDelete() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await registriesApi.remove(deleteTarget.id);
      toast.success(t('common.deleted'));
      if (testState?.id === deleteTarget.id) setTestState(null);
      if (selectedId === deleteTarget.id) closeDetail();
      setDeleteTarget(null);
      await load('refresh');
    } catch (error) {
      // Blocking action failure: global error dialog only, no inline duplicate.
      toast.error(deleteFailureMessage(error, deleteTarget.name, t), t('common.deleteFailed'));
    } finally {
      if (mounted.current) setDeleting(false);
    }
  }

  if (!canView) {
    return (
      <Page>
        <PageHeader title={t('routes.registries.title')} description={t('registriesPage.description')} />
        <PageBody>
          <EmptyState
            title={t('registriesPage.permissionDeniedTitle')}
            description={t('registriesPage.permissionDeniedDescription')}
          />
        </PageBody>
      </Page>
    );
  }

  const testItem = testState ? items.find((item) => item.id === testState.id) : undefined;
  const selectedItem = selectedId ? items.find((item) => item.id === selectedId) ?? null : null;
  const testResult = testState?.result;
  const testMirror = testResult?.mirror;

  return (
    <Page>
      <PageHeader
        title={t('routes.registries.title')}
        description={t('registriesPage.description')}
        actions={
          <>
            <Button
              size="sm"
              variant="secondary"
              icon={<RefreshCw aria-hidden="true" />}
              loading={refreshing}
              onClick={() => void load('refresh')}
            >
              {t('common.refresh')}
            </Button>
            {canManage ? (
              <Button size="sm" variant="primary" icon={<Plus aria-hidden="true" />} onClick={openCreate}>
                {t('registriesPage.add')}
              </Button>
            ) : null}
          </>
        }
      />
      <PageBody fill className="reg-body">
        {!canManage ? (
          <InfoBar tone="info" title={t('registriesPage.readOnlyTitle')}>
            {t('registriesPage.readOnlyDescription')}
          </InfoBar>
        ) : null}
        {testState ? (
          <InfoBar
            tone={testState.ok ? 'success' : 'danger'}
            title={
              testState.ok
                ? t('registriesPage.testResultTitle', { name: testItem?.name ?? testState.id })
                : t('registriesPage.testResultFailedTitle', { name: testItem?.name ?? testState.id })
            }
            closable
            onClose={() => setTestState(null)}
          >
            {testResult ? (
              <div className="reg-test-result">
                <EndpointSummary
                  label={t('registriesPage.testResultPrimary')}
                  endpoint={testResult.primary.endpoint}
                  scheme={testResult.primary.scheme}
                  insecureSkipVerify={testItem?.insecureSkipVerify}
                  authenticated={testResult.primary.authenticated}
                  latencyMs={testResult.primary.latencyMs}
                  error={!testResult.primary.ok ? testResult.primary.error || t('registriesPage.testFailed') : undefined}
                />
                {testMirror ? (
                  <EndpointSummary
                    label={t('registriesPage.testResultMirror')}
                    endpoint={testMirror.endpoint}
                    scheme={testMirror.scheme}
                    insecureSkipVerify={testItem?.mirrorInsecureSkipVerify}
                    authenticated={testMirror.authenticated}
                    latencyMs={testMirror.latencyMs}
                    error={!testMirror.ok ? testMirror.error || t('registriesPage.testFailed') : undefined}
                  />
                ) : null}
                {testResult.ok && !testResult.primary.authenticated ? (
                  <p className="reg-test-result__note">{t('registriesPage.testAnonymousNote')}</p>
                ) : null}
              </div>
            ) : (
              <p className="reg-test-result__error">{testState.error}</p>
            )}
          </InfoBar>
        ) : null}

        <PageToolbar className="reg-toolbar">
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder={t('registriesPage.searchPlaceholder')}
            ariaLabel={t('registriesPage.searchPlaceholder')}
            className="reg-search"
          />
          <span className="reg-count" aria-live="polite">
            {query.trim()
              ? t('registriesPage.countFiltered', { count: filteredItems.length, total: items.length })
              : t('registriesPage.count', { count: items.length })}
          </span>
        </PageToolbar>

        {credentialsUnavailable && canManage ? (
          <p className="reg-hint">{t('registriesPage.credentialsUnavailable')}</p>
        ) : null}

        {loading ? (
          <div className="reg-table-wrap reg-skeleton" aria-busy="true" aria-label={t('common.loading')}>
            <Skeleton height={40} />
            <Skeleton height={56} />
            <Skeleton height={56} />
            <Skeleton height={56} />
          </div>
        ) : loadError ? (
          <EmptyState
            title={t('common.loadFailed')}
            description={loadError}
            action={
              <Button size="sm" icon={<RefreshCw aria-hidden="true" />} onClick={() => void load()}>
                {t('common.retry')}
              </Button>
            }
          />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<Globe aria-hidden="true" />}
            title={t('registriesPage.empty')}
            description={t('registriesPage.emptyHint')}
            action={
              canManage ? (
                <Button size="sm" variant="primary" icon={<Plus aria-hidden="true" />} onClick={openCreate}>
                  {t('registriesPage.add')}
                </Button>
              ) : undefined
            }
          />
        ) : filteredItems.length === 0 ? (
          <EmptyState
            icon={<Globe aria-hidden="true" />}
            title={t('registriesPage.searchEmptyTitle')}
            description={t('registriesPage.searchEmptyHint', { query: query.trim() })}
            action={
              <Button size="sm" onClick={() => setQuery('')}>
                {t('registriesPage.clearSearch')}
              </Button>
            }
          />
        ) : (
          <div className="reg-table-wrap">
            <Table wrapped={false} stickyHeader className="reg-table" aria-label={t('registriesPage.tableLabel')}>
            <thead>
              <tr>
                <th scope="col">{t('registriesPage.columnRegistry')}</th>
                <th scope="col">{t('registriesPage.columnEndpoint')}</th>
                <th scope="col">{t('registriesPage.columnAuth')}</th>
                <th scope="col">{t('registriesPage.columnMirror')}</th>
                <th scope="col">{t('registriesPage.columnUpdated')}</th>
                <th scope="col" className="reg-col-actions">
                  {t('common.actions')}
                </th>
              </tr>
            </thead>
            <tbody>
              {filteredItems.map((item) => {
                const rowTest = testState?.id === item.id ? testState : null;
                return (
                  <tr key={item.id} className={`reg-row${item.isDefault ? ' reg-row--default' : ''}`}>
                    <th scope="row" className="reg-col-name reg-cell-name">
                      <div className="reg-name-cell">
                        <button
                          type="button"
                          className="ui-table-link reg-name-cell__title"
                          onClick={() => openDetail(item)}
                        >
                          {item.name}
                        </button>
                        <span className="reg-name-cell__prefix u-mono">{item.prefix}</span>
                        <div className="reg-name-cell__badges">
                          {item.isDefault ? (
                            <Badge tone="info" size="sm" icon={<ShieldCheck aria-hidden="true" />}>
                              {t('registriesPage.defaultBadge')}
                            </Badge>
                          ) : null}
                          {rowTest ? (
                            <Badge tone={rowTest.ok ? 'success' : 'danger'} size="sm">
                              {rowTest.ok
                                ? t('registriesPage.testBadgeOk', { latency: rowTest.result?.primary.latencyMs ?? 0 })
                                : t('registriesPage.testBadgeFailed')}
                            </Badge>
                          ) : null}
                        </div>
                      </div>
                    </th>
                    <td className="reg-cell-endpoint">
                      <span className="reg-cell-label">{t('registriesPage.columnEndpoint')}</span>
                      <div className="reg-cell-stack">
                        <span className="reg-endpoint">
                          <Badge tone={item.scheme === 'https' ? 'neutral' : 'warning'} size="sm">
                            {item.scheme.toUpperCase()}
                          </Badge>
                          <span className="u-mono">{item.prefix.split('/')[0]}</span>
                        </span>
                        <span className="reg-subtle">
                          {item.insecureSkipVerify
                            ? t('registriesPage.tlsSkipVerify')
                            : item.caCertPem
                              ? t('registriesPage.tlsCustomCa')
                              : t('registriesPage.verifyTls')}
                        </span>
                      </div>
                    </td>
                    <td className="reg-cell-auth">
                      <span className="reg-cell-label">{t('registriesPage.columnAuth')}</span>
                      {item.credentialId ? (
                        <div className="reg-cell-stack">
                          <span>{item.credentialName || t('registriesPage.credentialAssigned')}</span>
                          <span className="reg-subtle u-mono">
                            {item.credentialUsername ? `${t('registriesPage.credentialUsername')}: ${item.credentialUsername}` : t('registriesPage.credentialPassword')}
                          </span>
                        </div>
                      ) : (
                        <span className="reg-subtle">{t('registriesPage.authAnonymous')}</span>
                      )}
                    </td>
                    <td className="reg-cell-mirror">
                      <span className="reg-cell-label">{t('registriesPage.columnMirror')}</span>
                      {item.mirrorEndpoint ? (
                        <div className="reg-cell-stack">
                          <span className="u-mono">{item.mirrorEndpoint}</span>
                          <span className="reg-subtle">
                            {item.mirrorScheme.toUpperCase()}
                            {' · '}
                            {item.mirrorInsecureSkipVerify
                              ? t('registriesPage.tlsSkipVerify')
                              : item.mirrorCaCertPem
                                ? t('registriesPage.tlsCustomCa')
                                : t('registriesPage.verifyTls')}
                            {item.mirrorCredentialId
                              ? ` · ${item.mirrorCredentialName || t('registriesPage.credentialAssigned')}`
                              : ` · ${t('registriesPage.authAnonymous')}`}
                          </span>
                        </div>
                      ) : item.isDefault ? (
                        <span className="reg-subtle">{t('registriesPage.mirrorDirect')}</span>
                      ) : (
                        <span className="reg-subtle">—</span>
                      )}
                    </td>
                    <td className="reg-cell-updated reg-subtle reg-nowrap">
                      <span className="reg-cell-label">{t('registriesPage.columnUpdated')}</span>
                      {formatWhen(item.updatedAt)}
                    </td>
                    <td className="reg-cell-actions">
                      <div className="reg-row-actions">
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => openDetail(item)}
                        >
                          {t('v3.common.details')}
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<Wifi aria-hidden="true" />}
                          loading={testingId === item.id}
                          disabled={Boolean(testingId) && testingId !== item.id}
                          onClick={() => void runTest(item)}
                        >
                          {t('registriesPage.test')}
                        </Button>
                        {canManage ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            icon={<Pencil size={14} aria-hidden="true" />}
                            onClick={() => openEdit(item)}
                          >
                            {t('common.edit')}
                          </Button>
                        ) : null}
                        {canManage ? (
                          <Menu
                            trigger={
                              <IconButton
                                label={`${t('ui.moreActions')} ${item.name}`}
                                icon={<MoreHorizontal size={16} aria-hidden="true" />}
                                variant="ghost"
                                size="sm"
                              />
                            }
                            items={[
                              {
                                label: item.isDefault
                                  ? `${t('common.delete')} (${t('registriesPage.deleteDefaultHint')})`
                                  : t('common.delete'),
                                icon: <Trash2 size={15} aria-hidden="true" />,
                                danger: true,
                                disabled: item.isDefault,
                                onSelect: () => requestDelete(item),
                              },
                            ] satisfies MenuItem[]}
                            align="end"
                            ariaLabel={`${t('ui.moreActions')} ${item.name}`}
                          />
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            </Table>
          </div>
        )}
      </PageBody>

      <Dialog
        open={formOpen}
        onOpenChange={handleFormOpenChange}
        title={editing ? (editing.isDefault ? t('registriesPage.editDefaultTitle') : t('registriesPage.editTitle')) : t('registriesPage.createTitle')}
        description={editing?.isDefault ? t('registriesPage.editDefaultDescription') : t('registriesPage.formDescription')}
        variant="page"
        size="lg"
        className="reg-form-dialog"
        dismissible={!saving}
        closeOnBackdrop={false}
        footer={
          <div className="reg-form-footer">
            <Button variant="secondary" size="sm" onClick={() => handleFormOpenChange(false)} disabled={saving}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" size="sm" loading={saving} onClick={() => void save()}>
              {t('common.save')}
            </Button>
          </div>
        }
      >
        <form
          className="reg-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          {formError ? (
            <InfoBar tone="danger" title={t('registriesPage.saveErrorTitle')}>
              {formError}
            </InfoBar>
          ) : null}
          {errors.form ? <p className="reg-form-error" role="alert">{errors.form}</p> : null}

          <section className="reg-form-section" aria-labelledby="reg-section-basic">
            <h3 id="reg-section-basic" className="reg-form-section__title">
              {t('registriesPage.sectionBasic')}
            </h3>
            <div className="reg-form-grid">
              <FormField label={t('common.name')} htmlFor="registry-name" error={errors.name} required>
                <Input
                  id="registry-name"
                  value={form.name}
                  placeholder={t('registriesPage.namePlaceholder')}
                  invalid={Boolean(errors.name)}
                  disabled={saving}
                  autoComplete="off"
                  onChange={(event) => patch('name', event.target.value)}
                />
              </FormField>
              <FormField
                label={t('registriesPage.prefix')}
                htmlFor="registry-prefix"
                error={errors.prefix}
                hint={editing?.isDefault ? t('registriesPage.prefixLockedHint') : t('registriesPage.prefixHint')}
                required
              >
                <Input
                  id="registry-prefix"
                  className="u-mono"
                  value={form.prefix}
                  placeholder={t('registriesPage.prefixPlaceholder')}
                  invalid={Boolean(errors.prefix)}
                  disabled={saving || Boolean(editing?.isDefault)}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => patch('prefix', event.target.value)}
                />
              </FormField>
              <FormField label={t('registriesPage.scheme')} htmlFor="registry-scheme" hint={t('registriesPage.schemeHint')}>
                <Select
                  id="registry-scheme"
                  value={form.scheme}
                  disabled={saving}
                  onChange={(event) => patch('scheme', event.target.value as ImageRegistryScheme)}
                >
                  <option value="https">HTTPS</option>
                  <option value="http">HTTP</option>
                </Select>
              </FormField>
              <FormField
                label={t('registriesPage.auth')}
                htmlFor="registry-credentialId"
                hint={t('registriesPage.credentialHint')}
              >
                <Select
                  id="registry-credentialId"
                  value={form.credentialId}
                  disabled={saving}
                  onChange={(event) => patch('credentialId', event.target.value)}
                >
                  {credentialOptions.map((option) => (
                    <option key={option.value || 'anonymous'} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </Select>
              </FormField>
              <div className="reg-form-grid__full">
                <Switch
                  id="registry-insecureSkipVerify"
                  checked={form.insecureSkipVerify}
                  onChange={(checked) => patch('insecureSkipVerify', checked)}
                  disabled={saving}
                  label={t('registriesPage.insecureSkipVerify')}
                  description={t('registriesPage.insecureHint')}
                />
              </div>
              <div className="reg-form-grid__full">
                <FormField
                  label={t('registriesPage.caCertPem')}
                  htmlFor="registry-caCertPem"
                  error={errors.caCertPem}
                  hint={t('registriesPage.caCertHint')}
                >
                  <Textarea
                    id="registry-caCertPem"
                    className="reg-code"
                    rows={5}
                    value={form.caCertPem}
                    placeholder={t('registriesPage.caCertPlaceholder')}
                    invalid={Boolean(errors.caCertPem)}
                    disabled={saving || form.insecureSkipVerify}
                    spellCheck={false}
                    onChange={(event) => patch('caCertPem', event.target.value)}
                  />
                </FormField>
                {form.insecureSkipVerify ? (
                  <p className="reg-field-note">{t('registriesPage.caCertDisabledBySkip')}</p>
                ) : null}
              </div>
            </div>
          </section>

          {isDefaultEditing ? (
            <section className="reg-form-section" aria-labelledby="reg-section-mirror">
              <div className="reg-form-section__head">
                <h3 id="reg-section-mirror" className="reg-form-section__title">
                  {t('registriesPage.sectionMirror')}
                </h3>
                <p className="reg-form-section__hint">{t('registriesPage.mirrorHint')}</p>
              </div>
              <div className="reg-form-grid">
                <FormField
                  label={t('registriesPage.mirrorEndpoint')}
                  htmlFor="registry-mirrorEndpoint"
                  error={errors.mirrorEndpoint}
                  hint={t('registriesPage.mirrorEndpointHint')}
                >
                  <Input
                    id="registry-mirrorEndpoint"
                    className="u-mono"
                    value={form.mirrorEndpoint}
                    placeholder={t('registriesPage.mirrorPlaceholder')}
                    invalid={Boolean(errors.mirrorEndpoint)}
                    disabled={saving}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => patch('mirrorEndpoint', event.target.value)}
                  />
                </FormField>
                <FormField label={t('registriesPage.scheme')} htmlFor="registry-mirrorScheme">
                  <Select
                    id="registry-mirrorScheme"
                    value={form.mirrorScheme}
                    disabled={saving}
                    onChange={(event) => patch('mirrorScheme', event.target.value as ImageRegistryScheme)}
                  >
                    <option value="https">HTTPS</option>
                    <option value="http">HTTP</option>
                  </Select>
                </FormField>
                <FormField
                  label={t('registriesPage.mirrorCredential')}
                  htmlFor="registry-mirrorCredentialId"
                  hint={t('registriesPage.mirrorCredentialHint')}
                >
                  <Select
                    id="registry-mirrorCredentialId"
                    value={form.mirrorCredentialId}
                    disabled={saving}
                    onChange={(event) => patch('mirrorCredentialId', event.target.value)}
                  >
                    {credentialOptions.map((option) => (
                      <option key={option.value || 'mirror-anonymous'} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </Select>
                </FormField>
                <div className="reg-form-grid__full">
                  <Switch
                    id="registry-mirrorInsecureSkipVerify"
                    checked={form.mirrorInsecureSkipVerify}
                    onChange={(checked) => patch('mirrorInsecureSkipVerify', checked)}
                    disabled={saving}
                    label={t('registriesPage.insecureSkipVerify')}
                    description={t('registriesPage.mirrorInsecureHint')}
                  />
                </div>
                <div className="reg-form-grid__full">
                  <FormField
                    label={t('registriesPage.caCertPem')}
                    htmlFor="registry-mirrorCaCertPem"
                    error={errors.mirrorCaCertPem}
                    hint={t('registriesPage.mirrorCaCertHint')}
                  >
                    <Textarea
                      id="registry-mirrorCaCertPem"
                      className="reg-code"
                      rows={5}
                      value={form.mirrorCaCertPem}
                      placeholder={t('registriesPage.caCertPlaceholder')}
                      invalid={Boolean(errors.mirrorCaCertPem)}
                      disabled={saving || form.mirrorInsecureSkipVerify}
                      spellCheck={false}
                      onChange={(event) => patch('mirrorCaCertPem', event.target.value)}
                    />
                  </FormField>
                </div>
              </div>
              <InfoBar tone="info" className="reg-mirror-note">
                {t('registriesPage.mirrorPrivacyNote')}
              </InfoBar>
            </section>
          ) : null}
        </form>
      </Dialog>

      <Drawer
        open={Boolean(selectedItem)}
        onOpenChange={(next) => { if (!next) closeDetail(); }}
        title={selectedItem?.name}
        description={selectedItem ? <code className="u-mono">{selectedItem.prefix}</code> : undefined}
        width={460}
        closeLabel={t('common.close')}
        footer={selectedItem && canManage ? (
          <div className="reg-detail-footer">
            <Button
              size="sm"
              variant="primary"
              icon={<Pencil size={14} aria-hidden="true" />}
              onClick={() => openEdit(selectedItem)}
            >
              {t('common.edit')}
            </Button>
          </div>
        ) : undefined}
      >
        {selectedItem ? (
          <div className="reg-detail">
            {selectedItem.isDefault ? (
              <div>
                <Badge tone="info" size="sm" icon={<ShieldCheck aria-hidden="true" />}>
                  {t('registriesPage.defaultBadge')}
                </Badge>
              </div>
            ) : null}
            <PropertyList
              columns={1}
              items={[
                { label: t('registriesPage.scheme'), value: selectedItem.scheme.toUpperCase() },
                {
                  label: t('registriesPage.tls'),
                  value: selectedItem.insecureSkipVerify
                    ? t('registriesPage.tlsSkipVerify')
                    : selectedItem.caCertPem
                      ? t('registriesPage.tlsCustomCa')
                      : t('registriesPage.verifyTls'),
                },
                {
                  label: t('registriesPage.auth'),
                  value: selectedItem.credentialId
                    ? `${selectedItem.credentialName || t('registriesPage.credentialAssigned')}${selectedItem.credentialUsername ? ` · ${selectedItem.credentialUsername}` : ''}`
                    : t('registriesPage.authAnonymous'),
                },
                ...(selectedItem.caCertPem
                  ? [{ label: t('registriesPage.caCertPem'), value: <pre className="reg-detail__ca">{selectedItem.caCertPem}</pre>, wide: true }]
                  : []),
                ...(selectedItem.isDefault
                  ? [
                      {
                        label: t('registriesPage.mirror'),
                        value: selectedItem.mirrorEndpoint || t('registriesPage.mirrorDirect'),
                        mono: Boolean(selectedItem.mirrorEndpoint),
                      },
                      ...(selectedItem.mirrorEndpoint
                        ? [
                            { label: t('registriesPage.scheme'), value: selectedItem.mirrorScheme.toUpperCase() },
                            {
                              label: t('registriesPage.tls'),
                              value: selectedItem.mirrorInsecureSkipVerify
                                ? t('registriesPage.tlsSkipVerify')
                                : selectedItem.mirrorCaCertPem
                                  ? t('registriesPage.tlsCustomCa')
                                  : t('registriesPage.verifyTls'),
                            },
                            {
                              label: t('registriesPage.mirrorCredential'),
                              value: selectedItem.mirrorCredentialId
                                ? selectedItem.mirrorCredentialName || t('registriesPage.credentialAssigned')
                                : t('registriesPage.authAnonymous'),
                            },
                          ]
                        : []),
                    ]
                  : []),
                { label: t('registriesPage.columnUpdated'), value: formatWhen(selectedItem.updatedAt) },
              ]}
            />
          </div>
        ) : null}
      </Drawer>

      <ConfirmDialog
        open={pendingDiscard}
        onOpenChange={(open) => {
          if (!open) setPendingDiscard(false);
        }}
        title={t('registriesPage.unsavedTitle')}
        description={t('registriesPage.unsavedBody')}
        confirmLabel={t('registriesPage.unsavedDiscard')}
        cancelLabel={t('registriesPage.unsavedKeep')}
        tone="danger"
        onConfirm={discardDraft}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open && !deleting) {
            setDeleteTarget(null);
          }
        }}
        title={t('registriesPage.deleteTitle')}
        description={t('registriesPage.deleteConfirm', { name: deleteTarget?.name ?? '' })}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={deleting}
        onConfirm={confirmDelete}
      >
        <div className="reg-delete-body">
          <p className="reg-delete-note">{t('registriesPage.deleteImpact')}</p>
        </div>
      </ConfirmDialog>
    </Page>
  );
}
