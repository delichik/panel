import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Download,
  FileArchive,
  File as FileIcon,
  FileText,
  Pencil,
  Plus,
  RefreshCcw,
  Save,
  Trash2,
  Upload,
} from '@/icons';
import { applicationsApi } from '@/api/applications';
import { saveBlobDownload } from '@/api/download';
import { reverseProxyFacilityApi, storageShareFacilityApi } from '@/api/facilityApps';
import { serversApi } from '@/api/servers';
import type {
  ApplicationDto,
  ApplicationEditPreviewResult,
  ApplicationEditSession,
  ApplicationFile,
  ApplicationTemplateCatalog,
  Diagnostic,
  ReverseProxyRule,
} from '@/types/applications';
import {
  Badge,
  Button,
  ConfirmDialog,
  Dialog,
  FormField,
  InfoBar,
  Input,
  Switch,
  useToast,
} from '@/components/ui';
import { useErrorDialog } from '@/components/ui/errorDialog';
import { useI18n } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import type { ReverseProxyConfig } from '@/types/facilityApps';
import type { StorageShareConfig } from '@/types/facilityApps';
import {
  draftFromApplication,
  hasBlockingDiagnostic,
  makeProxyRule,
  saveInputFromDraft,
  validateApplicationDraft,
  type CommandRow,
  type ApplicationDraftUi,
  type KeyValueRow,
  type MountRow,
  type PortRow,
} from './model';
import {
  assetKindFromCommitted,
  type AssetFileItem,
} from './assetFileManager';
import {
  deleteLocalAsset,
  emptyLocalAssetState,
  findPendingFile,
  findPendingText,
  localAssetNames,
  localAssetsAreDirty,
  planLocalAssetFlush,
  resetLocalAssetState,
  upsertLocalAsset,
  visibleLocalAssets,
  type LocalAssetBaseline,
  type LocalAssetMutation,
  type LocalAssetState,
} from './localAssets';
import {
  EnvRowDialog,
  MountDialog,
  PortRowDialog,
  ProxyRuleDialog,
  TextAssetDialog,
  UploadAssetDialog,
} from './applicationEditorDialogs';
import { ApplicationsDiagnosticsList } from './ApplicationDetailView';

type SaveStage = 'idle' | 'validate' | 'preview' | 'commit';

export interface ApplicationEditorViewProps {
  applicationId?: string;
  onDone: (applicationId?: string) => void;
  onCancel: () => void;
}

