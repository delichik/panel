import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ChevronDown,
  Download,
  Eye,
  FileArchive,
  FileKey,
  KeyRound,
  MoreHorizontal,
  Plus,
  RefreshCw,
  RotateCcw,
  SearchX,
  ShieldCheck,
  Trash2,
  Wrench,
} from '@/icons';
import { Page, PageBody, PageHeader, PageToolbar } from '@/components/layout/Page';
import {
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  EmptyState,
  IconButton,
  InfoBar,
  Menu,
  Pagination,
  PropertyList,
  SearchInput,
  Skeleton,
  Spinner,
  StatusBadge,
  Table,
  TableEmptyRow,
  Tabs,
  useToast,
  type MenuItem,
} from '@/components/ui';
import { certificatesApi } from '@/api/certificates';
import { dnsApi } from '@/api/dns';
import { keyAssetsApi } from '@/api/keyAssets';
import { saveBlobDownload } from '@/api/download';
import { waitForTask } from '@/api/taskWait';
import { useI18n } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import type { DomainCertificateDto, SelfSignedCertificateDto } from '@/types/certificates';
import type { DnsDomainDto } from '@/types/dns';
import type { ImportPreflightDto, KeyAssetDto } from '@/types/keyAssets';
import { formatDateTime } from '@/utils/datetime';
import {
  assetExpiryStatus,
  assetNoExpiryStatus,
  assetUsageStatus,
  canRenewCertificate,
  certificateState,
  certificateTone,
  selfSignedStatus,
  validateIssueCertificateForm,
  validateKeyAssetForm,
  validateSelfSignedForm,
  type FieldErrors,
  type StatusView,
} from './model';
import {
  appendEntry,
  cleanEntries,
  prefixFromInput,
  prefixToDomain,
  prefixesFromCertificate,
  removeEntry,
  uniqueStrings,
} from './formHelpers';
import { initialAssetImportMaterialTab, type AssetImportMaterialTab } from './assetImportEditor';
import {
  AssetDialog,
  ExportDialog,
  ImportDialog,
  IssueDialog,
  SelfSignedDialog,
  type AssetDialogKind,
  type AssetFormState,
  type IssueFormState,
  type SelfFormState,
} from './CertificateDialogs';
import { SecretRevealDialog, type SecretRevealItem } from './SecretRevealDialog';
import './certificates.css';

type Mode = 'domains' | 'self' | 'keys';
type DialogKind =
  | ''
  | 'issue'
  | 'self-ca'
  | 'self-leaf'
  | AssetDialogKind
  | 'asset-export'
  | 'asset-preflight';

interface DeleteTarget {
  kind: Mode;
  id: string;
  name: string;
}

const PAGE_SIZE = 50;
const TASK_TIMEOUT_MS = 90_000;
const EXPORT_MIN_PASSWORD = 12;

const MODE_PATHS: Record<Mode, string> = {
  domains: '/certificates/domains',
  self: '/certificates/self-signed',
  keys: '/certificates/keys',
};

const EMPTY_ISSUE_FORM: IssueFormState = {
  name: '',
  domainId: '',
  includeRoot: true,
  includeWildcard: false,
  subdomains: [''],
};

const EMPTY_SELF_FORM: SelfFormState = {
  name: '',
  caId: '',
  commonName: '',
  dnsNames: [''],
  ipAddresses: [''],
  years: '5',
  days: '90',
};

const EMPTY_ASSET_FORM: AssetFormState = {
  type: 'ssh_key_pair',
  name: '',
  parentAssetId: '',
  commonName: '',
  dnsNames: [''],
  ipAddresses: [''],
  algorithm: 'ed25519',
  keySize: '2048',
  years: '5',
  days: '365',
  comment: '',
  certificatePem: '',
  privateKeyPem: '',
  publicKey: '',
  password: '',
};

function modeFromPathname(pathname: string): Mode {
  if (pathname.includes('/self-signed')) return 'self';
  if (pathname.includes('/keys')) return 'keys';
  return 'domains';
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

function isAbortError(error: unknown) {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError') ||
    (error instanceof Error && 'code' in error && (error as { code?: string }).code === 'request_aborted')
  );
}

/** Agent-managed TLS rows are shown on the servers / applications pages, not here. */
function isSystemManagedAsset(asset: KeyAssetDto) {
  const metadata = asset.metadata ?? {};
  return (
    metadata.systemManaged === true ||
    metadata.systemManaged === 'true' ||
    metadata.systemScope === 'agent_tls'
  );
}

function fileSlug(value: string) {
  return String(value || 'certificate').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'certificate';
}

function clearFieldError(setter: (updater: (current: FieldErrors) => FieldErrors) => void, field: string) {
  setter((current) => {
    if (!current[field]) return current;
    const next = { ...current };
    delete next[field];
    return next;
  });
}

/**
 * Certificates console: ACME domain certificates, self-signed CA/leaf assets
 * and user key assets. The active section is derived from the pathname
 * (`/certificates/domains|self-signed|keys`); search, pagination and the open
 * detail live in the URL so reloads and browser history round-trip.
 */
