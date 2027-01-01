import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Cable,
  Eye,
  KeyRound,
  Lock,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from '@/icons';
import {
  Badge,
  Button,
  Checkbox,
  CodeEditor,
  ConfirmDialog,
  Dialog,
  EmptyState,
  FormField,
  IconButton,
  InfoBar,
  Input,
  Menu,
  Pagination,
  PropertyList,
  RadioGroup,
  SearchInput,
  Select,
  Skeleton,
  Table,
  TableEmptyRow,
  useToast,
  type PropertyListItem,
} from '@/components/ui';
import { Page, PageBody, PageHeader, PageToolbar } from '@/components/layout/Page';
import { useI18n } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import { ApiError } from '@/api/client';
import { credentialsApi } from '@/api/credentials';
import { registriesApi } from '@/api/registries';
import { serversApi } from '@/api/servers';
import { formatDateTime } from '@/utils/datetime';
import { isAbortError, normalizePage, createLatestRequestGuard } from '@/utils/requestState';
import { credentialReferences } from '@/pages/servers/model';
import type {
  CredentialDetailDto,
  CredentialDto,
  CredentialType,
  CredentialUsage,
} from '@/types/credentials';
import type { ImageRegistryDto } from '@/types/registries';
import type { ServerDto } from '@/types/servers';
import { SecretRevealDialog, type SecretRevealItem } from './SecretRevealDialog';
import {
  emptyCredentialInput,
  normalizeCredentialUsages,
  secretPayload,
  validateCredentialInput,
  type CredentialFormErrors,
  type CredentialFormState,
} from './credentialForm';
import './credentials.css';

const PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 250;

interface ReferenceItem {
  id: string;
  name: string;
  host: string;
}

const TYPE_LABEL_KEYS: Record<CredentialType, string> = {
  password: 'credentialsPage.password',
  private_key: 'credentialsPage.privateKey',
};

function typeLabelKey(type: CredentialType | string | undefined): string {
  return type === 'private_key' ? TYPE_LABEL_KEYS.private_key : TYPE_LABEL_KEYS.password;
}

function credentialUsages(credential: CredentialDto): CredentialUsage[] {
  return credential.usages?.length ? credential.usages : ['ssh'];
}