function useSessionCan(permission: string): boolean {
  const can = useSessionStore((state) => state.can);
  const permissions = useSessionStore((state) => state.permissions);
  void permissions;
  return can(permission);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function newRowId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function textToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function base64ToText(value: string): string {
  const binary = atob(value || '');
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new TextDecoder().decode(bytes);
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function baselineFromFiles(files: ApplicationFile[]): LocalAssetBaseline[] {
  return files.map((file) => {
    const kind = assetKindFromCommitted(file.kind, file.contentType);
    return {
      key: file.name,
      name: file.name,
      filename: file.name,
      kind,
      size: file.size,
      sha256: file.sha256,
      editable: kind === 'text',
    };
  });
}

function cloneAssetState(state: LocalAssetState): LocalAssetState {
  return {
    baseline: state.baseline.map((item) => ({ ...item })),
    mutations: state.mutations.map((mutation) => ({ ...mutation })),
  };
}

function FieldError({ message }: { message?: string }) {
  if (!message) return null;
  return (
    <p className="apps-field-error" role="alert" data-apps-error="true" tabIndex={-1}>
      {message}
    </p>
  );
}

interface CommandListEditorProps {
  label: string;
  addLabel: string;
  hint: string;
  rows: CommandRow[];
  onChange: (rows: CommandRow[]) => void;
}

function CommandListEditor({ label, addLabel, hint, rows, onChange }: CommandListEditorProps) {
  const { t } = useI18n();
  return (
    <div className="apps-fieldset">
      <div className="apps-fieldset-head">
        <span className="apps-fieldset-title">{label}</span>
        <p className="apps-muted-text">{hint}</p>
      </div>
      {rows.length ? (
        <div className="apps-command-list">
          {rows.map((row, index) => (
            <div className="apps-command-row" key={row.id}>
              <Input
                aria-label={`${label} ${index + 1}`}
                value={row.value}
                placeholder={t('appsUi.editor.argumentPlaceholder')}
                onChange={(event) =>
                  onChange(rows.map((item, itemIndex) => (itemIndex === index ? { ...item, value: event.target.value } : item)))
                }
              />
              <Button
                size="sm"
                variant="ghost"
                icon={<Trash2 size={14} />}
                aria-label={`${t('common.delete')} ${label} ${index + 1}`}
                title={t('common.delete')}
                onClick={() => onChange(rows.filter((_, itemIndex) => itemIndex !== index))}
              />
            </div>
          ))}
        </div>
      ) : null}
      <div>
        <Button
          size="sm"
          variant="secondary"
          icon={<Plus size={14} />}
          onClick={() => onChange([...rows, { id: newRowId('cmd'), value: '' }])}
        >
          {addLabel}
        </Button>
      </div>
    </div>
  );
}

/**
 * `/applications/apps/create` and `/applications/apps/:applicationId/edit`
 * (UI-APP-008/010/013/015/016/017/024, APP-EDIT-001..007).
 *
 * Edits are kept in local draft state until "Save and apply" runs the edit
 * session pipeline: begin/patch draft → flush named assets → preview → commit.
 * Named assets (text/binary/archive) are local until that flush, so closing the
 * tab or cancelling never changes the server.
 */
export default function ApplicationEditorView({ applicationId, onDone, onCancel }: ApplicationEditorViewProps) {
  const { t } = useI18n();
  const toast = useToast();
  const notifyError = useErrorDialog();
  const navigate = useNavigate();
  const isEdit = Boolean(applicationId);
  const canEdit = useSessionCan('applications.edit');

  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadError, setLoadError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [application, setApplication] = useState<ApplicationDto | null>(null);
  const [servers, setServers] = useState<Array<{ id: string; name: string }>>([]);
  const [catalog, setCatalog] = useState<ApplicationTemplateCatalog | null>(null);
  const [catalogError, setCatalogError] = useState('');
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [proxyConfig, setProxyConfig] = useState<ReverseProxyConfig | null>(null);
  const [gatewayError, setGatewayError] = useState('');
  const [storageConfig, setStorageConfig] = useState<StorageShareConfig | null>(null);

  const [draft, setDraft] = useState<ApplicationDraftUi>(() => draftFromApplication(null));
  const draftRef = useRef(draft);
  const baselineRef = useRef('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([]);
  const [preview, setPreview] = useState<ApplicationEditPreviewResult | null>(null);
  const [stage, setStage] = useState<SaveStage>('idle');
  const [saving, setSaving] = useState(false);
  const [blockingOpen, setBlockingOpen] = useState(false);

  const [assetState, setAssetState] = useState<LocalAssetState>(() => emptyLocalAssetState());
  const assetRef = useRef(assetState);
  const sessionRef = useRef<ApplicationEditSession | null>(null);
  const revisionRef = useRef(0);
  const [assetEditingKey, setAssetEditingKey] = useState<string | null>(null);
  const [assetDownloadingKey, setAssetDownloadingKey] = useState<string | null>(null);
  const [textDialog, setTextDialog] = useState<{ fileName: string | null; initialName: string; initialContent: string } | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [replaceTarget, setReplaceTarget] = useState<{ key: string; name: string; kind: 'binary' | 'archive' } | null>(null);
  const [assetDelete, setAssetDelete] = useState<AssetFileItem | null>(null);

  const [envDialog, setEnvDialog] = useState<{ row: KeyValueRow | null; index: number } | null>(null);
  const [portDialog, setPortDialog] = useState<{ row: PortRow | null; index: number } | null>(null);
  const [mountDialog, setMountDialog] = useState<{ row: MountRow | null; index: number } | null>(null);
  const [ruleDialog, setRuleDialog] = useState<{ row: ReverseProxyRule | null; index: number } | null>(null);
  const [leaveConfirm, setLeaveConfirm] = useState<{ type: 'cancel' } | { type: 'href'; href: string } | null>(null);
  const [discarding, setDiscarding] = useState(false);

  const formRef = useRef<HTMLFormElement | null>(null);
  const dirtyRef = useRef(false);

  const assets = useMemo(() => visibleLocalAssets(assetState), [assetState]);

  const draftDirty = loadState === 'ready' && JSON.stringify(draft) !== baselineRef.current;
  const assetsDirty = localAssetsAreDirty(assetState);
  const dirty = loadState === 'ready' && (draftDirty || assetsDirty);
  dirtyRef.current = dirty;

  const update = useCallback((patch: Partial<ApplicationDraftUi>, clearKeys: string[] = []) => {
    setDraft((previous) => {
      const next = { ...previous, ...patch };
      draftRef.current = next;
      return next;
    });
    if (clearKeys.length) {
      setErrors((previous) => {
        const next = { ...previous };
        for (const key of clearKeys) delete next[key];
        return next;
      });
    }
  }, []);

  const loadEditor = useCallback(async () => {
    setLoadState('loading');
    setLoadError('');
    setErrors({});
    setDiagnostics([]);
    setPreview(null);
    setStage('idle');
    setCatalogLoading(true);

    const serverPromise = serversApi
      .list({})
      .then((list) => {
        setServers((list ?? []).map((server) => ({ id: String(server.id), name: server.name || String(server.id) })));
      })
      .catch(() => setServers([]));

    const catalogPromise = applicationsApi
      .templateCatalog()
      .then((result) => {
        setCatalog(result);
        setCatalogError('');
      })
      .catch((error: unknown) => {
        setCatalog(null);
        setCatalogError(errorMessage(error));
      })
      .finally(() => setCatalogLoading(false));

    const proxyPromise = reverseProxyFacilityApi
      .getConfig()
      .then((config) => {
        setProxyConfig(config);
        setGatewayError('');
      })
      .catch((error: unknown) => {
        setProxyConfig(null);
        setGatewayError(errorMessage(error));
      });

    const storagePromise = storageShareFacilityApi
      .get()
      .then((config) => {
        setStorageConfig(config);
      })
      .catch(() => setStorageConfig(null));

    const applicationPromise: Promise<{ application: ApplicationDto | null; files: ApplicationFile[] }> = applicationId
      ? Promise.all([
          applicationsApi.get(applicationId),
          applicationsApi.listFiles(applicationId).catch(() => [] as ApplicationFile[]),
        ]).then(([application, files]) => ({ application, files }))
      : Promise.resolve({ application: null, files: [] });

    try {
      const [loaded] = await Promise.all([
        applicationPromise,
        serverPromise,
        catalogPromise,
        proxyPromise,
        storagePromise,
      ]);
      const loadedApplication = loaded.application;
      sessionRef.current = null;
      revisionRef.current = 0;
      const nextDraft = draftFromApplication(loadedApplication ?? null);
      setApplication(loadedApplication ?? null);
      setDraft(nextDraft);
      draftRef.current = nextDraft;
      baselineRef.current = JSON.stringify(nextDraft);
      const nextAssets = emptyLocalAssetState();
      resetLocalAssetState(nextAssets, baselineFromFiles(loaded.files));
      assetRef.current = nextAssets;
      setAssetState(nextAssets);
      setLoadState('ready');
    } catch (error) {
      setLoadError(errorMessage(error));
      setLoadState('error');
    }
  }, [applicationId]);

  useEffect(() => {
    void loadEditor();
  }, [loadEditor, reloadKey]);

  // Discard an uncommitted edit session when leaving the editor.
  useEffect(
    () => () => {
      const session = sessionRef.current;
      sessionRef.current = null;
      if (session) void applicationsApi.discardEditSession(session.id).catch(() => {});
    },
    [],
  );

  // Warn before a full page unload while there are unsaved local edits.
  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, []);

  // Intercept in-app link navigation while dirty so the unsaved-changes prompt is shown.
  useEffect(() => {
    const handleClick = (event: MouseEvent) => {
      if (!dirtyRef.current || event.defaultPrevented) return;
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target as Element | null;
      const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor) return;
      if (anchor.hasAttribute('download')) return;
      if (anchor.target && anchor.target !== '_self') return;
      const href = anchor.getAttribute('href');
      if (!href || href.startsWith('#') || /^(?:https?:|mailto:|tel:)/i.test(href)) return;
      event.preventDefault();
      event.stopPropagation();
      setLeaveConfirm({ type: 'href', href });
    };
    document.addEventListener('click', handleClick, true);
    return () => document.removeEventListener('click', handleClick, true);
  }, []);

  const discardActiveSession = useCallback(async () => {
    const session = sessionRef.current;
    sessionRef.current = null;
    revisionRef.current = 0;
    if (session) {
      try {
        await applicationsApi.discardEditSession(session.id);
      } catch {
        // Best effort: the session expires server-side on its own.
      }
    }
  }, []);

  const requestLeave = useCallback(
    (target: { type: 'cancel' } | { type: 'href'; href: string }) => {
      if (saving) return;
      if (dirtyRef.current) {
        setLeaveConfirm(target);
        return;
      }
      if (target.type === 'cancel') onCancel();
      else navigate(target.href);
    },
    [navigate, onCancel, saving],
  );

  const confirmLeave = useCallback(async () => {
    const target = leaveConfirm;
    if (!target) return;
    setDiscarding(true);
    await discardActiveSession();
    setDiscarding(false);
    setLeaveConfirm(null);
    if (target.type === 'cancel') onCancel();
    else navigate(target.href);
  }, [discardActiveSession, leaveConfirm, navigate, onCancel]);

  const replaceAt = <T,>(list: T[], index: number, item: T): T[] =>
    index >= 0 && index < list.length ? list.map((current, itemIndex) => (itemIndex === index ? item : current)) : [...list, item];

  /** Create the server-side edit session lazily, on first server-touching action. */
  const ensureSession = useCallback(async (): Promise<ApplicationEditSession> => {
    if (sessionRef.current) return sessionRef.current;
    const input = saveInputFromDraft(draftRef.current);
    const session = applicationId
      ? await applicationsApi.beginEditSession(applicationId)
      : await applicationsApi.beginEditSession(undefined, input);
    sessionRef.current = session;
    revisionRef.current = session.revision;
    return session;
  }, [applicationId]);

  const applyAssetMutation = useCallback((mutation: LocalAssetMutation) => {
    setAssetState((previous) => {
      const next = cloneAssetState(previous);
      if (mutation.type === 'delete') deleteLocalAsset(next, mutation.key);
      else upsertLocalAsset(next, mutation);
      assetRef.current = next;
      return next;
    });
  }, []);

  // ---- named file operations (all local until save/apply) -----------------

  const openNewTextAsset = () => {
    setTextDialog({ fileName: null, initialName: '', initialContent: '' });
  };

  const openTextAsset = async (asset: AssetFileItem) => {
    if (assetEditingKey) return;
    const pendingText = findPendingText(assetRef.current, asset.key);
    if (pendingText !== undefined) {
      setTextDialog({ fileName: asset.key, initialName: asset.name, initialContent: pendingText });
      return;
    }
    setAssetEditingKey(asset.key);
    try {
      const session = await ensureSession();
      let content = '';
      if (asset.key !== asset.name) {
        // Renamed in this draft only: the pending text is authoritative.
        content = findPendingText(assetRef.current, asset.key) ?? '';
      } else {
        const file = await applicationsApi.getEditSessionFile(session.id, asset.key);
        content = base64ToText(file.contentBase64);
      }
      setTextDialog({ fileName: asset.key, initialName: asset.name, initialContent: content });
    } catch (error) {
      notifyError(t('applicationsPage.operationFailed'), errorMessage(error));
    } finally {
      setAssetEditingKey(null);
    }
  };

  const saveTextAsset = (name: string, content: string) => {
    const fileName = textDialog?.fileName ?? null;
    applyAssetMutation({
      type: 'upsert',
      key: fileName ?? name,
      name,
      kind: 'text',
      textContent: content,
      size: new Blob([content]).size,
    });
    setTextDialog(null);
  };

  const saveUploadAsset = (name: string, file: File, kind: 'binary' | 'archive') => {
    if (replaceTarget) {
      applyAssetMutation({
        type: 'upsert',
        key: replaceTarget.key,
        name: replaceTarget.name,
        kind: replaceTarget.kind,
        file,
        size: file.size,
      });
    } else {
      applyAssetMutation({ type: 'upsert', key: name, name, kind, file, size: file.size });
    }
    setReplaceTarget(null);
    setUploadOpen(false);
  };

  const downloadAsset = async (asset: AssetFileItem) => {
    if (assetDownloadingKey) return;
    setAssetDownloadingKey(asset.key);
    try {
      const pendingFile = findPendingFile(assetRef.current, asset.key);
      if (pendingFile) {
        triggerBlobDownload(pendingFile, asset.name);
        return;
      }
      const pendingText = findPendingText(assetRef.current, asset.key);
      if (pendingText !== undefined) {
        triggerBlobDownload(new Blob([pendingText], { type: 'text/plain;charset=utf-8' }), asset.name);
        return;
      }
      const session = await ensureSession();
      const result = await applicationsApi.downloadEditSessionFile(session.id, asset.key, asset.name);
      saveBlobDownload(result);
    } catch (error) {
      notifyError(t('applicationsPage.operationFailed'), errorMessage(error));
    } finally {
      setAssetDownloadingKey(null);
    }
  };

  const confirmAssetDelete = () => {
    const target = assetDelete;
    if (!target) return;
    applyAssetMutation({ type: 'delete', key: target.key });
    setAssetDelete(null);
  };

  // ---- save pipeline -------------------------------------------------------

  const focusFirstError = () => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const root = formRef.current;
        if (!root) return;
        const target = root.querySelector<HTMLElement>('[aria-invalid="true"], [data-apps-error="true"]');
        if (!target) return;
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: 'center' });
      });
    });
  };

  const flushLocalAssets = useCallback(async (sessionId: string) => {
    const state = assetRef.current;
    const plan = planLocalAssetFlush(state);
    const baselineKeys = new Set(state.baseline.map((item) => item.key));
    for (const key of plan.deletes) {
      const updated = await applicationsApi.deleteEditSessionFile(sessionId, key, revisionRef.current);
      sessionRef.current = updated;
      revisionRef.current = updated.revision;
    }
    for (const upsert of plan.upserts) {
      const ref = baselineKeys.has(upsert.key) ? upsert.key : upsert.name;
      let updated: ApplicationEditSession;
      if (upsert.kind === 'text') {
        updated = await applicationsApi.putEditSessionFile(sessionId, ref, revisionRef.current, {
          name: upsert.name,
          contentBase64: textToBase64(upsert.textContent ?? ''),
        });
      } else if (upsert.kind === 'binary') {
        if (!upsert.file) throw new Error(t('appsUi.asset.fileMissing'));
        updated = await applicationsApi.uploadEditSessionFile(sessionId, ref, revisionRef.current, {
          file: upsert.file,
          name: upsert.name,
        });
      } else {
        if (!upsert.file) throw new Error(t('appsUi.asset.fileMissing'));
        updated = await applicationsApi.uploadEditSessionArchive(sessionId, revisionRef.current, {
          file: upsert.file,
          name: upsert.name,
          kind: upsert.kind,
        });
      }
      sessionRef.current = updated;
      revisionRef.current = updated.revision;
    }
    // The session now mirrors the local asset draft.
    const cleanState: LocalAssetState = { baseline: state.baseline.map((item) => ({ ...item })), mutations: [] };
    assetRef.current = cleanState;
    setAssetState(cleanState);
  }, [t]);

  const runSave = useCallback(async () => {
    if (saving || loadState !== 'ready' || !canEdit) return;
    const currentDraft = draftRef.current;
    setStage('validate');
    const nextErrors = validateApplicationDraft(currentDraft);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) {
      setStage('idle');
      setDiagnostics(
        Object.entries(nextErrors).map(([field, key]) => ({
          code: 'validation',
          severity: 'error',
          field,
          message: t(key),
        })),
      );
      focusFirstError();
      toast.error(t('applicationsPage.validationFoundDialog'));
      return;
    }

    setSaving(true);
    try {
      const input = saveInputFromDraft(currentDraft);
      let session = sessionRef.current;
      if (!session) {
        session = applicationId
          ? await applicationsApi.beginEditSession(applicationId)
          : await applicationsApi.beginEditSession(undefined, input);
        sessionRef.current = session;
        revisionRef.current = session.revision;
      }
      session = await applicationsApi.patchEditSession(session.id, session.revision, input);
      sessionRef.current = session;
      revisionRef.current = session.revision;

      try {
        await flushLocalAssets(session.id);
      } catch (flushError) {
        // Start from a clean session on retry; local asset mutations are still intact.
        const broken = sessionRef.current;
        sessionRef.current = null;
        revisionRef.current = 0;
        if (broken) void applicationsApi.discardEditSession(broken.id).catch(() => {});
        throw flushError;
      }

      setStage('preview');
      const currentSession = sessionRef.current;
      const previewResult = await applicationsApi.previewEditSession(currentSession.id, currentSession.revision);
      setPreview(previewResult);
      setDiagnostics(previewResult.diagnostics ?? []);
      if (hasBlockingDiagnostic(previewResult.diagnostics ?? [])) {
        setBlockingOpen(true);
        setSaving(false);
        setStage('idle');
        return;
      }

      setStage('commit');
      const result = await applicationsApi.commitEditSession(currentSession, previewResult);
      sessionRef.current = null;
      revisionRef.current = 0;
      const committed = result.application ?? null;
      if (committed) {
        const committedFiles = await applicationsApi.listFiles(committed.id).catch(() => [] as ApplicationFile[]);
        setApplication(committed);
        const reconciled = draftFromApplication(committed);
        setDraft(reconciled);
        draftRef.current = reconciled;
        baselineRef.current = JSON.stringify(reconciled);
        const cleanAssets = emptyLocalAssetState();
        resetLocalAssetState(cleanAssets, baselineFromFiles(committedFiles));
        assetRef.current = cleanAssets;
        setAssetState(cleanAssets);
      } else {
        baselineRef.current = JSON.stringify(draftRef.current);
      }
      setErrors({});
      setPreview(null);
      setStage('idle');
      setSaving(false);
      const applied = Boolean(result.applyRequested || result.applyAction);
      toast.success(t(applied ? 'applicationsPage.committedAndApplied' : 'applicationsPage.committed'));
      onDone(committed?.id ?? applicationId);
    } catch (error) {
      setStage('idle');
      setSaving(false);
      notifyError(t('appsUi.editor.saveFailed'), errorMessage(error));
    }
  }, [applicationId, canEdit, flushLocalAssets, loadState, notifyError, onDone, saving, t, toast]);

  // ---- derived values for dialogs -----------------------------------------

  const serverOptions = useMemo(() => servers.map((server) => ({ id: server.id, name: server.name })), [servers]);
  const originCandidates = draft.deploymentServers;
  const gatewayServerIds = useMemo(() => servers.map((server) => server.id), [servers]);
  const fileNames = useMemo(() => localAssetNames(assetState), [assetState]);
  const panelFiles = catalog?.panelFiles ?? [];
  const catalogFailed = Boolean(catalogError);
  const storageServers = useMemo(
    () => (storageConfig?.servers ?? []).map((item) => item.serverId).filter(Boolean),
    [storageConfig],
  );
  const storageConfigured = Boolean(storageConfig?.enabled && storageServers.length > 0);
  const variables = catalog?.variables ?? [];

  const stageLabel: Record<SaveStage, string> = {
    idle: t('applicationsPage.saveStage.idle'),
    validate: t('applicationsPage.saveStage.validate'),
    preview: t('applicationsPage.saveStage.preview'),
    commit: t('applicationsPage.saveStage.commit'),
  };

  const saveActions = (
    <div className="apps-editor-actions">
      <Badge tone={dirty ? 'warning' : 'neutral'}>{dirty ? t('applicationsPage.dirty') : t('applicationsPage.clean')}</Badge>
      <Button size="sm" variant="secondary" disabled={saving} onClick={() => requestLeave({ type: 'cancel' })}>
        {t('common.cancel')}
      </Button>
      <Button
        size="sm"
        variant="primary"
        icon={<Save size={14} />}
        loading={saving}
        disabled={saving || !canEdit || loadState !== 'ready'}
        onClick={() => void runSave()}
      >
        {t('applicationsPage.commit')}
      </Button>
    </div>
  );

  const editorTitle = isEdit ? t('applicationsPage.applicationEditor') : t('applicationsPage.createApplication');

  return (
    <>
      <Dialog
        variant="page"
        size="xl"
        bodyFlush
        open
        dismissible={!saving}
        onOpenChange={(next) => {
          if (!next) requestLeave({ type: 'cancel' });
        }}
        title={editorTitle}
        description={t('applicationsPage.applicationEditorDescription')}
        headerActions={loadState === 'ready' ? saveActions : undefined}
        closeLabel={t('common.close')}
        className="apps-editor-dialog"
      >
        <div className="apps-editor-scroll">
          {loadState === 'loading' ? (
            <div className="apps-editor-skeleton" aria-busy="true" aria-label={t('common.loading')}>
              {Array.from({ length: 5 }, (_, index) => (
                <div className="apps-skeleton-card" key={index}>
                  <div className="apps-skeleton-line apps-skeleton-line--title" />
                  <div className="apps-skeleton-line" />
                  <div className="apps-skeleton-line apps-skeleton-line--short" />
                </div>
              ))}
            </div>
          ) : loadState === 'error' ? (
            <div className="apps-editor-error">
              <InfoBar tone="danger" title={t('appsUi.editor.loadFailed')}>
                {loadError || t('applicationsPage.editorStartFailed')}
              </InfoBar>
              <div className="apps-editor-error-actions">
                <Button variant="secondary" icon={<RefreshCcw size={14} />} onClick={() => setReloadKey((key) => key + 1)}>
                  {t('common.retry')}
                </Button>
                <Button variant="ghost" onClick={() => requestLeave({ type: 'cancel' })}>
                  {t('appsUi.backToApps')}
                </Button>
              </div>
            </div>
          ) : (
            <>
              {!canEdit ? (
                <InfoBar tone="warning" title={t('appsUi.editor.readOnlyTitle')}>
                  {t('appsUi.editor.noPermission')}
                </InfoBar>
              ) : null}
              <form
                ref={formRef}
                className="apps-editor"
                onSubmit={(event) => {
                  event.preventDefault();
                  void runSave();
                }}
                noValidate
              >
                <div className="apps-editor-main">
                  <fieldset className="apps-editor-fieldset" disabled={!canEdit || saving}>
                    {/* Identity ------------------------------------------------- */}
                    <section className="apps-card" aria-labelledby="apps-editor-identity-title">
                <div className="apps-section-head">
                  <h2 id="apps-editor-identity-title">{t('applicationsPage.panelIdentity')}</h2>
                  <p className="apps-muted-text">{isEdit ? t('applicationsPage.editRuntimeHint') : t('applicationsPage.createFastPathHint')}</p>
                </div>
                <div className="apps-form-grid apps-form-grid--two">
                  <FormField
                    label={t('applicationsPage.applicationName')}
                    htmlFor="apps-editor-name"
                    required
                    error={errors.name ? t(errors.name) : undefined}
                  >
                    <Input
                      id="apps-editor-name"
                      value={draft.name}
                      invalid={Boolean(errors.name)}
                      autoComplete="off"
                      placeholder={t('applicationsPage.applicationNamePlaceholder')}
                      onChange={(event) => update({ name: event.target.value }, ['name'])}
                    />
                  </FormField>
                  <FormField
                    label={t('applicationsPage.image')}
                    htmlFor="apps-editor-image"
                    required
                    error={errors.image ? t(errors.image) : undefined}
                  >
                    <Input
                      id="apps-editor-image"
                      value={draft.image}
                      invalid={Boolean(errors.image)}
                      autoComplete="off"
                      placeholder={t('applicationsPage.imageDefaultPlaceholder')}
                      onChange={(event) => update({ image: event.target.value }, ['image'])}
                    />
                  </FormField>
                </div>
                <div className="apps-switch-list">
                  <Switch
                    checked={draft.enabled}
                    onChange={(checked) => update({ enabled: checked })}
                    label={t('applicationsPage.enabled')}
                    description={
                      draft.deploymentMode === 'selected' && draft.deploymentServers.length === 0
                        ? t('applicationsPage.enabledDisabledNoNodesHint')
                        : undefined
                    }
                  />
                  <Switch
                    checked={draft.autoUpdateEnabled}
                    onChange={(checked) => update({ autoUpdateEnabled: checked })}
                    label={t('applicationsPage.allowAutoUpdate')}
                    description={t('applicationsPage.allowAutoUpdateHint')}
                  />
                  <Switch
                    checked={draft.backupEnabled}
                    onChange={(checked) => update({ backupEnabled: checked })}
                    label={t('applicationsPage.allowBackup')}
                    description={t('applicationsPage.allowBackupHint')}
                  />
                </div>
              </section>

              {/* Runtime source ------------------------------------------- */}
              <section className="apps-card" aria-labelledby="apps-editor-runtime-title">
                <div className="apps-section-head">
                  <h2 id="apps-editor-runtime-title">{t('applicationsPage.panelRuntimeSource')}</h2>
                  <p className="apps-muted-text">{t('applicationsPage.sourceHint')}</p>
                </div>
                <div className="apps-form-grid apps-form-grid--two">
                  <FormField
                    label={t('applicationsPage.workdir')}
                    htmlFor="apps-editor-workdir"
                    hint={t('applicationsPage.workdirHint')}
                    error={errors.workdir ? t(errors.workdir) : undefined}
                  >
                    <Input
                      id="apps-editor-workdir"
                      value={draft.workdir}
                      invalid={Boolean(errors.workdir)}
                      placeholder="/app"
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(event) => update({ workdir: event.target.value }, ['workdir'])}
                    />
                  </FormField>
                  <FormField
                    label={t('applicationsPage.cpu')}
                    htmlFor="apps-editor-cpu"
                    hint={t('applicationsPage.resourceLimitUnlimitedHint')}
                    error={errors.cpu ? t(errors.cpu) : undefined}
                  >
                    <Input
                      id="apps-editor-cpu"
                      value={draft.cpu}
                      invalid={Boolean(errors.cpu)}
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder={t('applicationsPage.unlimitedPlaceholder')}
                      onChange={(event) => update({ cpu: event.target.value }, ['cpu'])}
                    />
                  </FormField>
                  <FormField
                    label={t('applicationsPage.memoryMb')}
                    htmlFor="apps-editor-memory"
                    hint={t('applicationsPage.resourceLimitUnlimitedHint')}
                    error={errors.memoryMb ? t(errors.memoryMb) : undefined}
                  >
                    <Input
                      id="apps-editor-memory"
                      value={draft.memoryMb}
                      invalid={Boolean(errors.memoryMb)}
                      inputMode="numeric"
                      autoComplete="off"
                      placeholder={t('applicationsPage.unlimitedPlaceholder')}
                      onChange={(event) => update({ memoryMb: event.target.value }, ['memoryMb'])}
                    />
                  </FormField>
                </div>
                <div className="apps-switch-list">
                  <Switch
                    checked={draft.privileged}
                    onChange={(checked) => update({ privileged: checked })}
                    label={t('applicationsPage.privileged')}
                  />
                </div>
                <div className="apps-editor-two-col">
                  <CommandListEditor
                    label={t('applicationsPage.entrypoint')}
                    addLabel={t('appsUi.editor.addArgument')}
                    hint={t('applicationsPage.entrypointHint')}
                    rows={draft.entrypointRows}
                    onChange={(rows) => update({ entrypointRows: rows })}
                  />
                  <CommandListEditor
                    label={t('applicationsPage.command')}
                    addLabel={t('appsUi.editor.addArgument')}
                    hint={t('applicationsPage.commandHint')}
                    rows={draft.commandRows}
                    onChange={(rows) => update({ commandRows: rows })}
                  />
                </div>
              </section>

              {/* Networking ------------------------------------------------ */}
              <section className="apps-card" aria-labelledby="apps-editor-network-title">
                <div className="apps-section-head">
                  <h2 id="apps-editor-network-title">{t('applicationsPage.panelNetworking')}</h2>
                  <p className="apps-muted-text">{t('applicationsPage.networkingHint')}</p>
                </div>

                {/* Environment variables */}
                <div className="apps-fieldset">
                  <div className="apps-fieldset-head">
                    <h3 className="apps-fieldset-title">{t('applicationsPage.containerEnv')}</h3>
                    <p className="apps-muted-text">{t('applicationsPage.environmentHint')}</p>
                  </div>
                  <FieldError message={errors.env ? t(errors.env) : undefined} />
                  {draft.env.length === 0 ? (
                    <p className="apps-muted-text apps-empty-inline">{t('applicationsPage.noEnvironment')}</p>
                  ) : (
                    <ul className="apps-edit-rows">
                      {draft.env.map((row, index) => (
                        <li className="apps-edit-row" key={row.id}>
                          <div className="apps-edit-row-main">
                            <code className="apps-edit-row-key">{row.key || '—'}</code>
                            <span className="apps-edit-row-value">{row.value || '—'}</span>
                          </div>
                          <div className="apps-row-actions">
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<Pencil size={14} />}
                              aria-label={`${t('common.edit')} ${row.key}`}
                              title={t('common.edit')}
                              onClick={() => setEnvDialog({ row, index })}
                            />
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<Trash2 size={14} />}
                              aria-label={`${t('common.delete')} ${row.key}`}
                              title={t('common.delete')}
                              onClick={() => update({ env: draftRef.current.env.filter((_, itemIndex) => itemIndex !== index) }, ['env'])}
                            />
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div>
                    <Button size="sm" variant="secondary" icon={<Plus size={14} />} onClick={() => setEnvDialog({ row: null, index: -1 })}>
                      {t('appsUi.env.addTitle')}
                    </Button>
                  </div>
                </div>

                {/* Ports */}
                <div className="apps-fieldset">
                  <div className="apps-fieldset-head">
                    <h3 className="apps-fieldset-title">{t('appsUi.editor.ports')}</h3>
                    <p className="apps-muted-text">{t('applicationsPage.openFirewallHint')}</p>
                  </div>
                  <FieldError message={errors.ports ? t(errors.ports) : undefined} />
                  {draft.ports.length === 0 ? (
                    <p className="apps-muted-text apps-empty-inline">{t('appsUi.editor.noPorts')}</p>
                  ) : (
                    <ul className="apps-edit-rows">
                      {draft.ports.map((row, index) => (
                        <li className="apps-edit-row" key={row.id}>
                          <div className="apps-edit-row-main">
                            <span className="apps-edit-row-title">{row.label || t('applicationsPage.unnamedPort')}</span>
                            <span className="apps-muted-text">
                              {t('applicationsPage.containerPortSummary', { port: row.to })}
                              {' · '}
                              {t('applicationsPage.protocolSummary', { protocol: row.protocol })}
                              {row.staticPort
                                ? ` · ${t('applicationsPage.staticPort')} ${row.staticPort}`
                                : ` · ${t('applicationsPage.dynamicPort')}`}
                              {row.openFirewall ? ` · ${t('applicationsPage.openFirewall')}` : ''}
                            </span>
                          </div>
                          <div className="apps-row-actions">
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<Pencil size={14} />}
                              aria-label={`${t('common.edit')} ${row.label || row.to}`}
                              title={t('common.edit')}
                              onClick={() => setPortDialog({ row, index })}
                            />
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<Trash2 size={14} />}
                              aria-label={`${t('common.delete')} ${row.label || row.to}`}
                              title={t('common.delete')}
                              onClick={() => update({ ports: draftRef.current.ports.filter((_, itemIndex) => itemIndex !== index) }, ['ports'])}
                            />
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div>
                    <Button size="sm" variant="secondary" icon={<Plus size={14} />} onClick={() => setPortDialog({ row: null, index: -1 })}>
                      {t('applicationsPage.addPort')}
                    </Button>
                  </div>
                </div>

                {/* Routes */}
                <div className="apps-fieldset">
                  <div className="apps-fieldset-head">
                    <h3 className="apps-fieldset-title">{t('appsUi.editor.routes')}</h3>
                    <p className="apps-muted-text">{t('applicationsPage.networkingEmptyHint')}</p>
                  </div>
                  <FieldError message={errors.reverseProxy ? t(errors.reverseProxy) : undefined} />
                  <FieldError message={errors.gatewayAuth ? t(errors.gatewayAuth) : undefined} />
                  <FieldError message={errors.httpPortMode ? t(errors.httpPortMode) : undefined} />
                  <FieldError message={errors.clientMaxBodySize ? t(errors.clientMaxBodySize) : undefined} />
                  <FieldError message={errors.customDirectives ? t(errors.customDirectives) : undefined} />
                  {gatewayError ? <p className="apps-muted-text">{gatewayError}</p> : null}
                  {draft.reverseProxy.length === 0 ? (
                    <p className="apps-muted-text apps-empty-inline">{t('appsUi.editor.noRoutesHint')}</p>
                  ) : (
                    <ul className="apps-edit-rows">
                      {draft.reverseProxy.map((rule, index) => (
                        <li className="apps-edit-row" key={`${rule.domain}-${index}`}>
                          <div className="apps-edit-row-main">
                            <span className="apps-edit-row-title">{rule.domain || t('applicationsPage.unnamedDomain')}</span>
                            <span className="apps-muted-text">
                              {t('applicationsPage.routeTargetSummary', {
                                port: rule.targetPort || '—',
                                paths: (rule.paths ?? []).map((path) => path.path).join(', ') || '—',
                              })}
                            </span>
                            <span className="apps-muted-text">
                              {rule.originServerIds?.length
                                ? t('applicationsPage.originServers', { count: rule.originServerIds.length })
                                : t('appsUi.editor.originAuto')}
                            </span>
                          </div>
                          <div className="apps-row-actions">
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<Pencil size={14} />}
                              aria-label={`${t('common.edit')} ${rule.domain || index + 1}`}
                              title={t('common.edit')}
                              onClick={() => setRuleDialog({ row: rule, index })}
                            />
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<Trash2 size={14} />}
                              aria-label={`${t('common.delete')} ${rule.domain || index + 1}`}
                              title={t('common.delete')}
                              onClick={() =>
                                update(
                                  { reverseProxy: draftRef.current.reverseProxy.filter((_, itemIndex) => itemIndex !== index) },
                                  ['reverseProxy', 'httpPortMode', 'clientMaxBodySize', 'customDirectives'],
                                )
                              }
                            />
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div>
                    <Button size="sm" variant="secondary" icon={<Plus size={14} />} onClick={() => setRuleDialog({ row: null, index: -1 })}>
                      {t('applicationsPage.addProxyRule')}
                    </Button>
                  </div>
                </div>
              </section>

              {/* Storage --------------------------------------------------- */}
              <section className="apps-card" aria-labelledby="apps-editor-storage-title">
                <div className="apps-section-head">
                  <h2 id="apps-editor-storage-title">{t('applicationsPage.panelStorage')}</h2>
                  <p className="apps-muted-text">{t('applicationsPage.storageHint')}</p>
                </div>
                <div className="apps-fieldset">
                  <div className="apps-fieldset-head">
                    <h3 className="apps-fieldset-title">{t('applicationsPage.mounts')}</h3>
                  </div>
                  <FieldError message={errors.mounts ? t(errors.mounts) : undefined} />
                  {draft.mounts.length === 0 ? (
                    <p className="apps-muted-text apps-empty-inline">{t('applicationsPage.noMountsHint')}</p>
                  ) : (
                    <ul className="apps-edit-rows">
                      {draft.mounts.map((row, index) => (
                        <li className="apps-edit-row" key={row.id}>
                          <div className="apps-edit-row-main">
                            <span className="apps-edit-row-title">{row.target || '—'}</span>
                            <span className="apps-muted-text">
                              {t(`applicationsPage.mountType.${row.type}`)}
                              {row.source ? ` · ${row.source}` : ''}
                              {row.readOnly ? ` · ${t('applicationsPage.readOnly')}` : ''}
                            </span>
                          </div>
                          <div className="apps-row-actions">
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<Pencil size={14} />}
                              aria-label={`${t('common.edit')} ${row.target || index + 1}`}
                              title={t('common.edit')}
                              onClick={() => setMountDialog({ row, index })}
                            />
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<Trash2 size={14} />}
                              aria-label={`${t('common.delete')} ${row.target || index + 1}`}
                              title={t('common.delete')}
                              onClick={() => update({ mounts: draftRef.current.mounts.filter((_, itemIndex) => itemIndex !== index) }, ['mounts'])}
                            />
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div>
                    <Button size="sm" variant="secondary" icon={<Plus size={14} />} onClick={() => setMountDialog({ row: null, index: -1 })}>
                      {t('applicationsPage.addMount')}
                    </Button>
                  </div>
                </div>
              </section>

              {/* Files / local assets -------------------------------------- */}
              <section className="apps-card" aria-labelledby="apps-editor-files-title">
                <div className="apps-section-head">
                  <h2 id="apps-editor-files-title">{t('applicationsPage.panelFilesAssets')}</h2>
                  <p className="apps-muted-text">{t('applicationsPage.filesHint')}</p>
                </div>
                <div className="apps-assets">
                  <div className="apps-assets-toolbar">
                    <Button size="sm" variant="secondary" icon={<Plus size={14} />} onClick={() => setUploadOpen(true)}>
                      {t('applicationsPage.uploadAsset')}
                    </Button>
                    <Button size="sm" variant="secondary" icon={<FileText size={14} />} onClick={openNewTextAsset}>
                      {t('applicationsPage.newTextFile')}
                    </Button>
                  </div>
                  {assets.length === 0 ? (
                    <p className="apps-muted-text apps-empty-inline">{t('appsUi.asset.emptyHint')}</p>
                  ) : (
                    <ul className="apps-asset-list">
                      {assets.map((asset) => (
                        <li className="apps-asset-row" key={asset.key}>
                          <span className="apps-asset-icon" aria-hidden="true">
                            {asset.kind === 'text' ? <FileText size={16} /> : asset.kind === 'archive' ? <FileArchive size={16} /> : <FileIcon size={16} />}
                          </span>
                          <div className="apps-asset-main">
                            <span className="apps-asset-name">{asset.name}</span>
                            <span className="apps-muted-text">
                              {asset.kind === 'text'
                                ? t('applicationsPage.uploadTypeText')
                                : asset.kind === 'archive'
                                  ? t('applicationsPage.uploadTypeArchive')
                                  : t('applicationsPage.uploadTypeBinary')}
                              {` · ${asset.size} ${t('applicationsPage.bytes')}`}
                            </span>
                          </div>
                          <div className="apps-row-actions">
                            {asset.kind === 'text' ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                icon={<Pencil size={14} />}
                                loading={assetEditingKey === asset.key}
                                aria-label={`${t('applicationsPage.editTextFile')} ${asset.name}`}
                                title={t('applicationsPage.editTextFile')}
                                onClick={() => void openTextAsset(asset)}
                              />
                            ) : (
                              <Button
                                size="sm"
                                variant="ghost"
                                icon={<Upload size={14} />}
                                aria-label={`${t('appsUi.asset.replace')} ${asset.name}`}
                                title={t('appsUi.asset.replace')}
                                onClick={() => {
                                  setReplaceTarget({ key: asset.key, name: asset.name, kind: asset.kind === 'archive' ? 'archive' : 'binary' });
                                  setUploadOpen(true);
                                }}
                              />
                            )}
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<Download size={14} />}
                              loading={assetDownloadingKey === asset.key}
                              aria-label={`${t('appsUi.asset.download')} ${asset.name}`}
                              title={t('appsUi.asset.download')}
                              onClick={() => void downloadAsset(asset)}
                            />
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<Trash2 size={14} />}
                              aria-label={`${t('common.delete')} ${asset.name}`}
                              title={t('common.delete')}
                              onClick={() => setAssetDelete(asset)}
                            />
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </section>

              {/* Deployment targets --------------------------------------- */}
              <section className="apps-card" aria-labelledby="apps-editor-deploy-title">
                <div className="apps-section-head">
                  <h2 id="apps-editor-deploy-title">{t('applicationsPage.panelDeployment')}</h2>
                  <p className="apps-muted-text">{t('applicationsPage.deployHint')}</p>
                </div>
                <div className="apps-deploy-mode" role="group" aria-label={t('applicationsPage.deploymentMode')}>
                  <label className="apps-radio-row">
                    <input
                      type="radio"
                      name="apps-deployment-mode"
                      value="all"
                      checked={draft.deploymentMode === 'all'}
                      onChange={() => update({ deploymentMode: 'all', deploymentServers: [] }, [])}
                    />
                    <span>
                      <span className="apps-radio-title">{t('applicationsPage.allServers')}</span>
                    </span>
                  </label>
                  <label className="apps-radio-row">
                    <input
                      type="radio"
                      name="apps-deployment-mode"
                      value="selected"
                      checked={draft.deploymentMode === 'selected'}
                      onChange={() => update({ deploymentMode: 'selected' }, [])}
                    />
                    <span>
                      <span className="apps-radio-title">{t('applicationsPage.selectedServers')}</span>
                    </span>
                  </label>
                </div>
                {draft.deploymentMode === 'selected' ? (
                  <div className="apps-server-picker" role="group" aria-label={t('applicationsPage.selectedServers')}>
                    {servers.length === 0 ? (
                      <p className="apps-muted-text">{t('applicationsPage.noServersAvailable')}</p>
                    ) : (
                      servers.map((server) => {
                        const selected = draft.deploymentServers.includes(server.id);
                        return (
                          <label className="apps-check-row" key={server.id}>
                            <input
                              type="checkbox"
                              checked={selected}
                              onChange={(event) => {
                                const current = draftRef.current.deploymentServers;
                                const next = event.target.checked
                                  ? [...current.filter((id) => id !== server.id), server.id]
                                  : current.filter((id) => id !== server.id);
                                update({ deploymentServers: next }, []);
                              }}
                            />
                            <span className="apps-check-name">{server.name}</span>
                          </label>
                        );
                      })
                    )}
                    {draft.deploymentServers.length === 0 ? (
                      <p className="apps-muted-text">{t('applicationsPage.zeroSelectedNodesAutoDisableHint')}</p>
                    ) : (
                      <p className="apps-muted-text">
                        {t('applicationsPage.deploymentTargetSummary', { count: draft.deploymentServers.length })}
                      </p>
                    )}
                  </div>
                ) : null}
              </section>
            </fieldset>
          </div>

          <aside className="apps-editor-side" aria-label={t('applicationsPage.diagnostics')}>
            <div className="apps-card apps-editor-status">
              <div className="apps-section-head">
                <h2>{t('applicationsPage.diagnostics')}</h2>
              </div>
              <p className="apps-muted-text" role="status" aria-live="polite">
                {saving
                  ? stageLabel[stage]
                  : diagnostics.length > 0
                    ? t('applicationsPage.validationFoundDialog')
                    : dirty
                      ? t('applicationsPage.readyToCommit')
                      : t('applicationsPage.saveStage.idle')}
              </p>
              <ApplicationsDiagnosticsList items={diagnostics} emptyText={t('applicationsPage.noDiagnostics')} />
              <div className="apps-editor-side-actions">
                <Button
                  variant="primary"
                  icon={<Save size={14} />}
                  loading={saving}
                  disabled={saving || !canEdit}
                  onClick={() => void runSave()}
                >
                  {t('applicationsPage.commit')}
                </Button>
                <Button variant="ghost" disabled={saving} onClick={() => requestLeave({ type: 'cancel' })}>
                  {t('common.cancel')}
                </Button>
              </div>
            </div>
              </aside>
            </form>
            </>
          )}
        </div>
      </Dialog>

      {/* Dialog hosts */}
      <EnvRowDialog
        open={envDialog !== null}
        onClose={() => setEnvDialog(null)}
        row={envDialog?.row ?? null}
        variables={variables}
        catalogLoading={catalogLoading}
        catalogError={catalogError}
        onSave={(row) => {
          const index = envDialog?.index ?? -1;
          update({ env: replaceAt(draftRef.current.env, index, row) }, ['env']);
          setEnvDialog(null);
        }}
      />
      <PortRowDialog
        open={portDialog !== null}
        onClose={() => setPortDialog(null)}
        row={portDialog?.row ?? null}
        defaultLabel={t('applicationsPage.unnamedPort')}
        onSave={(row) => {
          const index = portDialog?.index ?? -1;
          update({ ports: replaceAt(draftRef.current.ports, index, row) }, ['ports']);
          setPortDialog(null);
        }}
      />
      <MountDialog
        open={mountDialog !== null}
        onClose={() => setMountDialog(null)}
        row={mountDialog?.row ?? null}
        fileNames={fileNames}
        panelFiles={panelFiles}
        catalogFailed={catalogFailed}
        storageServers={storageServers}
        storageConfigured={storageConfigured}
        onSave={(row) => {
          const index = mountDialog?.index ?? -1;
          update({ mounts: replaceAt(draftRef.current.mounts, index, row) }, ['mounts']);
          setMountDialog(null);
        }}
      />
      <ProxyRuleDialog
        open={ruleDialog !== null}
        onClose={() => setRuleDialog(null)}
        rule={ruleDialog?.row ?? null}
        serverOptions={serverOptions}
        originCandidates={originCandidates}
        gatewayServerIds={gatewayServerIds}
        gatewayError={gatewayError}
        persistedDomains={(application?.reverseProxy ?? []).map((item) => item.domain)}
        routeSummaries={proxyConfig?.routeSummaries}
        onSave={(rule) => {
          const index = ruleDialog?.index ?? -1;
          update(
            { reverseProxy: replaceAt(draftRef.current.reverseProxy, index, rule ?? makeProxyRule()) },
            ['reverseProxy', 'gatewayAuth', 'httpPortMode', 'clientMaxBodySize', 'customDirectives'],
          );
          setRuleDialog(null);
        }}
      />
      <TextAssetDialog
        open={textDialog !== null}
        onClose={() => setTextDialog(null)}
        fileName={textDialog?.fileName ?? null}
        initialName={textDialog?.initialName ?? ''}
        initialContent={textDialog?.initialContent ?? ''}
        existingNames={fileNames}
        onSave={saveTextAsset}
      />
      <UploadAssetDialog
        open={uploadOpen}
        onClose={() => {
          setUploadOpen(false);
          setReplaceTarget(null);
        }}
        replaceName={replaceTarget?.name ?? null}
        replaceKind={replaceTarget?.kind}
        existingNames={fileNames}
        onSave={saveUploadAsset}
      />
      <ConfirmDialog
        open={assetDelete !== null}
        onOpenChange={(open) => {
          if (!open) setAssetDelete(null);
        }}
        title={t('applicationsPage.confirm.file-delete.title')}
        description={t('applicationsPage.confirm.file-delete.description')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        onConfirm={confirmAssetDelete}
      >
        {assetDelete ? <p className="apps-dialog-target">{assetDelete.name}</p> : null}
      </ConfirmDialog>
      <ConfirmDialog
        open={leaveConfirm !== null}
        onOpenChange={(open) => {
          if (!open && !discarding) setLeaveConfirm(null);
        }}
        title={t('applicationsPage.leaveDirty')}
        description={t('applicationsPage.unsavedChanges')}
        confirmLabel={t('appsUi.editor.discard')}
        cancelLabel={t('appsUi.editor.keepEditing')}
        tone="danger"
        loading={discarding}
        onConfirm={confirmLeave}
      />
      <Dialog
        open={blockingOpen}
        onOpenChange={setBlockingOpen}
        title={t('applicationsPage.validationFoundDialog')}
        description={t('appsUi.editor.blockingHint')}
        size="md"
        footer={
          <Button variant="primary" onClick={() => setBlockingOpen(false)}>
            {t('common.close')}
          </Button>
        }
      >
        <ApplicationsDiagnosticsList items={diagnostics} emptyText={t('applicationsPage.noDiagnostics')} />
      </Dialog>
    </>
  );
}