export default function CertificatesPage() {
  const { t, locale } = useI18n();
  const toast = useToast();
  const location = useLocation();
  const navigate = useNavigate();
  const permissions = useSessionStore((state) => state.permissions);

  const canManageCertificates = permissions.includes('certificates.manage');
  const canManageAssets = permissions.includes('keyassets.manage');
  const canExportAssets = permissions.includes('keyassets.export');
  const canReadSecrets = permissions.includes('secrets.read');

  const mode = modeFromPathname(location.pathname);
  const params = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const searchParam = params.get('search') ?? '';
  const parsedPage = Number.parseInt(params.get('page') ?? '1', 10);
  const page = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  const selectedId = params.get('selected') ?? '';
  const detailOpen = Boolean(selectedId);

  const updateQuery = useCallback(
    (patch: Record<string, string | undefined>, options?: { replace?: boolean; pathname?: string }) => {
      const next = new URLSearchParams(location.search);
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined || value === '') next.delete(key);
        else next.set(key, value);
      }
      const search = next.toString();
      navigate(
        { pathname: options?.pathname ?? location.pathname, search: search ? `?${search}` : '' },
        { replace: options?.replace ?? true },
      );
    },
    [location.pathname, location.search, navigate],
  );

  /* ------------------------------------------------------------------ */
  /* Per-section lists (lazily loaded, cached until an explicit reload)  */
  /* ------------------------------------------------------------------ */
  const [domains, setDomains] = useState<DnsDomainDto[]>([]);
  const [certs, setCerts] = useState<DomainCertificateDto[]>([]);
  const [selfSigned, setSelfSigned] = useState<SelfSignedCertificateDto[]>([]);
  const [assets, setAssets] = useState<KeyAssetDto[]>([]);
  const [totals, setTotals] = useState<Record<Mode, number>>({ domains: 0, self: 0, keys: 0 });
  const [loading, setLoading] = useState(false);
  const [modeErrors, setModeErrors] = useState<Record<Mode, string>>({ domains: '', self: '', keys: '' });
  const [reloadNonce, setReloadNonce] = useState(0);
  const cacheRef = useRef<Record<Mode, string>>({ domains: '', self: '', keys: '' });

  const reload = useCallback(() => {
    setReloadNonce((value) => value + 1);
  }, []);

  useEffect(() => {
    const cacheKey = `${mode}\u0000${searchParam}\u0000${page}\u0000${reloadNonce}`;
    if (cacheRef.current[mode] === cacheKey) return;
    let cancelled = false;
    setLoading(true);
    setModeErrors((current) => (current[mode] ? { ...current, [mode]: '' } : current));
    setTotals((current) => ({ ...current }));

    const run = async () => {
      if (mode === 'domains') {
        const [domainList, certPage] = await Promise.all([
          dnsApi.listDomains(),
          certificatesApi.list({ page, pageSize: PAGE_SIZE, q: searchParam }),
        ]);
        if (cancelled) return;
        setDomains(Array.isArray(domainList) ? domainList : []);
        setCerts(certPage.items ?? []);
        setTotals((current) => ({ ...current, domains: certPage.total ?? certPage.items?.length ?? 0 }));
      } else if (mode === 'self') {
        const result = await certificatesApi.listSelfSignedPage({ page, pageSize: PAGE_SIZE, q: searchParam });
        if (cancelled) return;
        setSelfSigned(result.items ?? []);
        setTotals((current) => ({ ...current, self: result.total ?? result.items?.length ?? 0 }));
      } else {
        const result = await keyAssetsApi.listPage({ page, pageSize: PAGE_SIZE, q: searchParam });
        if (cancelled) return;
        setAssets(result.items ?? []);
        setTotals((current) => ({ ...current, keys: result.total ?? result.items?.length ?? 0 }));
      }
      cacheRef.current[mode] = cacheKey;
    };

    run()
      .catch((error: unknown) => {
        if (cancelled || isAbortError(error)) return;
        const message = errorMessage(error, t('common.loadFailed'));
        setModeErrors((current) => ({ ...current, [mode]: message }));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [mode, searchParam, page, reloadNonce, t]);

  /* ------------------------------------------------------------------ */
  /* Debounced search -> URL                                             */
  /* ------------------------------------------------------------------ */
  const [searchText, setSearchText] = useState(searchParam);
  useEffect(() => {
    setSearchText(searchParam);
  }, [searchParam]);

  useEffect(() => {
    if (searchText === searchParam) return;
    const timer = window.setTimeout(() => {
      updateQuery({ search: searchText || undefined, page: undefined }, { replace: true });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchText, searchParam, updateQuery]);

  /* ------------------------------------------------------------------ */
  /* Derived rows / selection                                            */
  /* ------------------------------------------------------------------ */
  const userAssets = useMemo(() => assets.filter((asset) => !isSystemManagedAsset(asset)), [assets]);
  const selectedCert = selectedId ? certs.find((item) => item.id === selectedId) : undefined;
  const selectedSelf = selectedId ? selfSigned.find((item) => item.id === selectedId) : undefined;
  const selectedAsset = selectedId ? userAssets.find((item) => item.id === selectedId) : undefined;
  const selected = mode === 'domains' ? selectedCert : mode === 'self' ? selectedSelf : selectedAsset;
  const modeError = modeErrors[mode];
  const rowsCount = mode === 'domains' ? certs.length : mode === 'self' ? selfSigned.length : userAssets.length;
  const currentTotal = totals[mode];
  const columnCount = mode === 'domains' ? 4 : 5;
  const detailLoading = Boolean(selectedId) && loading && !selected;
  const detailMissing = Boolean(selectedId) && !loading && !selected && !modeError;
  const showDetail = Boolean(selectedId) && (Boolean(selected) || detailLoading || detailMissing);

  /* ------------------------------------------------------------------ */
  /* Row actions (renew / reissue / regenerate / downloads)              */
  /* ------------------------------------------------------------------ */
  const [rowPending, setRowPending] = useState('');

  async function runRowAction(key: string, action: () => Promise<void>) {
    if (rowPending) return;
    setRowPending(key);
    try {
      await action();
    } catch (error) {
      if (!isAbortError(error)) toast.error(errorMessage(error, t('common.operationFailed')));
    } finally {
      setRowPending((current) => (current === key ? '' : current));
    }
  }

  function renewCertificateRow(cert: DomainCertificateDto) {
    void runRowAction(`domains:${cert.id}`, async () => {
      const result = await certificatesApi.renew(cert.id);
      if (result?.taskId) await waitForTask(result.taskId, TASK_TIMEOUT_MS);
      toast.success(t('certificatesPage.renewAccepted'));
      reload();
    });
  }

  function renewSelfRow(cert: SelfSignedCertificateDto) {
    void runRowAction(`self:${cert.id}`, async () => {
      const renewed = await certificatesApi.renewSelfSigned(cert.id);
      toast.success(t('certificatesPage.selfRenewed'));
      if (renewed?.id) updateQuery({ selected: renewed.id }, { replace: false });
      reload();
    });
  }

  function reissueAssetRow(asset: KeyAssetDto) {
    void runRowAction(`keys:${asset.id}`, async () => {
      const result =
        asset.type === 'ssh_key_pair'
          ? await keyAssetsApi.regenerate(asset.id)
          : await keyAssetsApi.reissue(asset.id);
      if (result?.taskId) await waitForTask(result.taskId, TASK_TIMEOUT_MS);
      toast.success(
        result?.taskId
          ? t('certificatesPage.assetTask', { taskId: result.taskId })
          : t('certificatesPage.assetSaved'),
      );
      reload();
    });
  }

  function downloadAssetFile(asset: KeyAssetDto, kind: string) {
    void runRowAction(`download:${kind}`, async () => {
      const download = await keyAssetsApi.downloadFile(asset.id, kind);
      saveBlobDownload(download);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Dialog plumbing                                                     */
  /* ------------------------------------------------------------------ */
  const [dialog, setDialog] = useState<DialogKind>('');
  const [saving, setSaving] = useState(false);

  const [issueForm, setIssueForm] = useState<IssueFormState>(EMPTY_ISSUE_FORM);
  const [issueErrors, setIssueErrors] = useState<FieldErrors>({});
  const [editingCert, setEditingCert] = useState<DomainCertificateDto | null>(null);

  const [selfForm, setSelfForm] = useState<SelfFormState>(EMPTY_SELF_FORM);
  const [selfErrors, setSelfErrors] = useState<FieldErrors>({});

  const [assetForm, setAssetForm] = useState<AssetFormState>(EMPTY_ASSET_FORM);
  const [assetErrors, setAssetErrors] = useState<FieldErrors>({});
  const [materialTab, setMaterialTab] = useState<AssetImportMaterialTab>(initialAssetImportMaterialTab);
  const [actionError, setActionError] = useState('');

  const [exportTargetId, setExportTargetId] = useState('');
  const [exportPassword, setExportPassword] = useState('');
  const [exportError, setExportError] = useState('');

  const [importFile, setImportFile] = useState<File | null>(null);
  const [importPassword, setImportPassword] = useState('');
  const [importErrors, setImportErrors] = useState<FieldErrors>({});
  const [importPlan, setImportPlan] = useState<ImportPreflightDto | null>(null);
  const [importConfirmOpen, setImportConfirmOpen] = useState(false);
  const [importConfirmChecked, setImportConfirmChecked] = useState(false);
  const [importConfirmError, setImportConfirmError] = useState(false);

  function closeDialog() {
    if (saving) return;
    setDialog('');
    setEditingCert(null);
    setIssueErrors({});
    setSelfErrors({});
    setAssetErrors({});
    setActionError('');
    setImportPlan(null);
    setImportErrors({});
    setImportFile(null);
    setImportPassword('');
    setImportConfirmOpen(false);
    setImportConfirmChecked(false);
    setImportConfirmError(false);
    setExportError('');
  }

  /* ------------------------------------------------------------------ */
  /* Issue / reissue certificates                                        */
  /* ------------------------------------------------------------------ */
  const selfCas = useMemo(
    () => selfSigned.filter((item) => item.kind === 'ca').map((item) => ({ value: item.id, label: item.name })),
    [selfSigned],
  );
  const caOptions = useMemo(
    () => userAssets.filter((item) => item.type === 'ca_certificate').map((item) => ({ value: item.id, label: item.name })),
    [userAssets],
  );
  const domainOptions = useMemo(() => {
    const options = domains.map((item) => ({ value: item.id, label: item.name }));
    if (editingCert?.domainId && !options.some((item) => item.value === editingCert.domainId)) {
      options.push({ value: editingCert.domainId, label: editingCert.domain || editingCert.domainId });
    }
    return options;
  }, [domains, editingCert]);

  const selectedIssueDomain = domains.find((item) => item.id === issueForm.domainId);
  const issuePrefixes = useMemo(() => {
    const managedDomain = selectedIssueDomain?.name ?? '';
    const prefixes: string[] = [];
    if (issueForm.includeRoot) prefixes.push('@');
    if (issueForm.includeWildcard) prefixes.push('*');
    for (const entry of cleanEntries(issueForm.subdomains)) {
      const prefix = prefixFromInput(entry, managedDomain);
      if (prefix) prefixes.push(prefix);
    }
    const unique = uniqueStrings(prefixes);
    return unique.length ? unique : ['@'];
  }, [issueForm, selectedIssueDomain]);
  const issueCoverage = useMemo(
    () =>
      uniqueStrings(
        issuePrefixes
          .map((prefix) => prefixToDomain(prefix, selectedIssueDomain?.name ?? ''))
          .filter(Boolean),
      ),
    [issuePrefixes, selectedIssueDomain],
  );

  function openIssue() {
    setEditingCert(null);
    setIssueForm({ ...EMPTY_ISSUE_FORM, domainId: domains[0]?.id ?? '' });
    setIssueErrors({});
    setDialog('issue');
  }

  function openReissue(cert: DomainCertificateDto) {
    const prefixes = prefixesFromCertificate(cert);
    setEditingCert(cert);
    setIssueForm({
      name: cert.name,
      domainId: cert.domainId || domains[0]?.id || '',
      includeRoot: prefixes.includes('@'),
      includeWildcard: prefixes.includes('*'),
      subdomains: (() => {
        const rest = prefixes.filter((item) => item !== '@' && item !== '*');
        return rest.length ? rest : [''];
      })(),
    });
    setIssueErrors({});
    setDialog('issue');
  }

  async function submitIssue() {
    if (saving || dialog !== 'issue') return;
    const errors = validateIssueCertificateForm({
      name: issueForm.name,
      domainId: issueForm.domainId,
      coverage: issueCoverage,
    });
    setIssueErrors(errors);
    if (Object.keys(errors).length) return;
    setSaving(true);
    try {
      const input = {
        name: issueForm.name.trim(),
        domainId: issueForm.domainId,
        prefixes: uniqueStrings(issuePrefixes),
      };
      const result = editingCert
        ? await certificatesApi.reissue(editingCert.id, input)
        : await certificatesApi.issue(input);
      toast.success(
        result?.taskId
          ? t('certificatesPage.issueTask', { taskId: result.taskId })
          : t('certificatesPage.issued'),
      );
      const savedId = result?.certificate?.id;
      setSaving(false);
      closeDialog();
      if (savedId) updateQuery({ selected: savedId }, { replace: false });
      reload();
    } catch (error) {
      setSaving(false);
      toast.error(errorMessage(error, t('common.operationFailed')));
    }
  }

  /* ------------------------------------------------------------------ */
  /* Self-signed CA / leaf                                               */
  /* ------------------------------------------------------------------ */
  function openSelf(kind: 'self-ca' | 'self-leaf') {
    setSelfForm({ ...EMPTY_SELF_FORM, caId: selfCas[0]?.value ?? '' });
    setSelfErrors({});
    setDialog(kind);
  }

  async function submitSelf() {
    if (saving || (dialog !== 'self-ca' && dialog !== 'self-leaf')) return;
    const isLeaf = dialog === 'self-leaf';
    const errors = validateSelfSignedForm({
      name: selfForm.name,
      commonName: selfForm.commonName,
      caId: selfForm.caId,
      requireCa: isLeaf,
    });
    const years = Number(selfForm.years);
    const days = Number(selfForm.days);
    if (isLeaf) {
      if (!Number.isInteger(days) || days < 1 || days > 3650) errors.days = 'certificatesPage.validationDays';
      if (!cleanEntries(selfForm.dnsNames).length && !cleanEntries(selfForm.ipAddresses).length) {
        errors.dnsNames = 'certificatesPage.validationIdentityRequired';
      }
    } else if (!Number.isInteger(years) || years < 1 || years > 30) {
      errors.years = 'certificatesPage.validationYears';
    }
    setSelfErrors(errors);
    if (Object.keys(errors).length) return;
    setSaving(true);
    try {
      const saved = isLeaf
        ? await certificatesApi.createSelfSignedLeaf({
            name: selfForm.name.trim(),
            caId: selfForm.caId,
            commonName: selfForm.commonName.trim(),
            dnsNames: cleanEntries(selfForm.dnsNames),
            ipAddresses: cleanEntries(selfForm.ipAddresses),
            days,
          })
        : await certificatesApi.createSelfSignedCa({
            name: selfForm.name.trim(),
            commonName: selfForm.commonName.trim(),
            years,
          });
      toast.success(t('certificatesPage.selfSaved'));
      setSaving(false);
      closeDialog();
      if (saved?.id) updateQuery({ selected: saved.id }, { replace: false });
      reload();
    } catch (error) {
      setSaving(false);
      toast.error(errorMessage(error, t('common.operationFailed')));
    }
  }

  /* ------------------------------------------------------------------ */
  /* Key assets: generate / import                                       */
  /* ------------------------------------------------------------------ */
  function openAsset(kind: AssetDialogKind) {
    const type = kind === 'asset-ca' ? 'ca_certificate' : kind === 'asset-tls' ? 'tls_certificate' : 'ssh_key_pair';
    setAssetForm({ ...EMPTY_ASSET_FORM, type, parentAssetId: caOptions[0]?.value ?? '' });
    setAssetErrors({});
    setActionError('');
    setMaterialTab(initialAssetImportMaterialTab());
    setDialog(kind);
  }

  async function submitAsset() {
    if (saving) return;
    const kind = dialog;
    if (kind !== 'asset-ca' && kind !== 'asset-tls' && kind !== 'asset-ssh' && kind !== 'asset-import') return;
    const isImport = kind === 'asset-import';
    const effectiveType = isImport ? assetForm.type : kind === 'asset-ca' ? 'ca_certificate' : kind === 'asset-tls' ? 'tls_certificate' : 'ssh_key_pair';
    const isSsh = effectiveType === 'ssh_key_pair';
    const isTls = effectiveType === 'tls_certificate';
    const errors = validateKeyAssetForm({
      name: assetForm.name,
      commonName: assetForm.commonName,
      requireCommonName: !isSsh,
      parentAssetId: assetForm.parentAssetId,
      requireParent: isTls,
    });
    const keySize = Number(assetForm.keySize);
    if (assetForm.algorithm === 'rsa' && (!Number.isInteger(keySize) || keySize < 1024 || keySize > 8192)) {
      errors.keySize = 'certificatesPage.validationKeySize';
    }
    if (kind === 'asset-ca') {
      const years = Number(assetForm.years);
      if (!Number.isInteger(years) || years < 1 || years > 30) errors.years = 'certificatesPage.validationYears';
    }
    if (isTls) {
      const days = Number(assetForm.days);
      if (!Number.isInteger(days) || days < 1 || days > 3650) errors.days = 'certificatesPage.validationDays';
    }
    setAssetErrors(errors);
    if (Object.keys(errors).length) return;

    const name = assetForm.name.trim();
    const commonName = assetForm.commonName.trim();
    const algorithm = assetForm.algorithm;
    const rsaKeySize = algorithm === 'rsa' ? keySize : 0;
    setSaving(true);
    setActionError('');
    try {
      let savedId = '';
      if (kind === 'asset-ca') {
        const result = await keyAssetsApi.createCa({
          name,
          commonName,
          algorithm,
          keySize: rsaKeySize,
          years: Number(assetForm.years),
          validityDays: 0,
        });
        savedId = result?.asset?.id ?? '';
      } else if (kind === 'asset-tls') {
        const result = await keyAssetsApi.createTls({
          name,
          parentAssetId: assetForm.parentAssetId,
          caId: assetForm.parentAssetId,
          commonName,
          algorithm,
          keySize: rsaKeySize,
          dnsNames: cleanEntries(assetForm.dnsNames),
          ipAddresses: cleanEntries(assetForm.ipAddresses),
          days: Number(assetForm.days),
          validityDays: 0,
        });
        savedId = result?.asset?.id ?? '';
      } else if (kind === 'asset-ssh') {
        const result = await keyAssetsApi.generateSsh({
          name,
          algorithm,
          keySize: rsaKeySize,
          comment: assetForm.comment.trim(),
        });
        savedId = result?.asset?.id ?? '';
      } else {
        const result = await keyAssetsApi.importOne({
          type: assetForm.type,
          name,
          parentAssetId: isTls ? assetForm.parentAssetId : undefined,
          commonName: isSsh ? undefined : commonName,
          algorithm,
          keySize: rsaKeySize,
          certificatePem: assetForm.certificatePem,
          privateKeyPem: assetForm.privateKeyPem,
          publicKey: assetForm.publicKey.trim() || undefined,
        });
        savedId = result?.asset?.id ?? '';
      }
      toast.success(t('certificatesPage.assetSaved'));
      setSaving(false);
      closeDialog();
      if (savedId) updateQuery({ selected: savedId }, { replace: false });
      reload();
    } catch (error) {
      const message = errorMessage(error, t('common.saveFailed'));
      setSaving(false);
      if (isImport) setActionError(message);
      toast.error(message);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Export (single asset or every user asset)                           */
  /* ------------------------------------------------------------------ */
  function openExport(asset?: KeyAssetDto) {
    setExportTargetId(asset?.id ?? selectedAsset?.id ?? '');
    setExportPassword('');
    setExportError('');
    setDialog('asset-export');
  }

  async function submitExport() {
    if (saving) return;
    if (exportPassword.length < EXPORT_MIN_PASSWORD) {
      setExportError('certificatesPage.exportPasswordMin');
      return;
    }
    setExportError('');
    setSaving(true);
    try {
      const assetIds = exportTargetId ? [exportTargetId] : userAssets.map((item) => item.id);
      const result = await keyAssetsApi.createExport({ assetIds, password: exportPassword });
      if (result?.taskId) await waitForTask(result.taskId, TASK_TIMEOUT_MS);
      const download = await keyAssetsApi.downloadExport(result.taskId);
      saveBlobDownload(download);
      toast.success(t('certificatesPage.exportTask', { taskId: result.taskId }));
      setSaving(false);
      closeDialog();
    } catch (error) {
      setSaving(false);
      toast.error(errorMessage(error, t('common.operationFailed')));
    }
  }

  /* ------------------------------------------------------------------ */
  /* Encrypted archive batch import (preflight -> execute)               */
  /* ------------------------------------------------------------------ */
  function openBatchImport() {
    setImportFile(null);
    setImportPassword('');
    setImportErrors({});
    setImportPlan(null);
    setActionError('');
    setImportConfirmOpen(false);
    setImportConfirmChecked(false);
    setImportConfirmError(false);
    setDialog('asset-preflight');
  }

  async function preflightImport() {
    if (saving || dialog !== 'asset-preflight') return;
    const errors: FieldErrors = {};
    if (!importFile) errors.archive = 'certificatesPage.validationArchiveRequired';
    if (!importPassword) errors.password = 'certificatesPage.validationPasswordRequired';
    setImportErrors(errors);
    if (Object.keys(errors).length || !importFile) return;
    setSaving(true);
    setActionError('');
    setImportPlan(null);
    try {
      const plan = await keyAssetsApi.preflightImport(importFile, importPassword);
      setImportPlan(plan);
      setImportConfirmChecked(false);
      setImportConfirmError(false);
    } catch (error) {
      const message = errorMessage(error, t('common.operationFailed'));
      setActionError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  async function executeImport(confirmDanger: boolean) {
    if (!importPlan || saving) return;
    setSaving(true);
    setActionError('');
    try {
      const result = await keyAssetsApi.executeImport(importPlan.planId, {
        strategy: 'overwrite',
        confirmOverwriteInUse: confirmDanger,
        confirmDangerousOverwrite: confirmDanger,
        resolutions: [],
      });
      if (result?.taskId) await waitForTask(result.taskId, TASK_TIMEOUT_MS);
      toast.success(t('certificatesPage.importTask', { taskId: result?.taskId ?? '' }));
      setSaving(false);
      setImportConfirmOpen(false);
      closeDialog();
      reload();
    } catch (error) {
      const message = errorMessage(error, t('common.operationFailed'));
      setSaving(false);
      setImportConfirmOpen(false);
      setActionError(message);
      toast.error(message);
    }
  }

  function requestExecuteImport() {
    if (!importPlan || saving) return;
    if (importPlan.requiresDangerConfirm) {
      setImportConfirmChecked(false);
      setImportConfirmError(false);
      setImportConfirmOpen(true);
      return;
    }
    void executeImport(false);
  }

  /* ------------------------------------------------------------------ */
  /* Delete (certificate / self-signed / key asset)                      */
  /* ------------------------------------------------------------------ */
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const [deleting, setDeleting] = useState(false);

  function askDelete(kind: Mode, id: string, name: string) {
    setDeleteError('');
    setDeleting(false);
    setDeleteTarget({ kind, id, name });
  }

  function closeDelete() {
    if (deleting) return;
    setDeleteTarget(null);
    setDeleteError('');
  }

  async function confirmDelete() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setDeleteError('');
    try {
      if (deleteTarget.kind === 'domains') await certificatesApi.delete(deleteTarget.id);
      else if (deleteTarget.kind === 'self') await certificatesApi.deleteSelfSigned(deleteTarget.id);
      else await keyAssetsApi.delete(deleteTarget.id);
      toast.success(t('certificatesPage.deleted'));
      const removedId = deleteTarget.id;
      const removedKind = deleteTarget.kind;
      setDeleteTarget(null);
      if (removedKind === mode && selectedId === removedId) {
        updateQuery({ selected: undefined }, { replace: true });
      }
      reload();
    } catch (error) {
      const message = errorMessage(error, t('common.operationFailed'));
      setDeleteError(message);
      toast.error(message);
    } finally {
      setDeleting(false);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Reveal secrets                                                      */
  /* ------------------------------------------------------------------ */
  const [secretTargetId, setSecretTargetId] = useState('');
  const [secretName, setSecretName] = useState('');
  const [secretLoading, setSecretLoading] = useState(false);
  const [secretError, setSecretError] = useState('');
  const [secretItems, setSecretItems] = useState<SecretRevealItem[]>([]);
  const secretRequestRef = useRef(0);

  async function openRevealSecret() {
    if (!selectedId || !selected) return;
    const requestId = secretRequestRef.current + 1;
    secretRequestRef.current = requestId;
    setSecretTargetId(selectedId);
    setSecretName(selected.name);
    setSecretLoading(true);
    setSecretError('');
    setSecretItems([]);
    try {
      let items: SecretRevealItem[] = [];
      if (mode === 'domains') {
        const secret = await certificatesApi.secret(selectedId);
        if (requestId !== secretRequestRef.current) return;
        const base = fileSlug(secret.name || selected.name);
        if (secret.certificatePem) {
          items.push({
            key: 'certificate',
            label: t('certificatesPage.certificatePem'),
            value: secret.certificatePem,
            filename: `${base}.crt`,
          });
        }
        if (secret.privateKeyPem) {
          items.push({
            key: 'privateKey',
            label: t('certificatesPage.privateKeyPem'),
            value: secret.privateKeyPem,
            masked: true,
            filename: `${base}.key`,
          });
        }
      } else {
        const secret = await keyAssetsApi.secret(selectedId);
        if (requestId !== secretRequestRef.current) return;
        const base = fileSlug(secret.name || selected.name);
        if (secret.certificatePem) {
          items.push({
            key: 'certificate',
            label: t('certificatesPage.certificatePem'),
            value: secret.certificatePem,
            filename: `${base}.crt`,
          });
        }
        if (secret.privateKeyPem) {
          items.push({
            key: 'privateKey',
            label: t('certificatesPage.privateKeyPem'),
            value: secret.privateKeyPem,
            masked: true,
            filename: `${base}.key`,
          });
        }
        if (secret.publicKey) {
          items.push({
            key: 'publicKey',
            label: t('certificatesPage.publicKey'),
            value: secret.publicKey,
            filename: `${base}.pub`,
          });
        }
      }
      setSecretItems(items);
    } catch (error) {
      if (requestId !== secretRequestRef.current) return;
      setSecretError(errorMessage(error, t('common.loadFailed')));
    } finally {
      if (requestId === secretRequestRef.current) setSecretLoading(false);
    }
  }

  function closeRevealSecret() {
    secretRequestRef.current += 1;
    setSecretTargetId('');
    setSecretLoading(false);
  }

  /* ------------------------------------------------------------------ */
  /* Navigation helpers                                                  */
  /* ------------------------------------------------------------------ */
  const openDetail = useCallback(
    (id: string) => {
      updateQuery({ selected: id }, { replace: false });
    },
    [updateQuery],
  );

  const closeDetail = useCallback(() => {
    updateQuery({ selected: undefined }, { replace: true });
  }, [updateQuery]);

  function switchMode(nextMode: string) {
    const next = nextMode as Mode;
    if (!MODE_PATHS[next] || next === mode) return;
    navigate(MODE_PATHS[next], { replace: true });
  }

  function handlePageChange(next: number) {
    updateQuery({ page: next > 1 ? String(next) : undefined, search: searchText || undefined });
  }

  function handleRefresh() {
    if (loading) return;
    reload();
  }

  /* ------------------------------------------------------------------ */
  /* Labels                                                              */
  /* ------------------------------------------------------------------ */
  function selfSignedKindLabel(kind: string) {
    return kind === 'ca' ? t('certificatesPage.kindCa') : t('certificatesPage.kindLeaf');
  }

  function assetTypeLabel(type: string) {
    if (type === 'ca_certificate') return t('certificatesPage.assetCa');
    if (type === 'tls_certificate') return t('certificatesPage.assetTls');
    if (type === 'ssh_key_pair') return t('certificatesPage.assetSsh');
    return type || t('common.notAvailable');
  }

  function statusBadge(view: StatusView, params?: Record<string, string | number>) {
    return <StatusBadge status={view.labelKey} tone={view.tone} label={t(view.labelKey, params)} />;
  }

  function fileKindLabel(kind: string) {
    if (kind === 'certificate') return t('certificatesPage.fileCertificate');
    if (kind === 'private_key') return t('certificatesPage.filePrivateKey');
    if (kind === 'public_key') return t('certificatesPage.filePublicKey');
    if (kind === 'ssh_public_key') return t('certificatesPage.fileSshPublicKey');
    return kind;
  }

  function displayEntries(entries?: string[]) {
    const cleaned = cleanEntries(entries ?? []);
    return cleaned.length ? cleaned.join(', ') : t('common.notAvailable');
  }

  const modeTitle =
    mode === 'domains'
      ? t('routes.certificates.title')
      : mode === 'self'
        ? t('routes.selfSigned.title')
        : t('routes.keys.title');
  const modeDescription =
    mode === 'domains'
      ? t('routes.certificates.description')
      : mode === 'self'
        ? t('routes.selfSigned.description')
        : t('routes.keys.description');
  // `t` is recreated on every render, so key the memo on the locale instead:
  // Tabs re-measures whenever its `tabs` prop identity changes, and an unstable
  // array combined with its synchronous measure can otherwise loop in tests.
  const modeTabs = useMemo(
    () => [
      { value: 'domains', label: t('routes.certificates.title') },
      { value: 'self', label: t('routes.selfSigned.title') },
      { value: 'keys', label: t('routes.keys.title') },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locale],
  );

  const detailTitle = selected?.name ?? (detailLoading ? t('common.loading') : '');
  let detailDescription = '';
  if (selectedCert) {
    const coverage = uniqueStrings([selectedCert.domain, ...(selectedCert.domains ?? [])].filter(Boolean));
    detailDescription = coverage.join(', ');
  } else if (selectedSelf) {
    detailDescription = selectedSelf.commonName;
  } else if (selectedAsset) {
    detailDescription = `${assetTypeLabel(selectedAsset.type)}${selectedAsset.algorithm ? ` · ${selectedAsset.algorithm}` : ''}`;
  }

  /* ------------------------------------------------------------------ */
  /* List pieces                                                         */
  /* ------------------------------------------------------------------ */
  const emptyMeta =
    mode === 'domains'
      ? { icon: <ShieldCheck aria-hidden="true" />, title: 'certificatesPage.noCertificates', hint: 'certificatesPage.noCertificatesHint' }
      : mode === 'self'
        ? { icon: <FileKey aria-hidden="true" />, title: 'certificatesPage.noSelf', hint: 'certificatesPage.noSelfHint' }
        : { icon: <KeyRound aria-hidden="true" />, title: 'certificatesPage.noAssets', hint: 'certificatesPage.noAssetsHint' };

  const toolbarActions = (
    <div className="cert-toolbar-actions">
      <Button
        type="button"
        variant="secondary"
        size="sm"
        icon={<RefreshCw aria-hidden="true" />}
        loading={loading}
        onClick={handleRefresh}
      >
        {t('common.refresh')}
      </Button>
      {mode === 'domains' && canManageCertificates ? (
        <Button
          type="button"
          variant="primary"
          size="sm"
          icon={<Plus aria-hidden="true" />}
          data-perm-anchor="certificates.manage.issue"
          onClick={openIssue}
        >
          {t('certificatesPage.issue')}
        </Button>
      ) : null}
      {mode === 'self' && canManageCertificates ? (
        <Button
          type="button"
          variant="primary"
          size="sm"
          icon={<Plus aria-hidden="true" />}
          onClick={() => openSelf('self-ca')}
        >
          {t('certificatesPage.generateCa')}
        </Button>
      ) : null}
      {mode === 'keys' && (canManageAssets || canExportAssets) ? (
        <>
          {canManageAssets ? (
            <>
              <Button
                type="button"
                variant="primary"
                size="sm"
                icon={<KeyRound aria-hidden="true" />}
                data-perm-anchor="keyassets.manage.generate"
                onClick={() => openAsset('asset-ssh')}
              >
                {t('certificatesPage.generateSsh')}
              </Button>
              <Menu
                align="end"
                ariaLabel={t('certificatesPage.new')}
                trigger={
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    iconAfter={<ChevronDown aria-hidden="true" />}
                    aria-label={t('certificatesPage.new')}
                  >
                    {t('certificatesPage.new')}
                  </Button>
                }
                items={[
                  { label: t('certificatesPage.generateCa'), icon: <Plus aria-hidden="true" />, onSelect: () => openAsset('asset-ca') },
                  { label: t('certificatesPage.generateTls'), icon: <Plus aria-hidden="true" />, onSelect: () => openAsset('asset-tls') },
                  { label: t('certificatesPage.batchImport'), icon: <FileArchive aria-hidden="true" />, onSelect: openBatchImport },
                ]}
              />
            </>
          ) : (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={<FileArchive aria-hidden="true" />}
              onClick={() => openExport()}
            >
              {t('certificatesPage.exportAsset')}
            </Button>
          )}
        </>
      ) : null}
    </div>
  );

  /* ------------------------------------------------------------------ */
  /* Row action cells                                                    */
  /* ------------------------------------------------------------------ */
  function domainActions(row: DomainCertificateDto) {
    const ownKey = `domains:${row.id}`;
    const busy = Boolean(rowPending);
    const renewable = canRenewCertificate(row);
    const menuItems: MenuItem[] = canManageCertificates
      ? [
          {
            label: t('certificatesPage.renew'),
            icon: <RotateCcw aria-hidden="true" />,
            disabled: !renewable,
            onSelect: () => renewCertificateRow(row),
          },
          {
            label: t('certificatesPage.adjustReissue'),
            icon: <Wrench aria-hidden="true" />,
            onSelect: () => openReissue(row),
          },
          {
            label: t('common.delete'),
            icon: <Trash2 aria-hidden="true" />,
            danger: true,
            separatorBefore: true,
            onSelect: () => askDelete('domains', row.id, row.name),
          },
        ]
      : [];
    return (
      <div className="cert-actions">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          icon={<Eye aria-hidden="true" />}
          onClick={() => openDetail(row.id)}
        >
          {t('common.details')}
        </Button>
        {canManageCertificates ? (
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              icon={<RotateCcw aria-hidden="true" />}
              loading={rowPending === ownKey}
              disabled={!renewable || (busy && rowPending !== ownKey)}
              title={renewable ? undefined : t('certificatesPage.renewUnavailable')}
              onClick={() => renewCertificateRow(row)}
            >
              {t('certificatesPage.renew')}
            </Button>
            <Menu
              align="end"
              ariaLabel={t('common.moreActions')}
              items={menuItems}
              trigger={
                <IconButton
                  type="button"
                  variant="ghost"
                  size="sm"
                  label={t('common.moreActions')}
                  icon={<MoreHorizontal aria-hidden="true" />}
                  disabled={busy}
                />
              }
            />
          </>
        ) : null}
      </div>
    );
  }

  function selfActions(row: SelfSignedCertificateDto) {
    const ownKey = `self:${row.id}`;
    const busy = Boolean(rowPending);
    const menuItems: MenuItem[] = [
      {
        label: t('certificatesPage.reissue'),
        icon: <RotateCcw aria-hidden="true" />,
        onSelect: () => renewSelfRow(row),
      },
      {
        label: t('certificatesPage.generateLeaf'),
        icon: <Plus aria-hidden="true" />,
        onSelect: () => openSelf('self-leaf'),
      },
      {
        label: t('common.delete'),
        icon: <Trash2 aria-hidden="true" />,
        danger: true,
        separatorBefore: true,
        onSelect: () => askDelete('self', row.id, row.name),
      },
    ];
    return (
      <div className="cert-actions">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          icon={<Eye aria-hidden="true" />}
          onClick={() => openDetail(row.id)}
        >
          {t('common.details')}
        </Button>
        {canManageCertificates ? (
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              icon={<RotateCcw aria-hidden="true" />}
              loading={rowPending === ownKey}
              disabled={busy && rowPending !== ownKey}
              onClick={() => renewSelfRow(row)}
            >
              {t('certificatesPage.reissue')}
            </Button>
            <Menu
              align="end"
              ariaLabel={t('common.moreActions')}
              items={menuItems}
              trigger={
                <IconButton
                  type="button"
                  variant="ghost"
                  size="sm"
                  label={t('common.moreActions')}
                  icon={<MoreHorizontal aria-hidden="true" />}
                  disabled={busy}
                />
              }
            />
          </>
        ) : null}
      </div>
    );
  }

  function assetActions(row: KeyAssetDto) {
    const ownKey = `keys:${row.id}`;
    const busy = Boolean(rowPending);
    const canRegenerate = Boolean(row.canReissue || row.canRegenerate);
    const label = row.type === 'ssh_key_pair' ? t('certificatesPage.regenerate') : t('certificatesPage.reissue');
    const menuItems: MenuItem[] = [];
    if (canManageAssets) {
      menuItems.push({
        label,
        icon: <RotateCcw aria-hidden="true" />,
        disabled: !canRegenerate,
        onSelect: () => reissueAssetRow(row),
      });
    }
    if (canExportAssets) {
      menuItems.push({
        label: <span data-perm-anchor="keyassets.export.download">{t('certificatesPage.exportAsset')}</span>,
        icon: <FileArchive aria-hidden="true" />,
        onSelect: () => openExport(row),
      });
    }
    if (canManageAssets) {
      menuItems.push({
        label: t('certificatesPage.importAsset'),
        icon: <KeyRound aria-hidden="true" />,
        onSelect: () => openAsset('asset-import'),
      });
      menuItems.push({
        label: t('common.delete'),
        icon: <Trash2 aria-hidden="true" />,
        danger: true,
        separatorBefore: true,
        disabled: !row.canDelete,
        onSelect: () => {
          if (row.canDelete) askDelete('keys', row.id, row.name);
        },
      });
    }
    return (
      <div className="cert-actions">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          icon={<Eye aria-hidden="true" />}
          onClick={() => openDetail(row.id)}
        >
          {t('common.details')}
        </Button>
        {canManageAssets ? (
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              icon={<RotateCcw aria-hidden="true" />}
              loading={rowPending === ownKey}
              disabled={!canRegenerate || (busy && rowPending !== ownKey)}
              onClick={() => reissueAssetRow(row)}
            >
              {label}
            </Button>
            <Menu
              align="end"
              ariaLabel={t('common.moreActions')}
              items={menuItems}
              trigger={
                <IconButton
                  type="button"
                  variant="ghost"
                  size="sm"
                  label={t('common.moreActions')}
                  icon={<MoreHorizontal aria-hidden="true" />}
                  disabled={busy}
                />
              }
            />
          </>
        ) : canExportAssets ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            icon={<FileArchive aria-hidden="true" />}
            data-perm-anchor="keyassets.export.download"
            onClick={() => openExport(row)}
          >
            {t('certificatesPage.exportAsset')}
          </Button>
        ) : null}
      </div>
    );
  }

  /* ------------------------------------------------------------------ */
  /* Detail panels                                                       */
  /* ------------------------------------------------------------------ */
  const detailActions =
    selected ? (
      <div className="cert-actions">
        {canReadSecrets ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            icon={<KeyRound aria-hidden="true" />}
            onClick={() => void openRevealSecret()}
          >
            {t('secrets.reveal')}
          </Button>
        ) : null}
        {selectedCert && canManageCertificates ? (
          <>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={<RotateCcw aria-hidden="true" />}
              loading={rowPending === `domains:${selectedCert.id}`}
              disabled={!canRenewCertificate(selectedCert) || (Boolean(rowPending) && rowPending !== `domains:${selectedCert.id}`)}
              title={canRenewCertificate(selectedCert) ? undefined : t('certificatesPage.renewUnavailable')}
              onClick={() => renewCertificateRow(selectedCert)}
            >
              {t('certificatesPage.renew')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={<Wrench aria-hidden="true" />}
              disabled={Boolean(rowPending)}
              onClick={() => openReissue(selectedCert)}
            >
              {t('certificatesPage.adjustReissue')}
            </Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              icon={<Trash2 aria-hidden="true" />}
              disabled={Boolean(rowPending)}
              onClick={() => askDelete('domains', selectedCert.id, selectedCert.name)}
            >
              {t('common.delete')}
            </Button>
          </>
        ) : null}
        {selectedSelf && canManageCertificates ? (
          <>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={<RotateCcw aria-hidden="true" />}
              loading={rowPending === `self:${selectedSelf.id}`}
              disabled={Boolean(rowPending) && rowPending !== `self:${selectedSelf.id}`}
              onClick={() => renewSelfRow(selectedSelf)}
            >
              {t('certificatesPage.reissue')}
            </Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              icon={<Trash2 aria-hidden="true" />}
              disabled={Boolean(rowPending)}
              onClick={() => askDelete('self', selectedSelf.id, selectedSelf.name)}
            >
              {t('common.delete')}
            </Button>
          </>
        ) : null}
        {selectedAsset && canManageAssets ? (
          <>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={<RotateCcw aria-hidden="true" />}
              loading={rowPending === `keys:${selectedAsset.id}`}
              disabled={!selectedAsset.canReissue && !selectedAsset.canRegenerate}
              onClick={() => reissueAssetRow(selectedAsset)}
            >
              {selectedAsset.type === 'ssh_key_pair' ? t('certificatesPage.regenerate') : t('certificatesPage.reissue')}
            </Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              icon={<Trash2 aria-hidden="true" />}
              disabled={!selectedAsset.canDelete}
              onClick={() => askDelete('keys', selectedAsset.id, selectedAsset.name)}
            >
              {t('common.delete')}
            </Button>
          </>
        ) : null}
      </div>
    ) : undefined;

  function renderDetail() {
    if (detailLoading) {
      return (
        <div className="cert-detail-grid" aria-busy="true">
          {[0, 1].map((column) => (
            <section className="cert-card" key={column}>
              <div className="cert-card-head">
                <Skeleton width={column === 0 ? 96 : 72} height={14} />
              </div>
              <div className="cert-card-body cert-skeleton-list">
                <Skeleton lines={4} height={12} />
              </div>
            </section>
          ))}
          <span className="cert-sr-only" role="status">
            {t('common.loading')}
          </span>
        </div>
      );
    }
    if (detailMissing) {
      return (
        <div className="cert-state">
          <EmptyState
            icon={<SearchX aria-hidden="true" />}
            title={t('certificatesPage.notFound')}
            description={t('certificatesPage.notFoundHint')}
            action={
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={<ArrowLeft aria-hidden="true" />}
                onClick={closeDetail}
              >
                {t('common.backToList')}
              </Button>
            }
          />
        </div>
      );
    }
    if (selectedCert) {
      const coverage = uniqueStrings([selectedCert.domain, ...(selectedCert.domains ?? [])].filter(Boolean));
      const stateKey = certificateState(selectedCert);
      return (
        <div className="cert-detail-grid">
          <section className="cert-card" aria-labelledby="cert-detail-coverage">
            <header className="cert-card-head">
              <h2 className="cert-card-title" id="cert-detail-coverage">
                {t('certificatesPage.coverage')}
              </h2>
            </header>
            <div className="cert-card-body">
              <div className="cert-coverage">
                {coverage.length ? (
                  coverage.map((item) => (
                    <Badge key={item} tone="info" size="sm">
                      {item}
                    </Badge>
                  ))
                ) : (
                  <span className="cert-empty-note">{t('common.notAvailable')}</span>
                )}
              </div>
              {selectedCert.lastError ? (
                <InfoBar tone="danger" title={t('certificatesPage.lastError')}>
                  <p>{selectedCert.lastError}</p>
                </InfoBar>
              ) : null}
            </div>
          </section>
          <section className="cert-card" aria-labelledby="cert-detail-details">
            <header className="cert-card-head">
              <h2 className="cert-card-title" id="cert-detail-details">
                {t('common.details')}
              </h2>
            </header>
            <div className="cert-card-body">
              <PropertyList
                columns={1}
                items={[
                  {
                    label: t('common.status'),
                    value: (
                      <StatusBadge status={stateKey} tone={certificateTone(selectedCert)} label={t(stateKey)} />
                    ),
                  },
                  {
                    label: t('certificatesPage.expiresAt'),
                    value: selectedCert.notAfter
                      ? formatDateTime(selectedCert.notAfter, '—')
                      : selectedCert.status === 'pending'
                        ? t('certificatesPage.statusPending')
                        : selectedCert.status === 'issuing'
                          ? t('certificatesPage.statusIssuing')
                          : '—',
                  },
                  {
                    label: t('certificatesPage.issuer'),
                    value: selectedCert.issuer || t('common.notAvailable'),
                  },
                ]}
              />
            </div>
          </section>
        </div>
      );
    }
    if (selectedSelf) {
      return (
        <div className="cert-detail-grid">
          <section className="cert-card" aria-labelledby="cert-detail-details">
            <header className="cert-card-head">
              <h2 className="cert-card-title" id="cert-detail-details">
                {t('common.details')}
              </h2>
            </header>
            <div className="cert-card-body">
              <PropertyList
                columns={1}
                items={[
                  {
                    label: t('common.type'),
                    value: (
                      <Badge tone="neutral" size="sm">
                        {selfSignedKindLabel(selectedSelf.kind)}
                      </Badge>
                    ),
                  },
                  {
                    label: t('common.status'),
                    value: statusBadge(selfSignedStatus(selectedSelf)),
                  },
                  {
                    label: t('certificatesPage.fingerprint'),
                    value: selectedSelf.fingerprint || t('common.notAvailable'),
                    mono: true,
                  },
                  {
                    label: t('certificatesPage.expiresAt'),
                    value: formatDateTime(selectedSelf.notAfter, '—'),
                  },
                ]}
              />
            </div>
          </section>
          <section className="cert-card" aria-labelledby="cert-detail-names">
            <header className="cert-card-head">
              <h2 className="cert-card-title" id="cert-detail-names">
                {t('certificatesPage.dnsNames')}
              </h2>
            </header>
            <div className="cert-card-body">
              <PropertyList
                columns={1}
                items={[
                  { label: t('certificatesPage.dnsNames'), value: displayEntries(selectedSelf.dnsNames) },
                  { label: t('certificatesPage.ipAddresses'), value: displayEntries(selectedSelf.ipAddresses) },
                ]}
              />
            </div>
          </section>
        </div>
      );
    }
    if (selectedAsset) {
      return (
        <div className="cert-detail-grid">
          <section className="cert-card" aria-labelledby="cert-detail-details">
            <header className="cert-card-head">
              <h2 className="cert-card-title" id="cert-detail-details">
                {t('common.details')}
              </h2>
            </header>
            <div className="cert-card-body">
              <PropertyList
                columns={1}
                items={[
                  {
                    label: t('common.type'),
                    value: (
                      <Badge tone="neutral" size="sm">
                        {assetTypeLabel(selectedAsset.type)}
                      </Badge>
                    ),
                  },
                  {
                    label: t('common.status'),
                    value: (
                      <div className="cert-statuses">
                        {statusBadge(
                          assetExpiryStatus(selectedAsset) ?? assetNoExpiryStatus(),
                        )}
                        {statusBadge(assetUsageStatus(selectedAsset), {
                          count: selectedAsset.referenceCount ?? 0,
                        })}
                      </div>
                    ),
                  },
                  {
                    label: t('certificatesPage.algorithm'),
                    value: selectedAsset.algorithm || t('common.notAvailable'),
                  },
                  {
                    label: t('certificatesPage.fingerprint'),
                    value: selectedAsset.fingerprint || t('common.notAvailable'),
                    mono: true,
                  },
                  {
                    label: t('certificatesPage.references'),
                    value: String(selectedAsset.referenceCount ?? 0),
                  },
                  {
                    label: t('certificatesPage.children'),
                    value: String(selectedAsset.childCount ?? 0),
                  },
                  {
                    label: t('certificatesPage.expiresAt'),
                    value: selectedAsset.notAfter
                      ? formatDateTime(selectedAsset.notAfter, '—')
                      : t('certificatesPage.neverExpires'),
                  },
                ]}
              />
            </div>
          </section>
          <section className="cert-card" aria-labelledby="cert-detail-downloads">
            <header className="cert-card-head">
              <h2 className="cert-card-title" id="cert-detail-downloads">
                {t('certificatesPage.downloads')}
              </h2>
            </header>
            <div className="cert-card-body">
              {selectedAsset.downloadKinds?.length ? (
                <div className="cert-downloads">
                  {selectedAsset.downloadKinds.map((kind) => (
                    <Button
                      key={kind}
                      type="button"
                      variant="secondary"
                      size="sm"
                      icon={<Download aria-hidden="true" />}
                      loading={rowPending === `download:${kind}`}
                      disabled={Boolean(rowPending) && rowPending !== `download:${kind}`}
                      onClick={() => downloadAssetFile(selectedAsset, kind)}
                    >
                      {fileKindLabel(kind)}
                    </Button>
                  ))}
                </div>
              ) : (
                <p className="cert-empty-note">{t('common.notAvailable')}</p>
              )}
            </div>
          </section>
        </div>
      );
    }
    return null;
  }

  const exportTargetName = exportTargetId
    ? (userAssets.find((item) => item.id === exportTargetId)?.name ?? null)
    : null;

  /* ------------------------------------------------------------------ */
  /* Render                                                              */
  /* ------------------------------------------------------------------ */
  return (
    <Page className="cert-page">
      <PageHeader
        title={modeTitle}
        description={modeDescription}
        actions={toolbarActions}
      />
      <PageBody fill className="cert-body">
        <section
          className="cert-layer"
          aria-label={t('certificatesPage.sectionTabs')}
        >
            <Tabs
              tabs={modeTabs}
              value={mode}
              onChange={switchMode}
              ariaLabel={t('certificatesPage.sectionTabs')}
              className="cert-tabs"
            />
            <PageToolbar className="cert-toolbar">
              <div className="cert-search">
                <SearchInput
                  value={searchText}
                  onChange={setSearchText}
                  placeholder={t('certificatesPage.searchPlaceholder')}
                  ariaLabel={t('common.search')}
                />
              </div>
              {modeError ? null : (
                <span className="cert-count text-caption" aria-live="polite">
                  {t('certificatesPage.total')}: {currentTotal}
                </span>
              )}
            </PageToolbar>

            {modeError && rowsCount > 0 ? (
              <InfoBar tone="danger" title={t('common.loadFailed')} className="cert-notice">
                <div className="cert-notice-body">
                  <p>{modeError}</p>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    icon={<RefreshCw aria-hidden="true" />}
                    loading={loading}
                    onClick={handleRefresh}
                  >
                    {t('common.retry')}
                  </Button>
                </div>
              </InfoBar>
            ) : null}

            <div className="cert-table-region" aria-busy={loading || undefined}>
              <Table wrapped stickyHeader wrapClassName="fill-scroll" className="cert-table">
                <thead>
                  <tr>
                    <th scope="col">{t('common.name')}</th>
                    {mode === 'domains' ? (
                      <th scope="col">{t('common.status')}</th>
                    ) : (
                      <>
                        <th scope="col">{t('common.type')}</th>
                        <th scope="col">{t('common.status')}</th>
                      </>
                    )}
                    <th scope="col">{t('certificatesPage.expiresAt')}</th>
                    <th scope="col" className="cert-col-actions">
                      {t('common.actions')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {!loading && rowsCount === 0 && modeError ? (
                    <TableEmptyRow colSpan={columnCount}>
                      <EmptyState
                        compact
                        icon={<RefreshCw aria-hidden="true" />}
                        title={t('common.loadFailed')}
                        description={modeError}
                        action={
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            icon={<RefreshCw aria-hidden="true" />}
                            loading={loading}
                            onClick={handleRefresh}
                          >
                            {t('common.retry')}
                          </Button>
                        }
                      />
                    </TableEmptyRow>
                  ) : null}
                  {loading && rowsCount === 0 && !modeError ? (
                    <TableEmptyRow colSpan={columnCount}>
                      <span className="row cert-loading">
                        <Spinner size="sm" /> {t('common.loading')}
                      </span>
                    </TableEmptyRow>
                  ) : null}
                  {!loading && rowsCount === 0 && !modeError ? (
                    <TableEmptyRow colSpan={columnCount}>
                      <EmptyState
                        compact
                        icon={searchParam ? <SearchX aria-hidden="true" /> : emptyMeta.icon}
                        title={searchParam ? t('common.filterEmpty') : t(emptyMeta.title)}
                        description={searchParam ? t('common.filterEmptyHint') : t(emptyMeta.hint)}
                        action={
                          searchParam ? (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => {
                                setSearchText('');
                              }}
                            >
                              {t('common.clearSearch')}
                            </Button>
                          ) : mode === 'domains' && canManageCertificates ? (
                            <Button
                              type="button"
                              variant="primary"
                              size="sm"
                              icon={<Plus aria-hidden="true" />}
                              onClick={openIssue}
                            >
                              {t('certificatesPage.issue')}
                            </Button>
                          ) : mode === 'self' && canManageCertificates ? (
                            <Button
                              type="button"
                              variant="primary"
                              size="sm"
                              icon={<Plus aria-hidden="true" />}
                              onClick={() => openSelf('self-ca')}
                            >
                              {t('certificatesPage.generateCa')}
                            </Button>
                          ) : mode === 'keys' && canManageAssets ? (
                            <Button
                              type="button"
                              variant="primary"
                              size="sm"
                              icon={<KeyRound aria-hidden="true" />}
                              onClick={() => openAsset('asset-ssh')}
                            >
                              {t('certificatesPage.generateSsh')}
                            </Button>
                          ) : undefined
                        }
                      />
                    </TableEmptyRow>
                  ) : null}

                  {mode === 'domains'
                    ? certs.map((row) => {
                        const stateKey = certificateState(row);
                        const subline = [
                          uniqueStrings([row.domain, ...(row.domains ?? [])].filter(Boolean)).join(', '),
                          row.issuer,
                        ]
                          .filter(Boolean)
                          .join(' · ');
                        return (
                          <tr
                            key={row.id}
                            className={`cert-row cert-row--domains${selectedId === row.id ? ' cert-row--active' : ''}`}
                          >
                            <td className="cert-col-name">
                              <div className="cert-name-cell">
                                <button
                                  type="button"
                                  className="ui-table-link cert-name-button"
                                  title={t('common.openDetails', { name: row.name })}
                                  onClick={() => openDetail(row.id)}
                                >
                                  {row.name}
                                </button>
                                {subline ? <span className="cert-name-sub">{subline}</span> : null}
                              </div>
                            </td>
                            <td className="cert-col-status">
                              <div className="cert-statuses">
                                <StatusBadge status={stateKey} tone={certificateTone(row)} label={t(stateKey)} />
                              </div>
                            </td>
                            <td className="cert-col-expires cert-cell-nowrap">
                              <span className="cert-cell-label">{t('certificatesPage.expiresAt')}</span>
                              {row.notAfter
                                ? formatDateTime(row.notAfter, '—')
                                : row.status === 'pending'
                                  ? t('certificatesPage.statusPending')
                                  : row.status === 'issuing'
                                    ? t('certificatesPage.statusIssuing')
                                    : '—'}
                            </td>
                            <td className="cert-col-actions">{domainActions(row)}</td>
                          </tr>
                        );
                      })
                    : null}

                  {mode === 'self'
                    ? selfSigned.map((row) => (
                        <tr
                          key={row.id}
                          className={`cert-row cert-row--asset${selectedId === row.id ? ' cert-row--active' : ''}`}
                        >
                          <td className="cert-col-name">
                            <div className="cert-name-cell">
                              <button
                                type="button"
                              className="ui-table-link cert-name-button"
                                title={t('common.openDetails', { name: row.name })}
                                onClick={() => openDetail(row.id)}
                              >
                                {row.name}
                              </button>
                              {row.commonName ? <span className="cert-name-sub">{row.commonName}</span> : null}
                            </div>
                          </td>
                          <td className="cert-col-type">
                            <Badge tone="neutral" size="sm">
                              {selfSignedKindLabel(row.kind)}
                            </Badge>
                          </td>
                          <td className="cert-col-status">
                            <div className="cert-statuses">{statusBadge(selfSignedStatus(row))}</div>
                          </td>
                          <td className="cert-col-expires cert-cell-nowrap">
                            <span className="cert-cell-label">{t('certificatesPage.expiresAt')}</span>
                            {formatDateTime(row.notAfter, '—')}
                          </td>
                          <td className="cert-col-actions">{selfActions(row)}</td>
                        </tr>
                      ))
                    : null}

                  {mode === 'keys'
                    ? userAssets.map((row) => {
                        const subline = `${row.algorithm || t('common.notAvailable')} · ${row.fingerprint || t('common.notAvailable')}`;
                        return (
                          <tr
                            key={row.id}
                            className={`cert-row cert-row--asset${selectedId === row.id ? ' cert-row--active' : ''}`}
                          >
                            <td className="cert-col-name">
                              <div className="cert-name-cell">
                                <button
                                  type="button"
                                className="ui-table-link cert-name-button"
                                  title={t('common.openDetails', { name: row.name })}
                                  onClick={() => openDetail(row.id)}
                                >
                                  {row.name}
                                </button>
                                <span className="cert-name-sub" title={subline}>
                                  {subline}
                                </span>
                              </div>
                            </td>
                            <td className="cert-col-type">
                              <Badge tone="neutral" size="sm">
                                {assetTypeLabel(row.type)}
                              </Badge>
                            </td>
                            <td className="cert-col-status">
                              <div className="cert-statuses">
                                {statusBadge(assetExpiryStatus(row) ?? assetNoExpiryStatus())}
                                {statusBadge(assetUsageStatus(row), { count: row.referenceCount ?? 0 })}
                              </div>
                            </td>
                            <td className="cert-col-expires cert-cell-nowrap">
                              <span className="cert-cell-label">{t('certificatesPage.expiresAt')}</span>
                              {row.notAfter
                                ? formatDateTime(row.notAfter, '—')
                                : t('certificatesPage.neverExpires')}
                            </td>
                            <td className="cert-col-actions">{assetActions(row)}</td>
                          </tr>
                        );
                      })
                    : null}
                </tbody>
              </Table>
              {rowsCount > 0 && !modeError ? (
                <Pagination
                  className="cert-pagination"
                  page={page}
                  pageSize={PAGE_SIZE}
                  total={currentTotal}
                  onPageChange={handlePageChange}
                  disabled={loading}
                />
              ) : null}
            </div>
        </section>
      </PageBody>

      {/* Detail card dialog: driven by `?selected=<id>`. */}
      <Dialog
        variant="page"
        size="xl"
        closeOnBackdrop
        open={showDetail}
        onOpenChange={(open) => {
          if (!open) closeDetail();
        }}
        title={detailTitle || t('common.loading')}
        description={detailDescription}
        headerActions={detailActions}
        closeLabel={t('common.close')}
        className="cert-detail-dialog"
      >
        {renderDetail()}
      </Dialog>

      <IssueDialog
        open={dialog === 'issue'}
        editing={Boolean(editingCert)}
        form={issueForm}
        errors={issueErrors}
        domainOptions={domainOptions}
        coverage={issueCoverage}
        saving={saving}
        onChange={(patch) => setIssueForm((current) => ({ ...current, ...patch }))}
        onClearError={(field) => clearFieldError(setIssueErrors, field)}
        onSubmit={() => void submitIssue()}
        onClose={closeDialog}
      />

      <SelfSignedDialog
        open={dialog === 'self-ca' || dialog === 'self-leaf'}
        kind={dialog === 'self-leaf' ? 'self-leaf' : 'self-ca'}
        form={selfForm}
        errors={selfErrors}
        caOptions={selfCas}
        saving={saving}
        onChange={(patch) => setSelfForm((current) => ({ ...current, ...patch }))}
        onClearError={(field) => clearFieldError(setSelfErrors, field)}
        onSubmit={() => void submitSelf()}
        onClose={closeDialog}
      />

      <AssetDialog
        open={dialog === 'asset-ca' || dialog === 'asset-tls' || dialog === 'asset-ssh' || dialog === 'asset-import'}
        kind={
          dialog === 'asset-ca' || dialog === 'asset-tls' || dialog === 'asset-ssh' || dialog === 'asset-import'
            ? dialog
            : 'asset-ssh'
        }
        form={assetForm}
        errors={assetErrors}
        caOptions={caOptions}
        saving={saving}
        actionError={actionError}
        materialTab={materialTab}
        onChange={(patch) => setAssetForm((current) => ({ ...current, ...patch }))}
        onClearError={(field) => clearFieldError(setAssetErrors, field)}
        onMaterialTabChange={setMaterialTab}
        onSubmit={() => void submitAsset()}
        onClose={closeDialog}
      />

      <ExportDialog
        open={dialog === 'asset-export'}
        targetName={exportTargetName}
        password={exportPassword}
        error={exportError}
        saving={saving}
        onChangePassword={(value) => {
          setExportPassword(value);
          setExportError('');
        }}
        onSubmit={() => void submitExport()}
        onClose={closeDialog}
      />

      <ImportDialog
        open={dialog === 'asset-preflight'}
        file={importFile}
        password={importPassword}
        errors={importErrors}
        plan={importPlan}
        saving={saving}
        actionError={actionError}
        onFileChange={(file) => {
          setImportFile(file);
          setImportPlan(null);
          setActionError('');
        }}
        onPasswordChange={(value) => {
          setImportPassword(value);
          setImportPlan(null);
          setActionError('');
        }}
        onClearError={(field) => clearFieldError(setImportErrors, field)}
        onPreflight={() => void preflightImport()}
        onRequestExecute={requestExecuteImport}
        onClose={closeDialog}
      />

      <ConfirmDialog
        open={importConfirmOpen}
        onOpenChange={(open) => {
          if (!open && !saving) {
            setImportConfirmOpen(false);
            setImportConfirmError(false);
          }
        }}
        title={t('certificatesPage.executeImport')}
        description={t('certificatesPage.importConflictImpact')}
        confirmLabel={t('certificatesPage.executeImport')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={saving}
        onConfirm={() => {
          if (!importConfirmChecked) {
            setImportConfirmError(true);
            return;
          }
          void executeImport(true);
        }}
      >
        <div className="page-confirm-body">
          {importPlan ? (
            <p className="page-confirm-target">
              {t('certificatesPage.importConflicts', { count: importPlan.conflicts.length })}
            </p>
          ) : null}
          <Checkbox
            checked={importConfirmChecked}
            disabled={saving}
            label={t('certificatesPage.importConflictCheckbox')}
            onChange={(event) => {
              setImportConfirmChecked(event.target.checked);
              setImportConfirmError(false);
            }}
          />
          {importConfirmError ? (
            <p className="cert-confirm-error" role="alert">
              {t('certificatesPage.importConflictCheckboxRequired')}
            </p>
          ) : null}
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) closeDelete();
        }}
        title={t('certificatesPage.deleteTitle')}
        description={t('certificatesPage.deleteHint')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={deleting}
        onConfirm={() => void confirmDelete()}
      >
        {deleteTarget ? (
          <div className="page-confirm-body">
            <p className="page-confirm-target">{deleteTarget.name}</p>
            {deleteError ? (
              <InfoBar tone="danger" title={t('common.operationFailed')}>
                <p>{deleteError}</p>
              </InfoBar>
            ) : null}
          </div>
        ) : null}
      </ConfirmDialog>

      <SecretRevealDialog
        open={Boolean(secretTargetId)}
        onOpenChange={(open) => {
          if (!open) closeRevealSecret();
        }}
        title={`${t('secrets.revealTitle')} · ${secretName}`}
        loading={secretLoading}
        error={secretError}
        items={secretItems}
        onRetry={() => void openRevealSecret()}
      />
    </Page>
  );
}