function usageLabelKey(usage: CredentialUsage): string {
  return usage === 'image_registry' ? 'credentialsPage.usage.imageRegistry' : 'credentialsPage.usage.ssh';
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

const FOCUS_ORDER: Array<[keyof CredentialFormErrors, string]> = [
  ['name', 'credential-form-name'],
  ['username', 'credential-form-username'],
  ['password', 'credential-form-password'],
  ['usages', 'credential-form-usages'],
  ['privateKey', 'credential-form-privateKey'],
];

function focusFirstError(errors: CredentialFormErrors) {
  const first = FOCUS_ORDER.find(([key]) => Boolean(errors[key]));
  if (first) focusCredentialField(first[0]);
}

function focusCredentialField(key: keyof CredentialFormErrors) {
  const entry = FOCUS_ORDER.find(([item]) => item === key);
  if (!entry) return;
  const element = document.getElementById(entry[1]);
  if (!element) return;
  element.focus();
  element.scrollIntoView?.({ block: 'nearest' });
}

export default function CredentialsPage() {
  const { t } = useI18n();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const permissions = useSessionStore((state) => state.permissions);
  const sessionReady = useSessionStore((state) => state.ready);

  const managePermission = permissions.includes('credentials.manage');
  const secretPermission = permissions.includes('secrets.read');
  const canViewServers = !sessionReady || permissions.includes('servers.view');
  const canViewRegistries = sessionReady && permissions.includes('registries.view');

  // ------------------------------ list state ------------------------------
  const navigate = useNavigate();
  const rawPage = searchParams.get('page');
  const page = normalizePage(rawPage);
  const search = searchParams.get('search') ?? '';
  const [credentials, setCredentials] = useState<CredentialDto[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [searchInput, setSearchInput] = useState(search);
  const [selectedId, setSelectedId] = useState(() => searchParams.get('credential') ?? '');

  // ----------------------------- detail state -----------------------------
  const [credentialDetail, setCredentialDetail] = useState<CredentialDetailDto | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');

  // ----------------------------- reference data -----------------------------
  const [servers, setServers] = useState<ServerDto[]>([]);
  const [registries, setRegistries] = useState<ImageRegistryDto[]>([]);

  // ------------------------------- form state -------------------------------
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<CredentialDto | null>(null);
  const [form, setForm] = useState<CredentialFormState>(() => emptyCredentialInput());
  const [touched, setTouched] = useState<Partial<Record<'name' | 'username' | 'password' | 'usages' | 'privateKey', boolean>>>({});
  const [submitted, setSubmitted] = useState(false);
  const [actionError, setActionError] = useState('');
  const [saving, setSaving] = useState(false);
  const [formBaseline, setFormBaseline] = useState<CredentialFormState>(() => emptyCredentialInput());
  const [discardOpen, setDiscardOpen] = useState(false);
  const [leaveHref, setLeaveHref] = useState<string | null>(null);

  // ----------------------------- delete state -----------------------------
  const [deleteTarget, setDeleteTarget] = useState<CredentialDto | null>(null);
  const [deleting, setDeleting] = useState(false);

  // ------------------------------ test state ------------------------------
  const [testOpen, setTestOpen] = useState(false);
  const [testTarget, setTestTarget] = useState<CredentialDto | null>(null);
  const [testTargetId, setTestTargetId] = useState('');
  const [testing, setTesting] = useState(false);

  // ---------------------------- secret reveal state ----------------------------
  const [secretRevealOpen, setSecretRevealOpen] = useState(false);
  const [secretRevealLoading, setSecretRevealLoading] = useState(false);
  const [secretRevealError, setSecretRevealError] = useState('');
  const [secretRevealItems, setSecretRevealItems] = useState<SecretRevealItem[]>([]);

  const listGuard = useRef(createLatestRequestGuard()).current;
  const detailGuard = useRef(createLatestRequestGuard()).current;
  const revealGuard = useRef(createLatestRequestGuard()).current;

  /** Mirrors of state that async work / debounced timers read after an await. */
  const live = useRef({ page, search, selectedId, searchParams });
  live.current.page = page;
  live.current.search = search;
  live.current.selectedId = selectedId;
  live.current.searchParams = searchParams;

  const loadRef = useRef<() => Promise<void>>(async () => {});
  const loadDetailRef = useRef<(id: string) => Promise<void>>(async () => {});

  function registryReferencesFor(credentialId: string): ReferenceItem[] {
    return registries
      .filter((registry) => registry.credentialId === credentialId || registry.mirrorCredentialId === credentialId)
      .map((registry) => ({ id: registry.id, name: registry.name, host: registry.prefix }));
  }

  function allReferencesFor(credentialId: string): ReferenceItem[] {
    return [...credentialReferences(credentialId, servers), ...registryReferencesFor(credentialId)];
  }

  function queryWith(changes: Record<string, string | number | undefined>): URLSearchParams {
    const next = new URLSearchParams(live.current.searchParams);
    Object.entries(changes).forEach(([key, value]) => {
      if (value === undefined || value === '') next.delete(key);
      else next.set(key, String(value));
    });
    return next;
  }

  const selectedCredential = credentials.find((item) => item.id === selectedId)
    ?? (credentialDetail?.id === selectedId ? credentialDetail : null);
  const detailOpen = Boolean(selectedId);
  const references = selectedCredential ? allReferencesFor(selectedCredential.id) : [];
  const testReferences = testTarget ? credentialReferences(testTarget.id, servers) : [];
  const deleteReferences = deleteTarget ? allReferencesFor(deleteTarget.id) : [];

  const keySummaryItems: PropertyListItem[] = (() => {
    const summary = credentialDetail?.keySummary;
    if (!summary) return [];
    return [
      { label: t('credentialsPage.keyName'), value: summary.comment || selectedCredential?.name || '—' },
      {
        label: t('credentialsPage.algorithm'),
        value: summary.bits ? `${summary.algorithm ?? '—'} / ${summary.bits}` : (summary.algorithm ?? '—'),
      },
      { label: t('credentialsPage.fingerprint'), value: summary.fingerprint || '—', mono: true },
    ];
  })();
  const referenceItems: PropertyListItem[] = references.map((ref) => ({ label: ref.name, value: ref.host }));

  const typeChanged = Boolean(editing && editing.type !== form.type);
  const validation = validateCredentialInput(form, Boolean(editing), typeChanged);
  const validationKeys = ['name', 'username', 'password', 'usages', 'privateKey'] as const;
  const visibleValidation = validationKeys.reduce<typeof validation>((acc, key) => {
    if ((submitted || touched[key]) && validation[key]) acc[key] = validation[key];
    return acc;
  }, {});
  const visibleValidationItems = validationKeys
    .filter((key) => Boolean(visibleValidation[key]))
    .map((key) => ({ key, message: t(visibleValidation[key] as string) }));
  const formDirty = dialogOpen && JSON.stringify(form) !== JSON.stringify(formBaseline);

  function referenceLabel(credential: CredentialDto): string {
    return t('credentialsPage.referenceCount', { count: allReferencesFor(credential.id).length });
  }

  // ------------------------------- data loading -------------------------------
  async function load() {
    const requestId = listGuard.begin();
    setLoading(true);
    setError('');
    const canServers = !sessionReady || permissions.includes('servers.view');
    const canRegistries = sessionReady && permissions.includes('registries.view');
    try {
      const [listResult, serversResult, registriesResult] = await Promise.allSettled([
        credentialsApi.listPage({
          page: live.current.page,
          pageSize: PAGE_SIZE,
          q: live.current.search.trim() || undefined,
        }),
        canServers ? serversApi.list() : Promise.resolve([] as ServerDto[]),
        canRegistries ? registriesApi.list().catch(() => [] as ImageRegistryDto[]) : Promise.resolve([] as ImageRegistryDto[]),
      ]);
      if (!listGuard.isCurrent(requestId)) return;

      if (serversResult.status === 'fulfilled') setServers(serversResult.value);
      if (registriesResult.status === 'fulfilled') setRegistries(registriesResult.value);

      let firstError = '';
      if (listResult.status === 'fulfilled') {
        const result = listResult.value;
        setCredentials(result.items);
        setTotal(result.total);
      } else if (!isAbortError(listResult.reason)) {
        firstError = errorText(listResult.reason, t('credentialsPage.loadFailed'));
      }
      if (!firstError && serversResult.status === 'rejected' && !isAbortError(serversResult.reason)) {
        firstError = errorText(serversResult.reason, t('credentialsPage.loadFailed'));
      }
      setError(firstError);
    } finally {
      if (listGuard.isCurrent(requestId)) setLoading(false);
    }
  }
  loadRef.current = load;

  async function loadDetail(id: string) {
    const requestId = detailGuard.begin();
    if (!id) {
      setCredentialDetail(null);
      setDetailError('');
      setDetailLoading(false);
      return;
    }
    setDetailLoading(true);
    setDetailError('');
    setCredentialDetail(null);
    try {
      const result = await credentialsApi.get(id);
      if (!detailGuard.isCurrent(requestId)) return;
      if (live.current.selectedId === id) setCredentialDetail(result);
    } catch (err) {
      if (!detailGuard.isCurrent(requestId) || isAbortError(err)) return;
      if (live.current.selectedId !== id) return;
      if (err instanceof ApiError && err.status === 404) {
        // UI-SHELL-059: only a missing credential clears the selection; other
        // failures keep the deep link and show the local retry state.
        live.current.selectedId = '';
        setSelectedId('');
        setCredentialDetail(null);
        setDetailError('');
        setSearchParams(queryWith({ credential: undefined }), { replace: true });
        return;
      }
      setCredentialDetail(null);
      setDetailError(errorText(err, t('credentialsPage.loadFailed')));
    } finally {
      if (detailGuard.isCurrent(requestId)) setDetailLoading(false);
    }
  }
  loadDetailRef.current = loadDetail;

  // Reload when URL-derived paging/search changes (mount, popstate, forward/back).
  useEffect(() => {
    void loadRef.current();
  }, [page, search]);

  // Unmount cleanup.
  useEffect(
    () => () => {
      listGuard.invalidate();
      detailGuard.invalidate();
      revealGuard.invalidate();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  useEffect(() => {
    void loadDetailRef.current(selectedId);
  }, [selectedId]);

  // Keep the selected credential in sync with the URL (deep links, back/forward).
  const credentialParam = searchParams.get('credential') ?? '';
  useEffect(() => {
    setSelectedId((current) => (current === credentialParam ? current : credentialParam));
  }, [credentialParam]);

  // Search input mirrors the URL; typing updates the URL after a short pause.
  const lastPushedSearch = useRef(search);
  useEffect(() => {
    if (search !== lastPushedSearch.current) {
      lastPushedSearch.current = search;
      setSearchInput(search);
    }
  }, [search]);
  useEffect(() => {
    if (searchInput === search) return undefined;
    const timer = window.setTimeout(() => {
      lastPushedSearch.current = searchInput;
      setSearchParams((previous) => {
        const next = new URLSearchParams(previous);
        if (searchInput) next.set('search', searchInput);
        else next.delete('search');
        next.delete('page');
        return next;
      }, { replace: true });
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchInput, search, setSearchParams]);

  // UI-SHELL-035: normalize illegal page queries back to a positive integer (1).
  useEffect(() => {
    if (rawPage === null || rawPage === String(page)) return;
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      if (page <= 1) next.delete('page');
      else next.set('page', String(page));
      return next;
    }, { replace: true });
  }, [page, rawPage, setSearchParams]);

  // --------------------------------- navigation ---------------------------------
  function openDetail(credential: CredentialDto) {
    live.current.selectedId = credential.id;
    setSelectedId(credential.id);
    setSearchParams(queryWith({ credential: credential.id }));
  }

  function closeDetail() {
    if (!live.current.selectedId) return;
    live.current.selectedId = '';
    setSelectedId('');
    setCredentialDetail(null);
    setDetailError('');
    setSearchParams(queryWith({ credential: undefined }), { replace: true });
  }

  function changePage(next: number) {
    const target = Math.max(1, next);
    setSearchParams((previous) => {
      const nextParams = new URLSearchParams(previous);
      if (target > 1) nextParams.set('page', String(target));
      else nextParams.delete('page');
      return nextParams;
    }, { replace: true });
  }

  // ----------------------------------- form -----------------------------------
  function setCredentialType(nextType: CredentialType) {
    setForm((current) => {
      const next: CredentialFormState = { ...current, type: nextType };
      if (nextType === 'private_key') next.usages = ['ssh'];
      if (editing && nextType !== editing.type) {
        next.password = '';
        next.privateKey = '';
        next.passphrase = '';
      }
      return next;
    });
  }

  function openCreate() {
    const initial = emptyCredentialInput(['ssh']);
    setEditing(null);
    setForm(initial);
    setFormBaseline(initial);
    setTouched({});
    setSubmitted(false);
    setActionError('');
    setDialogOpen(true);
  }

  function openEdit(credential: CredentialDto) {
    const initial: CredentialFormState = {
      name: credential.name ?? '',
      type: credential.type === 'private_key' ? 'private_key' : 'password',
      username: credential.username ?? '',
      usages: normalizeCredentialUsages(credential.type, credential.usages),
      password: '',
      privateKey: '',
      passphrase: '',
    };
    setEditing(credential);
    setForm(initial);
    setFormBaseline(initial);
    setTouched({});
    setSubmitted(false);
    setActionError('');
    setDialogOpen(true);
  }

  function closeFormDialog() {
    setDialogOpen(false);
    setEditing(null);
    setTouched({});
    setSubmitted(false);
    setActionError('');
    setDiscardOpen(false);
    setLeaveHref(null);
  }

  function handleDialogOpenChange(open: boolean) {
    if (saving) return;
    if (open) {
      setDialogOpen(true);
      return;
    }
    if (formDirty) {
      setLeaveHref(null);
      setDiscardOpen(true);
      return;
    }
    closeFormDialog();
  }

  function confirmDiscardForm() {
    const href = leaveHref;
    closeFormDialog();
    if (href) navigate(href);
  }

  // UI-SHELL-038: warn before unload while there are unsaved local edits.
  useEffect(() => {
    if (!formDirty) return undefined;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [formDirty]);

  // Intercept in-app link navigation while dirty so the prompt is shown.
  useEffect(() => {
    if (!formDirty) return undefined;
    const handleClick = (event: MouseEvent) => {
      if (event.defaultPrevented) return;
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target as Element | null;
      const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor || anchor.hasAttribute('download')) return;
      if (anchor.target && anchor.target !== '_self') return;
      const href = anchor.getAttribute('href');
      if (!href || href.startsWith('#') || /^(?:https?:|mailto:|tel:)/i.test(href)) return;
      event.preventDefault();
      event.stopPropagation();
      setLeaveHref(href);
      setDiscardOpen(true);
    };
    document.addEventListener('click', handleClick, true);
    return () => document.removeEventListener('click', handleClick, true);
  }, [formDirty]);

  function toggleFormUsage(usage: CredentialUsage, checked: boolean) {
    setTouched((current) => (current.usages ? current : { ...current, usages: true }));
    setForm((current) => {
      const usages = new Set<CredentialUsage>(current.usages ?? []);
      if (checked) usages.add(usage);
      else usages.delete(usage);
      return { ...current, usages: Array.from(usages) };
    });
  }

  function hasFormUsage(usage: CredentialUsage): boolean {
    return (form.usages ?? []).includes(usage);
  }

  async function saveCredential() {
    const currentTypeChanged = Boolean(editing && editing.type !== form.type);
    const errors = validateCredentialInput(form, Boolean(editing), currentTypeChanged);
    if (Object.keys(errors).length > 0) {
      setSubmitted(true);
      focusFirstError(errors);
      return;
    }
    setSaving(true);
    setActionError('');
    const editingNow = editing;
    try {
      const payload = secretPayload(form, Boolean(editingNow));
      const saved = editingNow
        ? await credentialsApi.update(editingNow.id, payload)
        : await credentialsApi.create(payload);
      const wasSelected = live.current.selectedId === saved.id;
      live.current.selectedId = saved.id;
      setSelectedId(saved.id);
      toast.success(t(editingNow ? 'credentialsPage.updated' : 'credentialsPage.created'), saved.name);
      setDialogOpen(false);
      setEditing(null);
      setSearchParams(queryWith({ credential: saved.id }));
      await loadRef.current();
      // Editing from the open detail drawer keeps the same selectedId, so the
      // selectedId effect will not re-run; refresh the key summary explicitly.
      if (wasSelected || live.current.selectedId === saved.id) void loadDetailRef.current(saved.id);
    } catch (err) {
      const message = errorText(err, t('credentialsPage.saveFailed'));
      setActionError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void saveCredential();
  }

  // ---------------------------------- delete ----------------------------------
  function askDelete(credential: CredentialDto) {
    setDeleteTarget(credential);
  }

  async function deleteCredential() {
    const target = deleteTarget;
    if (!target || allReferencesFor(target.id).length > 0) return;
    setDeleting(true);
    try {
      await credentialsApi.delete(target.id);
      toast.success(t('credentialsPage.deleted'), target.name);
      setDeleteTarget(null);
      if (live.current.selectedId === target.id) closeDetail();
      await loadRef.current();
    } catch (err) {
      toast.error(errorText(err, t('credentialsPage.deleteFailed')));
    } finally {
      setDeleting(false);
    }
  }

  // ----------------------------------- test -----------------------------------
  function openTest(credential: CredentialDto) {
    const refs = credentialReferences(credential.id, servers);
    if (!refs.length) return;
    setTestTarget(credential);
    setTestTargetId(refs[0]!.id);
    setTestOpen(true);
    setActionError('');
  }

  function handleTestOpenChange(open: boolean) {
    if (testing) return;
    setTestOpen(open);
    if (!open) setActionError('');
  }

  async function testCredential(credential: CredentialDto, serverId: string) {
    if (!serverId) return;
    setTesting(true);
    setActionError('');
    try {
      const ref = credentialReferences(credential.id, servers).find((item) => item.id === serverId);
      if (!ref) return;
      const result = await serversApi.test(ref.id);
      setTestOpen(false);
      toast.success(t('credentialsPage.testSucceeded', { name: ref.name }), result.name);
    } catch (err) {
      const message = errorText(err, t('credentialsPage.testFailed'));
      setActionError(message);
      toast.error(message);
    } finally {
      setTesting(false);
    }
  }

  // ------------------------------- secret reveal -------------------------------
  async function openRevealSecret(credential: CredentialDto) {
    setSecretRevealOpen(true);
    setSecretRevealLoading(true);
    setSecretRevealError('');
    setSecretRevealItems([]);
    const requestId = revealGuard.begin();
    try {
      const secret = await credentialsApi.secret(credential.id);
      if (!revealGuard.isCurrent(requestId)) return;
      const items: SecretRevealItem[] = [];
      if (secret.username) {
        items.push({ key: 'username', label: t('credentialsPage.username'), value: secret.username, masked: false });
      }
      if (secret.password) {
        items.push({
          key: 'password',
          label: t('credentialsPage.password'),
          value: secret.password,
          filename: `${credential.name}-password.txt`,
        });
      }
      if (secret.privateKey) {
        items.push({
          key: 'privateKey',
          label: t('credentialsPage.privateKey'),
          value: secret.privateKey,
          multiline: true,
          filename: `${credential.name}.pem`,
        });
      }
      if (secret.passphrase) {
        items.push({
          key: 'passphrase',
          label: t('credentialsPage.passphrase'),
          value: secret.passphrase,
          filename: `${credential.name}-passphrase.txt`,
        });
      }
      setSecretRevealItems(items);
    } catch (err) {
      if (!revealGuard.isCurrent(requestId) || isAbortError(err)) return;
      setSecretRevealError(errorText(err, t('common.loadFailed')));
    } finally {
      if (revealGuard.isCurrent(requestId)) setSecretRevealLoading(false);
    }
  }

  function handleSecretRevealOpenChange(open: boolean) {
    setSecretRevealOpen(open);
    if (!open) {
      revealGuard.invalidate();
      setSecretRevealError('');
      setSecretRevealItems([]);
      setSecretRevealLoading(false);
    }
  }

  function retryRevealSecret() {
    const target = credentials.find((item) => item.id === selectedId)
      ?? (credentialDetail?.id === selectedId ? credentialDetail : null);
    if (target) void openRevealSecret(target);
  }

  // ---------------------------------- derived UI ----------------------------------
  const typeOptions = [
    { value: 'password', label: t('credentialsPage.password') },
    { value: 'private_key', label: t('credentialsPage.privateKey') },
  ];

  const headerActions = (
    <>
      <Button
        variant="secondary"
        size="sm"
        icon={<RefreshCw aria-hidden="true" />}
        loading={loading}
        onClick={() => void loadRef.current()}
      >
        {t('common.refresh')}
      </Button>
      {managePermission ? (
        <Button
          variant="primary"
          size="sm"
          icon={<Plus aria-hidden="true" />}
          data-perm-anchor="credentials.manage.create"
          onClick={openCreate}
        >
          {t('credentialsPage.addCredential')}
        </Button>
      ) : null}
    </>
  );

  const detailTitle = selectedCredential?.name ?? t('common.loading');
  const detailActions = selectedCredential ? (
    <>
      {secretPermission ? (
        <Button
          variant="secondary"
          size="sm"
          icon={<KeyRound aria-hidden="true" />}
          data-perm-anchor="secrets.read.reveal"
          onClick={() => void openRevealSecret(selectedCredential)}
        >
          {t('secrets.reveal')}
        </Button>
      ) : null}
      {managePermission ? (
        <Button
          variant="secondary"
          size="sm"
          icon={<Pencil aria-hidden="true" />}
          onClick={() => openEdit(selectedCredential)}
        >
          {t('common.edit')}
        </Button>
      ) : null}
    </>
  ) : undefined;

  return (
    <>
      <Page className="cred-page">
        <PageHeader
          title={t('routes.credentials.title')}
          description={t('routes.credentials.description')}
          actions={headerActions}
        />
        <PageBody fill className="cred-body">
          {error ? (
            <div className="cred-state">
              <EmptyState
                icon={<RefreshCw aria-hidden="true" />}
                title={t('common.loadFailed')}
                description={error}
                action={(
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={loading}
                    icon={<RefreshCw aria-hidden="true" />}
                    onClick={() => void loadRef.current()}
                  >
                    {t('common.retry')}
                  </Button>
                )}
              />
            </div>
          ) : (
            <div className="cred-list">
              <PageToolbar className="cred-toolbar">
                <SearchInput
                  className="cred-search"
                  value={searchInput}
                  onChange={setSearchInput}
                  placeholder={t('credentialsPage.searchPlaceholder')}
                  ariaLabel={t('common.search')}
                />
                <span className="sr-only" role="status" aria-live="polite">
                  {loading && credentials.length === 0 ? t('common.loading') : ''}
                </span>
              </PageToolbar>

              <Table
                wrapped
                stickyHeader
                wrapClassName="fill-scroll cred-table-wrap"
                className="cred-table"
                aria-busy={loading || undefined}
              >
                <caption className="sr-only">{t('credentialsPage.tableLabel')}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('common.name')}</th>
                    <th scope="col" className="cred-col--usages">{t('credentialsPage.usages')}</th>
                    <th scope="col" className="cred-col--username">{t('credentialsPage.username')}</th>
                    <th scope="col" className="cred-col--references">{t('credentialsPage.references')}</th>
                    <th scope="col" className="cred-col--updated">{t('credentialsPage.updatedAtColumn')}</th>
                    <th scope="col" className="cred-col--actions">{t('common.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {loading && credentials.length === 0 ? (
                    <>
                      <tr className="cred-skeleton-row" aria-hidden="true">
                        <td><Skeleton width={190} height={16} /></td>
                        <td className="cred-col--usages"><Skeleton width={104} height={20} radius={999} /></td>
                        <td className="cred-col--username"><Skeleton width={96} height={14} /></td>
                        <td className="cred-col--references"><Skeleton width={72} height={14} /></td>
                        <td className="cred-col--updated"><Skeleton width={140} height={14} /></td>
                        <td className="cred-col--actions">
                          <div className="cred-actions cred-actions--skeleton">
                            <Skeleton width={68} height={32} radius={8} />
                            <Skeleton width={32} height={32} radius={8} />
                          </div>
                        </td>
                      </tr>
                      <tr className="cred-skeleton-row" aria-hidden="true">
                        <td><Skeleton width={150} height={16} /></td>
                        <td className="cred-col--usages"><Skeleton width={128} height={20} radius={999} /></td>
                        <td className="cred-col--username"><Skeleton width={72} height={14} /></td>
                        <td className="cred-col--references"><Skeleton width={72} height={14} /></td>
                        <td className="cred-col--updated"><Skeleton width={140} height={14} /></td>
                        <td className="cred-col--actions">
                          <div className="cred-actions cred-actions--skeleton">
                            <Skeleton width={68} height={32} radius={8} />
                            <Skeleton width={32} height={32} radius={8} />
                          </div>
                        </td>
                      </tr>
                      <tr className="cred-skeleton-row" aria-hidden="true">
                        <td><Skeleton width={172} height={16} /></td>
                        <td className="cred-col--usages"><Skeleton width={104} height={20} radius={999} /></td>
                        <td className="cred-col--username"><Skeleton width={110} height={14} /></td>
                        <td className="cred-col--references"><Skeleton width={72} height={14} /></td>
                        <td className="cred-col--updated"><Skeleton width={140} height={14} /></td>
                        <td className="cred-col--actions">
                          <div className="cred-actions cred-actions--skeleton">
                            <Skeleton width={68} height={32} radius={8} />
                            <Skeleton width={32} height={32} radius={8} />
                          </div>
                        </td>
                      </tr>
                      <tr className="cred-skeleton-row" aria-hidden="true">
                        <td><Skeleton width={140} height={16} /></td>
                        <td className="cred-col--usages"><Skeleton width={128} height={20} radius={999} /></td>
                        <td className="cred-col--username"><Skeleton width={84} height={14} /></td>
                        <td className="cred-col--references"><Skeleton width={72} height={14} /></td>
                        <td className="cred-col--updated"><Skeleton width={140} height={14} /></td>
                        <td className="cred-col--actions">
                          <div className="cred-actions cred-actions--skeleton">
                            <Skeleton width={68} height={32} radius={8} />
                            <Skeleton width={32} height={32} radius={8} />
                          </div>
                        </td>
                      </tr>
                      <tr className="cred-skeleton-row" aria-hidden="true">
                        <td><Skeleton width={176} height={16} /></td>
                        <td className="cred-col--usages"><Skeleton width={104} height={20} radius={999} /></td>
                        <td className="cred-col--username"><Skeleton width={100} height={14} /></td>
                        <td className="cred-col--references"><Skeleton width={72} height={14} /></td>
                        <td className="cred-col--updated"><Skeleton width={140} height={14} /></td>
                        <td className="cred-col--actions">
                          <div className="cred-actions cred-actions--skeleton">
                            <Skeleton width={68} height={32} radius={8} />
                            <Skeleton width={32} height={32} radius={8} />
                          </div>
                        </td>
                      </tr>
                    </>
                  ) : null}

                  {!loading && credentials.length === 0 ? (
                    <TableEmptyRow colSpan={6}>
                      {search ? (
                        <EmptyState
                          compact
                          icon={<KeyRound aria-hidden="true" />}
                          title={t('common.filterEmpty')}
                          description={t('common.filterEmptyHint')}
                          action={(
                            <Button variant="secondary" size="sm" onClick={() => setSearchInput('')}>
                              {t('common.clearSearch')}
                            </Button>
                          )}
                        />
                      ) : (
                        <EmptyState
                          compact
                          icon={<KeyRound aria-hidden="true" />}
                          title={t('credentialsPage.noCredentials')}
                          description={t('credentialsPage.noCredentialsHint')}
                          action={managePermission ? (
                            <Button
                              variant="primary"
                              size="sm"
                              icon={<Plus aria-hidden="true" />}
                              onClick={openCreate}
                            >
                              {t('credentialsPage.addCredential')}
                            </Button>
                          ) : undefined}
                        />
                      )}
                    </TableEmptyRow>
                  ) : null}

                  {credentials.map((credential) => {
                    const serverRefCount = credentialReferences(credential.id, servers).length;
                    return (
                      <tr
                        key={credential.id}
                        className={credential.id === selectedId ? 'is-selected' : undefined}
                        data-credential-id={credential.id}
                        data-testid={`credential-row-${credential.id}`}
                      >
                        <td>
                          <div className="cred-name">
                            <span className="cred-name__icon" aria-hidden="true">
                              {credential.type === 'private_key' ? <KeyRound size={15} /> : <Lock size={15} />}
                            </span>
                            <span className="cred-name__text">
                              <button
                                type="button"
                                className="ui-table-link cred-name__button"
                                aria-label={t('common.openDetails', { name: credential.name })}
                                onClick={() => openDetail(credential)}
                              >
                                {credential.name}
                              </button>
                              <span className="cred-name__type">{t(typeLabelKey(credential.type))}</span>
                              <span className="cred-name__meta">
                                <span className="cred-name__meta-username">{credential.username || '—'}</span>
                                <span className="cred-name__meta-refs">{referenceLabel(credential)}</span>
                              </span>
                            </span>
                          </div>
                        </td>
                        <td className="cred-col--usages">
                          <div className="cred-usages">
                            {credentialUsages(credential).map((usage) => (
                              <Badge key={usage} tone="neutral">{t(usageLabelKey(usage))}</Badge>
                            ))}
                          </div>
                        </td>
                        <td className="cred-col--username">
                          <span className="cred-username" title={credential.username}>{credential.username}</span>
                        </td>
                        <td className="cred-col--references">
                          <span className="cred-muted">{referenceLabel(credential)}</span>
                        </td>
                        <td className="cred-col--updated">
                          <span className="cred-muted">{formatDateTime(credential.updatedAt, t('common.never'))}</span>
                        </td>
                        <td className="cred-col--actions">
                          <div className="cred-actions">
                            <Button
                              size="sm"
                              variant="secondary"
                              icon={<Eye aria-hidden="true" />}
                              onClick={() => openDetail(credential)}
                            >
                              {t('common.details')}
                            </Button>
                            <span title={serverRefCount === 0 ? t('credentialsPage.testUnavailableReason') : undefined}>
                              <Button
                                className="cred-action--test"
                                size="sm"
                                variant="ghost"
                                icon={<Cable aria-hidden="true" />}
                                disabled={serverRefCount === 0}
                                aria-describedby={serverRefCount === 0 ? `cred-test-reason-${credential.id}` : undefined}
                                onClick={() => openTest(credential)}
                              >
                                {t('credentialsPage.test')}
                              </Button>
                            </span>
                            {serverRefCount === 0 ? (
                              <span id={`cred-test-reason-${credential.id}`} className="sr-only">
                                {t('credentialsPage.testUnavailableReason')}
                              </span>
                            ) : null}
                            <Menu
                              align="end"
                              ariaLabel={t('common.moreActions')}
                              trigger={(
                                <IconButton
                                  size="sm"
                                  label={t('common.moreActions')}
                                  icon={<MoreHorizontal aria-hidden="true" />}
                                />
                              )}
                              items={[
                                ...(managePermission ? [{
                                  label: t('common.edit'),
                                  icon: <Pencil aria-hidden="true" />,
                                  onSelect: () => openEdit(credential),
                                }] : []),
                                ...(managePermission ? [{
                                  label: t('common.delete'),
                                  icon: <Trash2 aria-hidden="true" />,
                                  danger: true,
                                  separatorBefore: true,
                                  onSelect: () => askDelete(credential),
                                }] : []),
                              ]}
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>

              {!(loading && credentials.length === 0) ? (
                <Pagination
                  className="cred-pagination"
                  page={page}
                  pageSize={PAGE_SIZE}
                  total={total}
                  onPageChange={changePage}
                  disabled={loading}
                />
              ) : null}
            </div>
          )}
        </PageBody>
      </Page>

      {/* ----------------------------- detail card ----------------------------- */}
      <Dialog
        variant="page"
        size="xl"
        closeOnBackdrop
        open={detailOpen}
        onOpenChange={(open) => { if (!open) closeDetail(); }}
        title={detailTitle}
        description={selectedCredential?.username || undefined}
        headerActions={detailActions}
        closeLabel={t('common.close')}
        className="cred-detail-dialog"
      >
        {selectedCredential ? (
          <div className="cred-detail">
            <section className="cred-detail__section" aria-labelledby="cred-key-summary-heading">
              <h3 id="cred-key-summary-heading" className="cred-detail__heading">
                {t('credentialsPage.keySummary')}
              </h3>
              <div className="cred-detail__usages">
                <span className="cred-detail__label">{t('credentialsPage.usages')}</span>
                <div className="cred-usages">
                  {credentialUsages(selectedCredential).map((usage) => (
                    <Badge key={usage} tone="neutral">{t(usageLabelKey(usage))}</Badge>
                  ))}
                </div>
              </div>
              {detailLoading ? (
                <div className="cred-key cred-key--loading" aria-busy="true">
                  <span className="sr-only" role="status">{t('common.loading')}</span>
                  <div className="cred-key__row">
                    <Skeleton width={78} height={12} />
                    <Skeleton width="58%" height={16} />
                  </div>
                  <div className="cred-key__row">
                    <Skeleton width={78} height={12} />
                    <Skeleton width="46%" height={16} />
                  </div>
                  <div className="cred-key__row">
                    <Skeleton width={78} height={12} />
                    <Skeleton width="86%" height={16} />
                  </div>
                </div>
              ) : detailError ? (
                <InfoBar tone="danger" title={t('common.loadFailed')}>
                  <div className="cred-detail__error">
                    <p>{detailError}</p>
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<RefreshCw aria-hidden="true" />}
                      onClick={() => void loadDetailRef.current(selectedId)}
                    >
                      {t('common.retry')}
                    </Button>
                  </div>
                </InfoBar>
              ) : credentialDetail?.keySummary ? (
                <PropertyList items={keySummaryItems} columns={1} />
              ) : selectedCredential.type === 'private_key' ? (
                <p className="cred-detail__note">{t('credentialsPage.keySummaryUnavailable')}</p>
              ) : (
                <p className="cred-detail__note">
                  {t('credentialsPage.passwordCredentialSummary', { username: selectedCredential.username ?? '' })}
                </p>
              )}
            </section>

            <section className="cred-detail__section" aria-labelledby="cred-references-heading">
              <h3 id="cred-references-heading" className="cred-detail__heading">
                {t('credentialsPage.references')}
              </h3>
              {referenceItems.length ? (
                <PropertyList items={referenceItems} columns={1} />
              ) : (
                <EmptyState compact title={t('credentialsPage.noReferences')} />
              )}
            </section>
          </div>
        ) : detailLoading ? (
          <div className="cred-detail cred-detail--loading" aria-busy="true">
            <span className="sr-only" role="status">{t('common.loading')}</span>
            <Skeleton width="45%" height={14} />
            <Skeleton width="100%" height={48} />
            <Skeleton width="100%" height={48} />
          </div>
        ) : null}
      </Dialog>

      {/* ----------------------------- create / edit ----------------------------- */}
      <Dialog
        open={dialogOpen}
        onOpenChange={handleDialogOpenChange}
        size={form.type === 'private_key' ? 'lg' : 'md'}
        title={editing ? t('credentialsPage.editCredential') : t('credentialsPage.createCredential')}
        description={editing ? t('credentialsPage.editDescription') : t('credentialsPage.createDescription')}
        closeLabel={t('common.close')}
        footer={(
          <div className="cred-dialog-actions">
            <Button
              type="button"
              variant="secondary"
              disabled={saving}
              onClick={() => handleDialogOpenChange(false)}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              form="credential-form"
              variant="primary"
              loading={saving}
              disabled={saving}
            >
              {editing ? t('common.save') : t('common.create')}
            </Button>
          </div>
        )}
      >
        <form id="credential-form" className="cred-form" noValidate onSubmit={handleFormSubmit}>
          <div className="cred-form__grid">
            <FormField
              label={t('credentialsPage.name')}
              required
              error={visibleValidation.name ? t(visibleValidation.name) : undefined}
            >
              <Input
                id="credential-form-name"
                value={form.name}
                invalid={Boolean(visibleValidation.name)}
                onBlur={() => setTouched((current) => (current.name ? current : { ...current, name: true }))}
                onChange={(event) => {
                  setTouched((current) => (current.name ? current : { ...current, name: true }));
                  setForm((current) => ({ ...current, name: event.target.value }));
                }}
                autoComplete="off"
                spellCheck={false}
              />
            </FormField>
            <FormField label={t('credentialsPage.type')}>
              <Select
                id="credential-form-type"
                value={form.type}
                options={typeOptions}
                onChange={(event) => setCredentialType(event.target.value as CredentialType)}
              />
            </FormField>
            <FormField
              label={t('credentialsPage.username')}
              required
              error={visibleValidation.username ? t(visibleValidation.username) : undefined}
            >
              <Input
                id="credential-form-username"
                value={form.username}
                invalid={Boolean(visibleValidation.username)}
                onBlur={() => setTouched((current) => (current.username ? current : { ...current, username: true }))}
                onChange={(event) => {
                  setTouched((current) => (current.username ? current : { ...current, username: true }));
                  setForm((current) => ({ ...current, username: event.target.value }));
                }}
                autoComplete="off"
                spellCheck={false}
              />
            </FormField>
            {form.type === 'password' ? (
              <FormField
                label={t('credentialsPage.password')}
                required={!editing || typeChanged}
                hint={editing && !typeChanged ? t('credentialsPage.leaveSecretBlank') : undefined}
                error={visibleValidation.password ? t(visibleValidation.password) : undefined}
              >
                <Input
                  id="credential-form-password"
                  type="password"
                  value={form.password}
                  invalid={Boolean(visibleValidation.password)}
                  onBlur={() => setTouched((current) => (current.password ? current : { ...current, password: true }))}
                  onChange={(event) => {
                    setTouched((current) => (current.password ? current : { ...current, password: true }));
                    setForm((current) => ({ ...current, password: event.target.value }));
                  }}
                  autoComplete="new-password"
                  spellCheck={false}
                />
              </FormField>
            ) : (
              <FormField label={t('credentialsPage.passphrase')} optional>
                <Input
                  id="credential-form-passphrase"
                  type="password"
                  value={form.passphrase}
                  onChange={(event) => setForm((current) => ({ ...current, passphrase: event.target.value }))}
                  autoComplete="new-password"
                  spellCheck={false}
                />
              </FormField>
            )}
          </div>

          <FormField
            label={t('credentialsPage.usages')}
            required
            error={visibleValidation.usages ? t(visibleValidation.usages) : undefined}
          >
            <div
              id="credential-form-usages"
              className="cred-form__checks"
              role="group"
              aria-label={t('credentialsPage.usages')}
              tabIndex={-1}
            >
              <Checkbox
                label={t('credentialsPage.usage.ssh')}
                checked={hasFormUsage('ssh')}
                onChange={(event) => toggleFormUsage('ssh', event.target.checked)}
              />
              <Checkbox
                label={t('credentialsPage.usage.imageRegistry')}
                checked={hasFormUsage('image_registry')}
                disabled={form.type === 'private_key'}
                onChange={(event) => toggleFormUsage('image_registry', event.target.checked)}
              />
            </div>
          </FormField>

          {form.type === 'private_key' ? (
            <FormField
              label={t('credentialsPage.privateKey')}
              required={!editing || typeChanged}
              error={visibleValidation.privateKey ? t(visibleValidation.privateKey) : undefined}
            >
              <CodeEditor
                id="credential-form-privateKey"
                value={form.privateKey}
                language="plain"
                ariaLabel={t('credentialsPage.privateKey')}
                height={220}
                minHeight={140}
                onChange={(value) => {
                  setTouched((current) => (current.privateKey ? current : { ...current, privateKey: true }));
                  setForm((current) => ({ ...current, privateKey: value }));
                }}
              />
            </FormField>
          ) : null}

          {editing && typeChanged ? (
            <InfoBar tone="warning">{t('credentialsPage.typeChangedRequiresSecret')}</InfoBar>
          ) : editing ? (
            <InfoBar tone="info">{t('credentialsPage.blankSecretKeepsCurrent')}</InfoBar>
          ) : null}
          {visibleValidationItems.length > 0 ? (
            <div className="cred-form__summary" role="alert">
              <div className="cred-form__summary-title">{t('credentialsPage.validationSummary')}</div>
              <ul className="cred-form__summary-list">
                {visibleValidationItems.map((item) => (
                  <li key={item.key}>
                    <button type="button" className="cred-form__summary-link" onClick={() => focusCredentialField(item.key)}>
                      {item.message}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {actionError ? <InfoBar tone="danger">{actionError}</InfoBar> : null}
        </form>
      </Dialog>

      {/* --------------------------------- test --------------------------------- */}
      <Dialog
        open={testOpen}
        onOpenChange={handleTestOpenChange}
        title={t('credentialsPage.test')}
        description={testTarget ? t('credentialsPage.testDescription', { name: testTarget.name }) : ''}
        closeLabel={t('common.close')}
        dismissible={!testing}
        footer={(
          <div className="cred-dialog-actions">
            <Button
              type="button"
              variant="secondary"
              disabled={testing}
              onClick={() => handleTestOpenChange(false)}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              variant="primary"
              icon={<Cable aria-hidden="true" />}
              loading={testing}
              disabled={testing || !testTargetId}
              onClick={() => { if (testTarget) void testCredential(testTarget, testTargetId); }}
            >
              {t('credentialsPage.test')}
            </Button>
          </div>
        )}
      >
        <div className="cred-test">
          <p className="cred-test__hint">{t('credentialsPage.testTargetHint')}</p>
          {testTarget && testReferences.length ? (
            <RadioGroup
              name={`credential-test-${testTarget.id}`}
              value={testTargetId}
              onChange={setTestTargetId}
              options={testReferences.map((ref) => ({ value: ref.id, label: ref.name, description: ref.host }))}
              orientation="vertical"
              aria-label={t('credentialsPage.test')}
            />
          ) : (
            <p className="cred-test__hint">{t('credentialsPage.noReferences')}</p>
          )}
          {actionError ? <InfoBar tone="danger">{actionError}</InfoBar> : null}
        </div>
      </Dialog>

      {/* -------------------------------- delete -------------------------------- */}
      <ConfirmDialog
        open={Boolean(deleteTarget) && deleteReferences.length === 0}
        onOpenChange={(open) => { if (!open && !deleting) setDeleteTarget(null); }}
        title={t('credentialsPage.deleteCredential')}
        description={deleteTarget ? t('credentialsPage.deleteDescription', { name: deleteTarget.name }) : ''}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={deleting}
        onConfirm={() => deleteCredential()}
      >
        {deleteTarget ? (
          <p className="cred-confirm__note">{t('credentialsPage.deleteSafe')}</p>
        ) : null}
      </ConfirmDialog>

      <Dialog
        open={Boolean(deleteTarget) && deleteReferences.length > 0}
        onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}
        title={t('credentialsPage.deleteCredential')}
        description={deleteTarget ? t('credentialsPage.deleteDescription', { name: deleteTarget.name }) : ''}
        closeLabel={t('common.close')}
        footer={(
          <div className="cred-dialog-actions">
            <Button type="button" variant="secondary" onClick={() => setDeleteTarget(null)}>
              {t('common.close')}
            </Button>
          </div>
        )}
      >
        <div className="cred-delete-blocked">
          <InfoBar tone="warning" title={t('credentialsPage.deleteBlocked')}>
            {t('credentialsPage.referencesImpact')}
          </InfoBar>
          <ul className="cred-refs" aria-label={t('credentialsPage.references')}>
            {deleteReferences.map((ref) => (
              <li key={`${ref.id}-${ref.name}-${ref.host}`} className="cred-refs__item">
                <span className="cred-refs__name">{ref.name}</span>
                <span className="cred-refs__host u-mono">{ref.host}</span>
              </li>
            ))}
          </ul>
        </div>
      </Dialog>

      {/* ---------------------------- secret reveal ---------------------------- */}
      <ConfirmDialog
        open={discardOpen}
        onOpenChange={(open) => {
          if (open) return;
          setDiscardOpen(false);
          setLeaveHref(null);
        }}
        title={t('credentialsPage.unsavedChangesTitle')}
        description={t('credentialsPage.unsavedChangesDescription')}
        confirmLabel={t('credentialsPage.discardChanges')}
        cancelLabel={t('credentialsPage.keepEditing')}
        tone="danger"
        onConfirm={confirmDiscardForm}
      />
      <SecretRevealDialog
        open={secretRevealOpen}
        onOpenChange={handleSecretRevealOpenChange}
        credentialName={selectedCredential?.name ?? ''}
        loading={secretRevealLoading}
        error={secretRevealError}
        items={secretRevealItems}
        onRetry={retryRevealSecret}
      />
    </>
  );
}
