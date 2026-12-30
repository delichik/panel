import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Download, FileText, Pencil, Plus, Save, Trash2, Upload, X } from '@/icons';
import {
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  FormField,
  InfoBar,
  Input,
  Select,
  Switch,
  emitErrorDialog,
  useToast,
} from '@/components/ui';
import { useI18n } from '@/i18n';
import { saveBlobDownload } from '@/api/download';
import { reverseProxyFacilityApi } from '@/api/facilityApps';
import type { ServerDto } from '@/types/servers';
import type { Diagnostic, HttpHeader, HttpRouteOptions } from '@/types/applications';
import type {
  ConfigRecord,
  FacilityEditPreviewResult,
  FacilityEditSession,
  FacilityRouteDomain,
  FacilityRoutePath,
  ReverseProxyConfig,
  StaticAsset,
} from '@/types/facilityApps';
import {
  domainClientMaxBodySize,
  domainHstsMode,
  domainHttpPortMode,
  facilityDomainSaveInput,
  formatCustomDirectives,
  isValidDomainClientMaxBodySize,
  makeFacilityDomain,
  makeFacilityPath,
  parseCustomDirectivesText,
  validateCustomDirectives,
  validateFacilityPathFields,
} from '@/pages/applications/model';
import { TextAssetDialog } from '@/pages/applications/applicationEditorDialogs';
import { GatewayAuthSection } from '@/pages/applications/GatewayAuthSection';
import { FacilityLayout } from './FacilityLayout';
import { ProxySecurityOverrideFields, cleanSecurityPolicy } from './ProxySecurityOverrideFields';
import { LoadError, LoadingBlock, MultiServerPicker, SectionCard, errorText, hasApiCode, isApiStatus } from './shared';
import {
  buildProxyAdvanced,
  countAdvancedSettings,
  readProxyAdvanced,
  validateProxyAdvanced,
  type ProxyAdvancedErrors,
  type ProxyAdvancedForm,
} from './reverseProxyOptions';

interface PendingAsset {
  name: string;
  kind: 'uploaded_file' | 'uploaded_bundle';
  contentMode: 'text' | 'binary';
  file: File;
  filename: string;
  size: number;
}

const TEXT_ASSET_EXTENSIONS = new Set([
  'txt', 'html', 'htm', 'css', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx',
  'json', 'xml', 'svg', 'md', 'markdown', 'yaml', 'yml', 'conf', 'ini',
  'toml', 'csv', 'env', 'sh', 'log', 'webmanifest', 'map',
]);

function isEditableTextAsset(asset: { kind: string; contentMode: 'text' | 'binary'; filename?: string; name: string }): boolean {
  if (asset.kind === 'uploaded_bundle') return false;
  if (asset.contentMode === 'text') return true;
  const candidate = (asset.filename || asset.name).toLowerCase();
  const dot = candidate.lastIndexOf('.');
  if (dot < 0 || dot === candidate.length - 1) return false;
  return TEXT_ASSET_EXTENSIONS.has(candidate.slice(dot + 1));
}

type FieldErrors = Record<string, string>;
type PathErrorMap = Record<number, Record<string, string>>;
type StaticRuleType = 'static' | 'redirect' | 'proxy_pass';

function cloneDomain(input?: FacilityRouteDomain | null): FacilityRouteDomain {
  const base = makeFacilityDomain();
  const merged: FacilityRouteDomain = {
    ...base,
    ...(input ?? {}),
    originServerIds: [...(input?.originServerIds ?? [])],
    anyAccess: {
      enabled: false,
      strategy: 'round_robin',
      originNoServe: false,
      ...(input?.anyAccess ?? {}),
      relayServerIds: [...(input?.anyAccess?.relayServerIds ?? [])],
      originPriority: [...(input?.anyAccess?.originPriority ?? [])],
    },
    paths: (input?.paths ?? []).map((path) => ({
      ...path,
      options: path.options ? (JSON.parse(JSON.stringify(path.options)) as FacilityRoutePath['options']) : undefined,
    })),
    customServerDirectives: [...(input?.customServerDirectives ?? [])],
    httpsEnabled: input?.httpsEnabled !== false,
    http2Enabled: input?.http2Enabled !== false,
    http3Enabled: input?.http3Enabled === true,
    authEnabled: input?.authEnabled === true,
    authVer: typeof input?.authVer === 'number' && Number.isInteger(input.authVer) && input.authVer > 0 ? input.authVer : 1,
    authStrictOffline: input?.authStrictOffline === true,
    httpPortMode: domainHttpPortMode(input),
    hstsEnabled: input?.hstsEnabled,
    clientMaxBodySize: domainClientMaxBodySize(input),
    security: input?.security ? (JSON.parse(JSON.stringify(input.security)) as FacilityRouteDomain['security']) : undefined,
  };
  return merged;
}

function cleanPath(path: FacilityRoutePath): FacilityRoutePath {
  const ruleType = path.ruleType || 'static';
  const base: FacilityRoutePath = { path: (path.path ?? '').trim(), ruleType, sourceType: '', options: path.options };
  if (ruleType === 'static') {
    base.sourceType = path.sourceType || 'uploaded_file';
    base.assetName = (path.assetName ?? '').trim();
  } else if (ruleType === 'redirect') {
    base.redirectUrl = (path.redirectUrl ?? '').trim();
    base.redirectCode = Number(path.redirectCode || 301);
  } else if (ruleType === 'proxy_pass') {
    base.proxyUrl = (path.proxyUrl ?? '').trim();
    if (path.proxySourceMode) base.proxySourceMode = path.proxySourceMode;
  }
  return base;
}

function formatSize(bytes: number | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function draftSignature(domain: FacilityRouteDomain, directivesText: string): string {
  return JSON.stringify({ draft: facilityDomainSaveInput(domain), directives: parseCustomDirectivesText(directivesText) });
}

function isConflictError(error: unknown): boolean {
  return (
    isApiStatus(error, 409) ||
    hasApiCode(
      error,
      'facility_record_conflict',
      'facility_config_record_conflict',
      'facility_domain_duplicate',
      'facility_domain_owner_conflict',
      'conflict',
    )
  );
}

export interface RecordEditorProps {
  /** Empty string creates a new facility-domain record. */
  recordId: string;
  config: ReverseProxyConfig;
  servers: ServerDto[];
  onClose: () => void;
  onSaved: (message: string) => void;
}

export function RecordEditor({ recordId, config, servers, onClose, onSaved }: RecordEditorProps) {
  const { t } = useI18n();
  const toast = useToast();
  const gatewayIds = config.deploymentServers ?? [];
  const gatewayNames = useMemo(() => {
    const names: Record<string, string> = {};
    for (const item of config.deployments ?? []) names[item.serverId] = item.serverName;
    return names;
  }, [config.deployments]);

  const gatewayServers = useMemo<ServerDto[]>(
    () =>
      gatewayIds.map(
        (id) =>
          servers.find((server) => server.id === id) ??
          ({ id, name: gatewayNames[id] ?? id, host: '', reachable: true } as unknown as ServerDto),
      ),
    [gatewayIds, servers, gatewayNames],
  );

  const [record, setRecord] = useState<ConfigRecord | null>(null);
  const [assets, setAssets] = useState<StaticAsset[]>([]);
  const [pendingAssets, setPendingAssets] = useState<PendingAsset[]>([]);
  const [draft, setDraft] = useState<FacilityRouteDomain>(() => cloneDomain(null));
  const [advancedDrafts, setAdvancedDrafts] = useState<Record<number, ProxyAdvancedForm>>({});
  const [expandedAdvanced, setExpandedAdvanced] = useState<Record<number, boolean>>({});
  const [directivesText, setDirectivesText] = useState('');
  const [initialSig, setInitialSig] = useState('');

  const [loading, setLoading] = useState(Boolean(recordId));
  const [loadError, setLoadError] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [pathErrors, setPathErrors] = useState<PathErrorMap>({});
  const [directiveError, setDirectiveError] = useState('');
  const [generalError, setGeneralError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [diagnostics, setDiagnostics] = useState<Diagnostic[] | null>(null);
  const [saving, setSaving] = useState<null | 'preparing' | 'previewing' | 'committing' | 'applying'>(null);
  const [discardOpen, setDiscardOpen] = useState(false);

  const [assetName, setAssetName] = useState('');
  const [assetKind, setAssetKind] = useState<'uploaded_file' | 'uploaded_bundle'>('uploaded_file');
  const [assetFile, setAssetFile] = useState<File | null>(null);
  const [assetError, setAssetError] = useState('');
  const [editingAssetKey, setEditingAssetKey] = useState<string | null>(null);
  const [downloadingAssetKey, setDownloadingAssetKey] = useState<string | null>(null);
  const [textDialog, setTextDialog] = useState<{
    fileName: string | null;
    initialName: string;
    initialContent: string;
    kind: 'uploaded_file';
    contentMode: 'text' | 'binary';
    filename: string;
  } | null>(null);
  const [replaceTarget, setReplaceTarget] = useState<{
    name: string;
    kind: 'uploaded_file' | 'uploaded_bundle';
    contentMode: 'text' | 'binary';
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const replaceFileInputRef = useRef<HTMLInputElement | null>(null);

  const sessionRef = useRef<FacilityEditSession | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const applyLoaded = useCallback((rec: ConfigRecord) => {
    const nextDraft = cloneDomain(rec.domain);
    const text = formatCustomDirectives(rec.domain.customServerDirectives ?? []);
    setRecord(rec);
    setDraft(nextDraft);
    setDirectivesText(text);
    setAssets(rec.staticAssets ?? []);
    setPendingAssets([]);
    setAdvancedDrafts(Object.fromEntries(nextDraft.paths.map((path, index) => [index, readProxyAdvanced(path.options)])));
    setExpandedAdvanced(
      Object.fromEntries(
        nextDraft.paths.map((path, index) => [index, countAdvancedSettings(path.options) > 0]),
      ),
    );
    setInitialSig(draftSignature(nextDraft, text));
  }, []);

  const loadRecord = useCallback(async () => {
    if (!recordId) {
      const fresh = cloneDomain(null);
      setDraft(fresh);
      setDirectivesText('');
      setAssets([]);
      setAdvancedDrafts({});
      setExpandedAdvanced({});
      setInitialSig(draftSignature(fresh, ''));
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError('');
    try {
      const rec = await reverseProxyFacilityApi.getConfigRecord(recordId);
      if (!mounted.current) return;
      applyLoaded(rec);
    } catch (err) {
      if (!mounted.current) return;
      setLoadError(errorText(err, t));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [recordId, applyLoaded, t]);

  useEffect(() => {
    void loadRecord();
    return () => {
      const session = sessionRef.current;
      sessionRef.current = null;
      if (session) void reverseProxyFacilityApi.discardEdit(session.id).catch(() => undefined);
    };
  }, [loadRecord]);

  const assetNames = useMemo(
    () => [...assets.map((asset) => asset.name), ...pendingAssets.map((asset) => asset.name)],
    [assets, pendingAssets],
  );

  const normalizedDomain = draft.domain.trim().toLowerCase();
  const routeSummary = useMemo(
    () => (config.routeSummaries ?? []).find((summary) => summary.domain?.toLowerCase() === normalizedDomain),
    [config.routeSummaries, normalizedDomain],
  );
  const httpsSwitchOn = draft.httpsEnabled !== false;
  const effectiveHttps = httpsSwitchOn && routeSummary?.effectiveHttps !== false;
  const certName = routeSummary?.certificateName;
  const hstsMode = domainHstsMode(draft);

  const currentSig = draftSignature(draft, directivesText);
  const dirty = currentSig !== initialSig || pendingAssets.length > 0;

  const payload = useMemo<FacilityRouteDomain>(() => {
    const relayIds = (draft.anyAccess.relayServerIds ?? []).filter((id) => gatewayIds.includes(id) && !draft.originServerIds.includes(id));
    const priority = (draft.anyAccess.originPriority ?? []).filter((id) => draft.originServerIds.includes(id));
    return facilityDomainSaveInput({
      ...draft,
      domain: normalizedDomain,
      originServerIds: draft.originServerIds.filter((id) => gatewayIds.includes(id)),
      anyAccess: {
        ...draft.anyAccess,
        enabled: Boolean(draft.anyAccess.enabled),
        strategy: draft.anyAccess.strategy || 'round_robin',
        relayServerIds: draft.anyAccess.enabled ? relayIds : [],
        originPriority: draft.anyAccess.enabled ? priority : [],
        originNoServe: draft.anyAccess.enabled ? Boolean(draft.anyAccess.originNoServe) : false,
      },
      paths: draft.paths.map(cleanPath),
      customServerDirectives: parseCustomDirectivesText(directivesText),
      security: cleanSecurityPolicy(draft.security),
    });
  }, [draft, normalizedDomain, gatewayIds, directivesText]);

  function clearFeedback() {
    setGeneralError('');
    setConflict(false);
    setDiagnostics(null);
  }

  function update(patch: Partial<FacilityRouteDomain>) {
    setDraft((prev) => ({ ...prev, ...patch }));
    const nextErrors: FieldErrors = { ...errors };
    for (const key of Object.keys(patch)) delete nextErrors[key];
    if ('authEnabled' in patch || 'authStrictOffline' in patch || 'httpsEnabled' in patch) {
      delete nextErrors.gatewayAuth;
    }
    setErrors(nextErrors);
    clearFeedback();
  }

  /** Forced invalidation bumps the record version/authVer; drop any stale edit session. */
  function handleGatewayAuthInvalidated(updated: ConfigRecord) {
    const session = sessionRef.current;
    sessionRef.current = null;
    if (session) void reverseProxyFacilityApi.discardEdit(session.id).catch(() => undefined);
    setRecord(updated);
    const nextAuthVer =
      typeof updated.domain.authVer === 'number' && updated.domain.authVer > 0
        ? updated.domain.authVer
        : draft.authVer ?? 1;
    const nextDraft: FacilityRouteDomain = { ...draft, authVer: nextAuthVer };
    setDraft(nextDraft);
    if (!dirty) setInitialSig(draftSignature(nextDraft, directivesText));
    clearFeedback();
  }

  function updateAnyAccess(patch: Partial<FacilityRouteDomain['anyAccess']>) {
    setDraft((prev) => ({ ...prev, anyAccess: { ...prev.anyAccess, ...patch } }));
    clearFeedback();
  }

  function updatePath(index: number, patch: Partial<FacilityRoutePath>) {
    setDraft((prev) => ({ ...prev, paths: prev.paths.map((item, itemIndex) => (itemIndex === index ? { ...item, ...patch } : item)) }));
    setPathErrors((prev) => {
      const next = { ...prev };
      delete next[index];
      return next;
    });
    clearFeedback();
  }

  /** Replace the advanced-options form for one rule and mirror it into the draft. */
  function updatePathOptions(index: number, form: ProxyAdvancedForm) {
    setAdvancedDrafts((prev) => ({ ...prev, [index]: form }));
    setDraft((prev) => ({
      ...prev,
      paths: prev.paths.map((item, itemIndex) =>
        itemIndex === index
          ? { ...item, options: buildProxyAdvanced(form, item.options) as HttpRouteOptions | undefined }
          : item,
      ),
    }));
    setPathErrors((prev) => {
      const next = { ...prev };
      if (next[index]) {
        const remaining = { ...next[index] };
        for (const key of [
          'gzipMode',
          'bufferingMode',
          'webSocketMode',
          'clientMaxBodySizeMb',
          'connectTimeoutSeconds',
          'readTimeoutSeconds',
          'sendTimeoutSeconds',
          'requestHeaders',
          'responseHeaders',
        ]) {
          delete remaining[key];
        }
        if (Object.keys(remaining).length) next[index] = remaining;
        else delete next[index];
      }
      return next;
    });
    clearFeedback();
  }

  function updateHeader(index: number, direction: 'requestHeaders' | 'responseHeaders', headerIndex: number, patch: Partial<HttpHeader>) {
    const current = advancedDrafts[index] ?? readProxyAdvanced(draft.paths[index]?.options);
    updatePathOptions(index, {
      ...current,
      [direction]: current[direction].map((header, itemIndex) => (itemIndex === headerIndex ? { ...header, ...patch } : header)),
    });
  }

  function addHeader(index: number, direction: 'requestHeaders' | 'responseHeaders') {
    const current = advancedDrafts[index] ?? readProxyAdvanced(draft.paths[index]?.options);
    updatePathOptions(index, { ...current, [direction]: [...current[direction], { name: '', value: '' }] });
  }

  function removeHeader(index: number, direction: 'requestHeaders' | 'responseHeaders', headerIndex: number) {
    const current = advancedDrafts[index] ?? readProxyAdvanced(draft.paths[index]?.options);
    updatePathOptions(index, { ...current, [direction]: current[direction].filter((_, itemIndex) => itemIndex !== headerIndex) });
  }

  function changeRuleType(index: number, ruleType: StaticRuleType) {
    setDraft((prev) => ({
      ...prev,
      paths: prev.paths.map((item, itemIndex) => {
        if (itemIndex !== index) return item;
        const fresh = makeFacilityPath(ruleType);
        return { ...fresh, path: item.path, options: item.options, ruleType };
      }),
    }));
    setPathErrors((prev) => {
      const next = { ...prev };
      delete next[index];
      return next;
    });
    setAdvancedDrafts((prev) => {
      const next = { ...prev };
      if (ruleType === 'proxy_pass') next[index] = readProxyAdvanced(draft.paths[index]?.options);
      else delete next[index];
      return next;
    });
    clearFeedback();
  }

  function addPath() {
    setDraft((prev) => ({ ...prev, paths: [...prev.paths, makeFacilityPath('static')] }));
    clearFeedback();
  }

  function removePath(index: number) {
    setDraft((prev) => ({ ...prev, paths: prev.paths.filter((_, itemIndex) => itemIndex !== index) }));
    setPathErrors({});
    setAdvancedDrafts((prev) => {
      const next: Record<number, ProxyAdvancedForm> = {};
      for (const [key, value] of Object.entries(prev)) {
        const numeric = Number(key);
        if (numeric === index) continue;
        next[numeric > index ? numeric - 1 : numeric] = value;
      }
      return next;
    });
    setExpandedAdvanced((prev) => {
      const next: Record<number, boolean> = {};
      for (const [key, value] of Object.entries(prev)) {
        const numeric = Number(key);
        if (numeric === index) continue;
        next[numeric > index ? numeric - 1 : numeric] = value;
      }
      return next;
    });
    clearFeedback();
  }

  const pendingByName = useMemo(() => {
    const map = new Map<string, PendingAsset>();
    for (const item of pendingAssets) map.set(item.name, item);
    return map;
  }, [pendingAssets]);

  function upsertPendingAsset(entry: PendingAsset) {
    setPendingAssets((prev) => {
      const idx = prev.findIndex((item) => item.name === entry.name);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = entry;
        return next;
      }
      return [...prev, entry];
    });
    clearFeedback();
  }

  function addPendingAsset() {
    const name = assetName.trim();
    if (!name || /[\\/]/.test(name) || name.includes('..')) {
      setAssetError(t('applicationsPage.facilityRecordAssetNameInvalid'));
      return;
    }
    if (assetNames.includes(name)) {
      setAssetError(t('applicationsPage.facilityRecordAssetNameDuplicate'));
      return;
    }
    if (!assetFile) {
      setAssetError(t('applicationsPage.facilityRecordAssetFileRequired'));
      return;
    }
    upsertPendingAsset({ name, kind: assetKind, contentMode: 'binary', file: assetFile, filename: assetFile.name, size: assetFile.size });
    setAssetName('');
    setAssetFile(null);
    setAssetError('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  function openNewTextAsset() {
    setTextDialog({
      fileName: null,
      initialName: '',
      initialContent: '',
      kind: 'uploaded_file',
      contentMode: 'text',
      filename: '',
    });
  }

  async function openEditAsset(asset: { name: string; kind: string; contentMode: 'text' | 'binary'; filename?: string }) {
    if (editingAssetKey || saving) return;
    const pending = pendingByName.get(asset.name);
    setEditingAssetKey(asset.name);
    try {
      let content = '';
      if (pending) {
        content = await pending.file.text();
      } else {
        const result = await reverseProxyFacilityApi.downloadStaticAsset(recordId, asset.name, asset.filename || asset.name);
        content = await result.blob.text();
      }
      setTextDialog({
        fileName: asset.name,
        initialName: asset.name,
        initialContent: content,
        kind: 'uploaded_file',
        contentMode: pending?.contentMode ?? asset.contentMode,
        filename: pending?.filename || asset.filename || asset.name,
      });
    } catch (err) {
      toast.error(errorText(err, t));
    } finally {
      setEditingAssetKey(null);
    }
  }

  function saveTextAsset(name: string, content: string) {
    if (!textDialog) return;
    const byteSize = new Blob([content]).size;
    if (textDialog.contentMode === 'text' && byteSize > 1024 * 1024) {
      toast.error(t('appsUi.asset.textTooLarge'));
      return;
    }
    const targetName = textDialog.fileName ?? name;
    const targetFilename = textDialog.fileName ? textDialog.filename || targetName : name;
    const file = new File([content], targetFilename, { type: 'text/plain;charset=utf-8' });
    upsertPendingAsset({
      name: targetName,
      kind: textDialog.kind,
      contentMode: textDialog.contentMode,
      file,
      filename: targetFilename,
      size: file.size,
    });
    setTextDialog(null);
  }

  function triggerReplaceAsset(asset: { name: string; kind: string; contentMode: 'text' | 'binary' }) {
    if (saving) return;
    setReplaceTarget({
      name: asset.name,
      kind: asset.kind === 'uploaded_bundle' ? 'uploaded_bundle' : 'uploaded_file',
      contentMode: asset.contentMode,
    });
    if (replaceFileInputRef.current) {
      replaceFileInputRef.current.value = '';
      replaceFileInputRef.current.click();
    }
  }

  function handleReplaceFileChange(file: File | null) {
    const target = replaceTarget;
    setReplaceTarget(null);
    if (!target || !file) return;
    upsertPendingAsset({
      name: target.name,
      kind: target.kind,
      contentMode: target.contentMode,
      file,
      filename: file.name,
      size: file.size,
    });
  }

  function removePendingAsset(name: string) {
    const isCommitted = assets.some((item) => item.name === name);
    setPendingAssets((prev) => prev.filter((item) => item.name !== name));
    if (!isCommitted) {
      setDraft((prev) => ({
        ...prev,
        paths: prev.paths.map((path) => (path.assetName === name ? { ...path, assetName: '' } : path)),
      }));
    }
    clearFeedback();
  }

  function validate(): { ok: boolean; fieldErrors: FieldErrors; pathErrs: PathErrorMap; directiveErr: string } {
    const fieldErrors: FieldErrors = {};
    const domainValue = normalizedDomain;
    if (!domainValue || /[\s;{}]/.test(domainValue)) fieldErrors.domain = 'applicationsPage.validationDomain';
    if (!draft.originServerIds.length || draft.originServerIds.some((id) => !gatewayIds.includes(id))) {
      fieldErrors.originServerIds = 'applicationsPage.validationOriginServers';
    }
    if (!draft.paths.length) fieldErrors.paths = 'applicationsPage.validationPaths';
    if (draft.authEnabled && !effectiveHttps) {
      fieldErrors.gatewayAuth = 'gatewayAuth.httpsRequired';
    }
    if (!isValidDomainClientMaxBodySize(draft.clientMaxBodySize)) {
      fieldErrors.clientMaxBodySize = 'applicationsPage.transport.clientMaxBodySizeInvalid';
    }
    const pathErrs: PathErrorMap = {};
    const known = new Set(assetNames);
    draft.paths.forEach((path, index) => {
      const errs = { ...(validateFacilityPathFields(path) as FieldErrors) };
      const ruleType = path.ruleType || 'static';
      if (ruleType === 'proxy_pass') {
        // Validate the live form state instead of the serialized draft: an
        // invalid intermediate value (e.g. "abc" in a timeout) is dropped from
        // the draft on each keystroke, so only the form still knows about it.
        const advForm = advancedDrafts[index] ?? readProxyAdvanced(path.options);
        Object.assign(errs, validateProxyAdvanced(advForm) as FieldErrors);
      }
      if (ruleType === 'static') {
        const source = path.sourceType || 'uploaded_file';
        const ref = (path.assetName ?? '').trim();
        if ((source === 'uploaded_file' || source === 'uploaded_bundle') && (!ref || !known.has(ref))) {
          errs.asset = 'applicationsPage.validationStaticAsset';
        }
      }
      if (Object.keys(errs).length) pathErrs[index] = errs;
    });
    const directives = validateCustomDirectives(parseCustomDirectivesText(directivesText), 'server');
    const directiveErr = directives.errors.length
      ? t('applicationsPage.customDirectives.lineError', {
          line: directives.errors[0].line,
          message: t(directives.errors[0].key),
        })
      : '';
    return {
      ok: Object.keys(fieldErrors).length === 0 && Object.keys(pathErrs).length === 0 && !directiveErr,
      fieldErrors,
      pathErrs,
      directiveErr,
    };
  }

  async function save() {
    if (saving) return;
    const result = validate();
    setErrors(result.fieldErrors);
    setPathErrors(result.pathErrs);
    setDirectiveError(result.directiveErr);
    setGeneralError('');
    setConflict(false);
    setDiagnostics(null);
    if (!result.ok) return;

    const targetRecordId = normalizedDomain;
    setSaving('preparing');
    try {
      let session = sessionRef.current;
      if (session) {
        session = await reverseProxyFacilityApi.patchEdit(
          session.id,
          session.revision,
          session.baseResourceVersion.value,
          payload,
        );
      } else {
        session = await reverseProxyFacilityApi.beginEdit({ recordId: targetRecordId, draft: payload });
      }
      sessionRef.current = session;

      for (const pending of pendingAssets) {
        if (!mounted.current) return;
        session = await reverseProxyFacilityApi.putEditAsset(session.id, pending.name, session.revision, {
          file: pending.file,
          name: pending.name,
          kind: pending.kind,
          contentMode: pending.contentMode,
        });
        sessionRef.current = session;
      }
      if (pendingAssets.length) {
        session = await reverseProxyFacilityApi.patchEdit(
          session.id,
          session.revision,
          session.baseResourceVersion.value,
          payload,
        );
        sessionRef.current = session;
      }

      setSaving('previewing');
      const preview: FacilityEditPreviewResult = await reverseProxyFacilityApi.previewEdit(session.id, session.revision);
      if (!mounted.current) return;
      if (preview.diagnostics?.length) {
        setDiagnostics(preview.diagnostics);
        if (preview.diagnostics.some((item) => item.severity === 'error')) {
          setSaving(null);
          return;
        }
      }

      setSaving('committing');
      const commitResult = await reverseProxyFacilityApi.commitEdit(session, preview);
      sessionRef.current = null;

      const applyServerIds = commitResult.applyServerIds ?? [];
      const committedRecordId = commitResult.record?.recordId || targetRecordId;
      if (commitResult.applyNeeded) {
        setSaving('applying');
        try {
          await reverseProxyFacilityApi.applyConfigRecord(committedRecordId, applyServerIds.length ? applyServerIds : undefined);
          onSaved(t('applicationsPage.facilityRecordCommittedAndReloadRequested'));
        } catch (applyError) {
          emitErrorDialog({
            title: t('applicationsPage.facilityRecordCommittedApplyFailed'),
            message: errorText(applyError, t),
            error: applyError,
          });
          onSaved(t('applicationsPage.facilityRecordCommitted'));
        }
      } else {
        onSaved(t('applicationsPage.facilityRecordCommitted'));
      }
    } catch (err) {
      if (!mounted.current) return;
      if (isConflictError(err)) {
        setConflict(true);
        if (sessionRef.current) {
          void reverseProxyFacilityApi.discardEdit(sessionRef.current.id).catch(() => undefined);
          sessionRef.current = null;
        }
      } else {
        setGeneralError(errorText(err, t));
      }
      setSaving(null);
    }
  }

  async function discardSession() {
    const session = sessionRef.current;
    sessionRef.current = null;
    if (session) {
      await reverseProxyFacilityApi.discardEdit(session.id).catch(() => undefined);
    }
  }

  function requestClose() {
    if (saving) return;
    if (dirty || sessionRef.current) {
      setDiscardOpen(true);
      return;
    }
    void discardSession().finally(onClose);
  }

  async function reloadLatest() {
    await discardSession();
    setErrors({});
    setPathErrors({});
    setDirectiveError('');
    setGeneralError('');
    setConflict(false);
    setDiagnostics(null);
    if (!recordId) {
      onClose();
      return;
    }
    setLoading(true);
    setLoadError('');
    try {
      const rec = await reverseProxyFacilityApi.getConfigRecord(recordId);
      if (!mounted.current) return;
      applyLoaded(rec);
    } catch (err) {
      setLoadError(errorText(err, t));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }

  async function downloadAsset(asset: { name: string; filename?: string }) {
    if (downloadingAssetKey) return;
    setDownloadingAssetKey(asset.name);
    try {
      const pending = pendingByName.get(asset.name);
      if (pending) {
        saveBlobDownload({ blob: pending.file, filename: pending.filename || pending.name });
        return;
      }
      const result = await reverseProxyFacilityApi.downloadStaticAsset(recordId, asset.name, asset.filename || asset.name);
      saveBlobDownload(result);
    } catch (err) {
      toast.error(errorText(err, t));
    } finally {
      setDownloadingAssetKey(null);
    }
  }

  const title = recordId ? t('applicationsPage.facilityRecordEditTitle') : t('applicationsPage.facilityRecordCreateTitle');
  const renameHint =
    recordId && normalizedDomain && normalizedDomain !== recordId
      ? t('applicationsPage.facilityRecordDomainRenameHint', { from: recordId, to: normalizedDomain })
      : '';

  const relayServerDtos = useMemo(
    () => gatewayServers.filter((server) => !draft.originServerIds.includes(server.id)),
    [gatewayServers, draft.originServerIds],
  );

  const blockingDiagnostics = Boolean(diagnostics?.some((item) => item.severity === 'error'));

  return (
    <FacilityLayout
      title={title}
      description={t('applicationsPage.facilityRecordEditorDescription')}
      onBack={requestClose}
      dismissible={!saving}
      actions={
        <div className="fac-actions">
          <Button size="sm" variant="secondary" onClick={requestClose} disabled={Boolean(saving)}>
            {t('common.cancel')}
          </Button>
          <Button
            size="sm"
            variant="primary"
            icon={<Save size={14} aria-hidden="true" />}
            loading={Boolean(saving)}
            disabled={Boolean(saving) || !dirty}
            onClick={() => void save()}
          >
            {t('applicationsPage.facilityRecordSave')}
          </Button>
        </div>
      }
      fill
    >
      {loading ? (
        <LoadingBlock label={t('common.loading')} />
      ) : loadError ? (
        <LoadError message={loadError} onRetry={() => void reloadLatest()} />
      ) : (
        <div className="fac-scroll">
          <div className="fac-stack">
            <InfoBar tone="info">{t('applicationsPage.facilityRecordEditorFlowHint')}</InfoBar>

            {conflict ? (
              <InfoBar tone="danger" title={t('applicationsPage.facilityRecordConflict')}>
                <div className="fac-stack">
                  <span>{t('applicationsPage.facilityRecordConflictHint')}</span>
                  <div className="fac-actions">
                    <Button size="sm" variant="secondary" onClick={() => void reloadLatest()}>
                      {t('common.refresh')}
                    </Button>
                  </div>
                </div>
              </InfoBar>
            ) : null}
            {generalError ? <InfoBar tone="danger">{generalError}</InfoBar> : null}
            {diagnostics?.length ? (
              <InfoBar tone={blockingDiagnostics ? 'danger' : 'warning'} title={t('applicationsPage.facilityRecordSummary')}>
                <ul className="fac-rp-list">
                  {diagnostics.map((item, index) => (
                    <li key={`${item.code}-${index}`} className="fac-rp-inline">
                      <Badge tone={item.severity === 'error' ? 'danger' : item.severity === 'warning' ? 'warning' : 'info'}>
                        {item.severity}
                      </Badge>
                      <span>{item.message}</span>
                    </li>
                  ))}
                </ul>
              </InfoBar>
            ) : null}

            <SectionCard title={t('applicationsPage.facilityRecordIdentity')} description={t('applicationsPage.facilityRecordIdentityHint')}>
              <div className="fac-stack">
                <div className="fac-form-grid fac-form-grid--two">
                  <FormField label={t('applicationsPage.domain')} error={errors.domain ? t(errors.domain) : undefined} required>
                    <Input
                      value={draft.domain}
                      placeholder="example.com"
                      autoComplete="off"
                      spellCheck={false}
                      invalid={Boolean(errors.domain)}
                      disabled={Boolean(saving)}
                      onChange={(event) => update({ domain: event.target.value })}
                    />
                  </FormField>
                  <dl className="fac-rp-kv">
                    <dt>{t('applicationsPage.facilityRecordVersion')}</dt>
                    <dd>{recordId ? `v${record?.version ?? draft.version ?? '—'}` : t('applicationsPage.facilityRecordNewVersion')}</dd>
                  </dl>
                </div>
                {renameHint ? <InfoBar tone="info">{renameHint}</InfoBar> : null}
              </div>
            </SectionCard>

            <SectionCard title={t('applicationsPage.facilityRecordOrigins')} description={t('applicationsPage.facilityRecordOriginsHint')}>
              {gatewayIds.length === 0 ? (
                <EmptyState
                  icon={<span aria-hidden="true">!</span>}
                  title={t('applicationsPage.facilityRecordNoGateways')}
                  description={t('applicationsPage.facilityRecordNoGatewaysHint')}
                />
              ) : (
                <div className="fac-stack">
                  <MultiServerPicker
                    label={t('applicationsPage.facilityRecordOrigins')}
                    servers={gatewayServers}
                    selected={draft.originServerIds}
                    extraNames={gatewayNames}
                    disabled={Boolean(saving)}
                    onChange={(next) => update({ originServerIds: next })}
                    emptyHint={t('applicationsPage.facilityRecordNoGatewaysHint')}
                  />
                  {errors.originServerIds ? <p className="fac-rp-error">{t(errors.originServerIds)}</p> : null}
                </div>
              )}
            </SectionCard>

            <SectionCard title={t('applicationsPage.anyAccess')} description={t('applicationsPage.anyAccessHint')}>
              <div className="fac-stack">
                <Checkbox
                  checked={Boolean(draft.anyAccess.enabled)}
                  disabled={Boolean(saving)}
                  onChange={(event) => updateAnyAccess({ enabled: event.target.checked })}
                  label={t('applicationsPage.anyAccess')}
                />
                {draft.anyAccess.enabled ? (
                  <>
                    <FormField label={t('applicationsPage.anyAccessRelayScope')}>
                      <MultiServerPicker
                        label={t('applicationsPage.anyAccessRelayScope')}
                        servers={relayServerDtos}
                        selected={draft.anyAccess.relayServerIds ?? []}
                        disabled={Boolean(saving)}
                        onChange={(next) => updateAnyAccess({ relayServerIds: next })}
                        emptyHint={t('applicationsPage.anyAccessNoRelayServers')}
                      />
                    </FormField>
                    <Checkbox
                      checked={Boolean(draft.anyAccess.originNoServe)}
                      disabled={Boolean(saving)}
                      onChange={(event) => updateAnyAccess({ originNoServe: event.target.checked })}
                      label={t('applicationsPage.anyAccessOriginNoServe')}
                      description={t('applicationsPage.anyAccessOriginNoServeHint')}
                    />
                  </>
                ) : null}
              </div>
            </SectionCard>

            <SectionCard
              title={t('applicationsPage.facilityRecordPaths')}
              description={t('applicationsPage.facilityRecordPathsHint')}
              actions={
                <Button size="sm" variant="secondary" icon={<Plus size={14} aria-hidden="true" />} disabled={Boolean(saving)} onClick={addPath}>
                  {t('applicationsPage.addProxyRule')}
                </Button>
              }
            >
              <div className="fac-stack">
                {draft.paths.length === 0 ? (
                  <EmptyState
                    icon={<span aria-hidden="true">/</span>}
                    title={t('applicationsPage.facilityRecordNoPaths')}
                    description={t('applicationsPage.noPathsHint')}
                  />
                ) : (
                  draft.paths.map((path, index) => {
                    const pe = pathErrors[index] ?? {};
                    const ruleType = path.ruleType || 'static';
                    return (
                      <div key={index} className="fac-rp-rule">
                        <div className="fac-rp-card__head">
                          <strong>
                            {t('applicationsPage.facilityRecordPaths')} #{index + 1}
                          </strong>
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={<Trash2 size={14} aria-hidden="true" />}
                            disabled={Boolean(saving)}
                            onClick={() => removePath(index)}
                          >
                            {t('common.delete')}
                          </Button>
                        </div>
                        <div className="fac-form-grid fac-form-grid--two">
                          <FormField label={t('applicationsPage.facilityRecordPathLabel')} error={pe.path ? t(pe.path) : undefined} required>
                            <Input
                              value={path.path}
                              placeholder="/"
                              spellCheck={false}
                              invalid={Boolean(pe.path)}
                              disabled={Boolean(saving)}
                              onChange={(event) => updatePath(index, { path: event.target.value })}
                            />
                          </FormField>
                          <FormField label={t('applicationsPage.facilityRecordRuleType')}>
                            <Select
                              value={ruleType}
                              disabled={Boolean(saving)}
                              onChange={(event) => changeRuleType(index, event.target.value as StaticRuleType)}
                              options={[
                                { value: 'static', label: t('applicationsPage.routeType.static') },
                                { value: 'redirect', label: t('applicationsPage.routeType.redirect') },
                                { value: 'proxy_pass', label: t('applicationsPage.routeType.proxy_pass') },
                              ]}
                            />
                          </FormField>
                          {ruleType === 'static' ? (
                            <>
                              <FormField label={t('applicationsPage.sourceType')}>
                                <Select
                                  value={path.sourceType || 'uploaded_file'}
                                  disabled={Boolean(saving)}
                                  onChange={(event) => updatePath(index, { sourceType: event.target.value })}
                                  options={[
                                    { value: 'uploaded_file', label: t('applicationsPage.sourceType.uploaded_file') },
                                    { value: 'uploaded_bundle', label: t('applicationsPage.sourceType.uploaded_bundle') },
                                  ]}
                                />
                              </FormField>
                              <FormField label={t('applicationsPage.assetReferenceName')} error={pe.asset ? t(pe.asset) : undefined} required>
                                <Select
                                  value={path.assetName ?? ''}
                                  placeholder={t('applicationsPage.noAssets')}
                                  invalid={Boolean(pe.asset)}
                                  disabled={Boolean(saving)}
                                  onChange={(event) => updatePath(index, { assetName: event.target.value })}
                                  options={assetNames.map((name) => ({ value: name, label: name }))}
                                />
                              </FormField>
                            </>
                          ) : null}
                          {ruleType === 'redirect' ? (
                            <>
                              <FormField label={t('applicationsPage.redirectUrl')} error={pe.redirectUrl ? t(pe.redirectUrl) : undefined} required>
                                <Input
                                  value={path.redirectUrl ?? ''}
                                  placeholder="https://example.com/new"
                                  spellCheck={false}
                                  invalid={Boolean(pe.redirectUrl)}
                                  disabled={Boolean(saving)}
                                  onChange={(event) => updatePath(index, { redirectUrl: event.target.value })}
                                />
                              </FormField>
                              <FormField label={t('applicationsPage.redirectCode')}>
                                <Select
                                  value={String(path.redirectCode || 301)}
                                  disabled={Boolean(saving)}
                                  onChange={(event) => updatePath(index, { redirectCode: Number(event.target.value) })}
                                  options={[301, 302, 307, 308].map((code) => ({ value: String(code), label: String(code) }))}
                                />
                              </FormField>
                            </>
                          ) : null}
                          {ruleType === 'proxy_pass' ? (
                            <>
                              <FormField label={t('applicationsPage.proxyUrl')} error={pe.proxyUrl ? t(pe.proxyUrl) : undefined} required>
                                <Input
                                  value={path.proxyUrl ?? ''}
                                  placeholder="http://127.0.0.1:8080"
                                  spellCheck={false}
                                  invalid={Boolean(pe.proxyUrl)}
                                  disabled={Boolean(saving)}
                                  onChange={(event) => updatePath(index, { proxyUrl: event.target.value })}
                                />
                              </FormField>
                              <FormField label={t('proxySecurity.proxySourceMode')}>
                                <Select
                                  value={path.proxySourceMode === 'hide_source' ? 'hide_source' : 'preserve_source'}
                                  disabled={Boolean(saving)}
                                  onChange={(event) => updatePath(index, { proxySourceMode: event.target.value })}
                                  options={[
                                    { value: 'preserve_source', label: t('proxySecurity.proxySourcePreserve') },
                                    { value: 'hide_source', label: t('proxySecurity.proxySourceHide') },
                                  ]}
                                />
                              </FormField>
                              <ProxyRuleAdvanced
                                index={index}
                                form={advancedDrafts[index] ?? readProxyAdvanced(path.options)}
                                errors={pe as ProxyAdvancedErrors}
                                expanded={Boolean(expandedAdvanced[index])}
                                disabled={Boolean(saving)}
                                onToggle={() => setExpandedAdvanced((prev) => ({ ...prev, [index]: !prev[index] }))}
                                onChange={(next) => updatePathOptions(index, next)}
                                onHeaderChange={(direction, headerIndex, patch) => updateHeader(index, direction, headerIndex, patch)}
                                onHeaderAdd={(direction) => addHeader(index, direction)}
                                onHeaderRemove={(direction, headerIndex) => removeHeader(index, direction, headerIndex)}
                              />
                            </>
                          ) : null}
                        </div>
                      </div>
                    );
                  })
                )}
                {errors.paths ? <p className="fac-rp-error">{t(errors.paths)}</p> : null}
              </div>
            </SectionCard>

            <SectionCard title={t('applicationsPage.facilityRecordAssets')} description={t('applicationsPage.facilityRecordAssetsHint')}>
              <div className="fac-stack">
                {assets.length === 0 && pendingAssets.length === 0 ? (
                  <p className="fac-muted">{t('applicationsPage.noAssetsHint')}</p>
                ) : (
                  <ul className="fac-rp-list">
                    {assets.map((asset) => {
                      const override = pendingByName.get(asset.name);
                      const display = override ?? asset;
                      const editable = isEditableTextAsset(display);
                      return (
                        <li key={`committed-${asset.name}`} className="fac-rp-asset fac-rp-inline">
                          <span>
                            <strong>{asset.name}</strong>{' '}
                            <span className="fac-muted">
                              {display.filename} · {formatSize(display.size)}
                              {override ? ` · ${t('applicationsPage.facilityRecordPendingUpload')}` : ''}
                            </span>
                          </span>
                          <span className="fac-actions">
                            {editable ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                icon={<Pencil size={14} aria-hidden="true" />}
                                loading={editingAssetKey === asset.name}
                                disabled={Boolean(saving)}
                                onClick={() => void openEditAsset(display)}
                              >
                                {t('common.edit')}
                              </Button>
                            ) : null}
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<Upload size={14} aria-hidden="true" />}
                              disabled={Boolean(saving)}
                              onClick={() => triggerReplaceAsset(display)}
                            >
                              {t('appsUi.asset.replace')}
                            </Button>
                            {recordId || override ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                icon={<Download size={14} aria-hidden="true" />}
                                loading={downloadingAssetKey === asset.name}
                                onClick={() => void downloadAsset(display)}
                              >
                                {t('applicationsPage.facilityRecordDownload')}
                              </Button>
                            ) : null}
                            {override ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                icon={<X size={14} aria-hidden="true" />}
                                disabled={Boolean(saving)}
                                onClick={() => removePendingAsset(asset.name)}
                              >
                                {t('appsUi.asset.revert')}
                              </Button>
                            ) : null}
                          </span>
                        </li>
                      );
                    })}
                    {pendingAssets
                      .filter((asset) => !assets.some((committed) => committed.name === asset.name))
                      .map((asset) => {
                        const editable = isEditableTextAsset(asset);
                        return (
                          <li key={`pending-${asset.name}`} className="fac-rp-asset fac-rp-inline">
                            <span>
                              <strong>{asset.name}</strong>{' '}
                              <span className="fac-muted">
                                {asset.filename} · {formatSize(asset.size)} · {t('applicationsPage.facilityRecordPendingUpload')}
                              </span>
                            </span>
                            <span className="fac-actions">
                              {editable ? (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  icon={<Pencil size={14} aria-hidden="true" />}
                                  loading={editingAssetKey === asset.name}
                                  disabled={Boolean(saving)}
                                  onClick={() => void openEditAsset(asset)}
                                >
                                  {t('common.edit')}
                                </Button>
                              ) : null}
                              <Button
                                size="sm"
                                variant="ghost"
                                icon={<Upload size={14} aria-hidden="true" />}
                                disabled={Boolean(saving)}
                                onClick={() => triggerReplaceAsset(asset)}
                              >
                                {t('appsUi.asset.replace')}
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                icon={<Download size={14} aria-hidden="true" />}
                                loading={downloadingAssetKey === asset.name}
                                onClick={() => void downloadAsset(asset)}
                              >
                                {t('applicationsPage.facilityRecordDownload')}
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                icon={<X size={14} aria-hidden="true" />}
                                disabled={Boolean(saving)}
                                onClick={() => removePendingAsset(asset.name)}
                              >
                                {t('common.delete')}
                              </Button>
                            </span>
                          </li>
                        );
                      })}
                  </ul>
                )}

                <input
                  ref={replaceFileInputRef}
                  type="file"
                  hidden
                  onChange={(event) => {
                    const file = event.target.files?.[0] ?? null;
                    handleReplaceFileChange(file);
                    event.target.value = '';
                  }}
                />

                <div className="fac-rp-rule">
                  <strong>{t('applicationsPage.uploadAssetTitle')}</strong>
                  <div className="fac-form-grid fac-form-grid--two">
                    <FormField label={t('applicationsPage.assetReferenceName')} hint={t('applicationsPage.assetReferenceNameHint')} error={assetError || undefined}>
                      <Input
                        value={assetName}
                        placeholder={t('applicationsPage.assetReferenceName')}
                        spellCheck={false}
                        invalid={Boolean(assetError)}
                        disabled={Boolean(saving)}
                        onChange={(event) => {
                          setAssetName(event.target.value);
                          setAssetError('');
                        }}
                      />
                    </FormField>
                    <FormField label={t('applicationsPage.facilityRecordAssetKind')}>
                      <Select
                        value={assetKind}
                        disabled={Boolean(saving)}
                        onChange={(event) => setAssetKind(event.target.value === 'uploaded_bundle' ? 'uploaded_bundle' : 'uploaded_file')}
                        options={[
                          { value: 'uploaded_file', label: t('applicationsPage.sourceType.uploaded_file') },
                          { value: 'uploaded_bundle', label: t('applicationsPage.sourceType.uploaded_bundle') },
                        ]}
                      />
                    </FormField>
                    <FormField label={t('applicationsPage.facilityRecordAssetFile')}>
                      <input
                        ref={fileInputRef}
                        type="file"
                        className="fac-rp-file"
                        disabled={Boolean(saving)}
                        aria-label={t('applicationsPage.facilityRecordAssetFile')}
                        onChange={(event) => {
                          const file = event.target.files?.[0] ?? null;
                          setAssetFile(file);
                          setAssetError('');
                          if (file && !assetName.trim()) {
                            setAssetName(file.name.replace(/\.[^.]+$/, '') || file.name);
                          }
                        }}
                      />
                    </FormField>
                  </div>
                  <div className="fac-actions">
                    <Button size="sm" variant="secondary" icon={<Upload size={14} aria-hidden="true" />} disabled={Boolean(saving)} onClick={addPendingAsset}>
                      {t('applicationsPage.uploadAsset')}
                    </Button>
                    <Button size="sm" variant="secondary" icon={<FileText size={14} aria-hidden="true" />} disabled={Boolean(saving)} onClick={openNewTextAsset}>
                      {t('applicationsPage.newTextFile')}
                    </Button>
                  </div>
                </div>
              </div>
            </SectionCard>

            <SectionCard title={t('applicationsPage.transport.title')} description={t('applicationsPage.transport.hint')}>
              <div className="fac-stack">
                <div className="fac-rp-inline">
                  <Switch
                    checked={httpsSwitchOn}
                    onChange={(checked) =>
                      update(checked ? { httpsEnabled: true } : { httpsEnabled: false, authEnabled: false })
                    }
                    label={t('applicationsPage.transport.https')}
                    disabled={Boolean(saving)}
                  />
                  <Switch
                    checked={draft.http2Enabled !== false}
                    onChange={(checked) => update({ http2Enabled: checked })}
                    label={t('applicationsPage.transport.http2')}
                    disabled={Boolean(saving) || !httpsSwitchOn}
                  />
                  <Switch
                    checked={draft.http3Enabled === true}
                    onChange={(checked) => update({ http3Enabled: checked })}
                    label={t('applicationsPage.transport.http3')}
                    description={t('applicationsPage.transport.http3Hint')}
                    disabled={Boolean(saving) || !httpsSwitchOn}
                  />
                </div>
                {!httpsSwitchOn ? (
                  <InfoBar tone="warning">
                    {certName
                      ? t('applicationsPage.transport.httpsDisabledWithCertificate', { name: certName })
                      : t('applicationsPage.transport.httpsDisabled')}
                  </InfoBar>
                ) : !effectiveHttps ? (
                  <InfoBar tone="warning">{t('applicationsPage.transport.noCertificate')}</InfoBar>
                ) : null}

                <div className="fac-form-grid fac-form-grid--two">
                  <FormField label={t('applicationsPage.transport.httpPortMode')} hint={t('applicationsPage.transport.httpPortModeHint')}>
                    <Select
                      value={draft.httpPortMode ?? ''}
                      disabled={Boolean(saving)}
                      onChange={(event) =>
                        update({ httpPortMode: event.target.value === 'serve' || event.target.value === 'redirect' ? event.target.value : '' })
                      }
                      options={[
                        { value: '', label: t('applicationsPage.transport.httpPortModeInherit') },
                        { value: 'serve', label: t('applicationsPage.transport.httpPortModeServe') },
                        { value: 'redirect', label: t('applicationsPage.transport.httpPortModeRedirect') },
                      ]}
                    />
                  </FormField>
                  <FormField label={t('applicationsPage.transport.hsts')} hint={t('applicationsPage.transport.hstsHint')}>
                    <Select
                      value={hstsMode}
                      disabled={Boolean(saving)}
                      onChange={(event) =>
                        update({
                          hstsEnabled: event.target.value === 'on' ? true : event.target.value === 'off' ? false : undefined,
                        })
                      }
                      options={[
                        { value: '', label: t('applicationsPage.transport.hstsInherit') },
                        { value: 'on', label: t('applicationsPage.transport.hstsEnabled') },
                        { value: 'off', label: t('applicationsPage.transport.hstsDisabled') },
                      ]}
                    />
                  </FormField>
                  <FormField
                    label={t('applicationsPage.transport.clientMaxBodySize')}
                    hint={t('applicationsPage.transport.clientMaxBodySizeHint')}
                    error={errors.clientMaxBodySize ? t(errors.clientMaxBodySize) : undefined}
                  >
                    <Input
                      value={draft.clientMaxBodySize ?? ''}
                      placeholder={t('applicationsPage.transport.clientMaxBodySizePlaceholder')}
                      spellCheck={false}
                      invalid={Boolean(errors.clientMaxBodySize)}
                      disabled={Boolean(saving)}
                      onChange={(event) => update({ clientMaxBodySize: event.target.value })}
                    />
                  </FormField>
                </div>
                {draft.httpPortMode === 'redirect' && !effectiveHttps ? (
                  <InfoBar tone="warning">{t('applicationsPage.transport.httpPortModeRedirectNeedsHttps')}</InfoBar>
                ) : null}
                {hstsMode === 'on' && !effectiveHttps ? (
                  <InfoBar tone="warning">{t('applicationsPage.transport.hstsNeedsHttps')}</InfoBar>
                ) : null}
              </div>
            </SectionCard>

            <SectionCard title={t('gatewayAuth.sectionTitle')} description={t('gatewayAuth.sectionHint')}>
              <GatewayAuthSection
                value={draft}
                onChange={(patch) => update(patch)}
                effectiveHttps={effectiveHttps}
                disabled={Boolean(saving)}
                savedDomain={recordId && normalizedDomain === recordId ? recordId : undefined}
                error={errors.gatewayAuth ? t(errors.gatewayAuth) : undefined}
                onInvalidated={handleGatewayAuthInvalidated}
              />
            </SectionCard>

            <SectionCard title={t('proxySecurity.override.title')} description={t('proxySecurity.override.hint')}>
              <ProxySecurityOverrideFields
                value={draft.security}
                disabled={Boolean(saving)}
                onChange={(security) => update({ security })}
              />
            </SectionCard>

            <SectionCard title={t('applicationsPage.customDirectives.serverTitle')} description={t('applicationsPage.customDirectives.serverDescription')}>
              <FormField hint={t('applicationsPage.customDirectives.hint')} error={directiveError || undefined}>
                <textarea
                  className="fac-rp-textarea"
                  rows={4}
                  spellCheck={false}
                  value={directivesText}
                  placeholder={t('applicationsPage.customDirectives.placeholder')}
                  aria-invalid={Boolean(directiveError)}
                  disabled={Boolean(saving)}
                  onChange={(event) => {
                    setDirectivesText(event.target.value);
                    setDirectiveError('');
                    clearFeedback();
                  }}
                />
              </FormField>
            </SectionCard>

            <SectionCard>
              <div className="fac-actions">
                <Button
                  variant="primary"
                  icon={<Save size={14} aria-hidden="true" />}
                  loading={Boolean(saving)}
                  disabled={Boolean(saving) || !dirty}
                  onClick={() => void save()}
                >
                  {t('applicationsPage.facilityRecordSave')}
                </Button>
                <Button variant="secondary" disabled={Boolean(saving)} onClick={requestClose}>
                  {t('common.cancel')}
                </Button>
              </div>
            </SectionCard>
          </div>
        </div>
      )}

      <TextAssetDialog
        open={textDialog !== null}
        onClose={() => setTextDialog(null)}
        fileName={textDialog?.fileName ?? null}
        initialName={textDialog?.initialName ?? ''}
        initialContent={textDialog?.initialContent ?? ''}
        existingNames={assetNames}
        onSave={saveTextAsset}
      />

      <ConfirmDialog
        open={discardOpen}
        onOpenChange={(open) => {
          if (!open && !saving) setDiscardOpen(false);
        }}
        title={t('applicationsPage.facilityRecordDiscardTitle')}
        description={t('applicationsPage.facilityRecordDiscardDescription')}
        confirmLabel={t('applicationsPage.facilityRecordDiscardConfirm')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={Boolean(saving)}
        onConfirm={() => {
          setDiscardOpen(false);
          void discardSession().finally(onClose);
        }}
      />
    </FacilityLayout>
  );
}

export default RecordEditor;

interface ProxyRuleAdvancedProps {
  index: number;
  form: ProxyAdvancedForm;
  errors: ProxyAdvancedErrors;
  expanded: boolean;
  disabled: boolean;
  onToggle: () => void;
  onChange: (form: ProxyAdvancedForm) => void;
  onHeaderChange: (direction: 'requestHeaders' | 'responseHeaders', headerIndex: number, patch: Partial<HttpHeader>) => void;
  onHeaderAdd: (direction: 'requestHeaders' | 'responseHeaders') => void;
  onHeaderRemove: (direction: 'requestHeaders' | 'responseHeaders', headerIndex: number) => void;
}

/**
 * Collapsible per-rule HTTP options for a proxy_pass path. The section is
 * collapsed by default to keep the rule card compact, but auto-expands when
 * the loaded record already carries custom options so nothing is hidden.
 */
function ProxyRuleAdvanced({
  index,
  form,
  errors,
  expanded,
  disabled,
  onToggle,
  onChange,
  onHeaderChange,
  onHeaderAdd,
  onHeaderRemove,
}: ProxyRuleAdvancedProps) {
  const { t } = useI18n();
  const idBase = useId();
  const customized = countAdvancedSettings(buildProxyAdvanced(form));
  const headings: Array<{ key: keyof ProxyAdvancedForm; label: string; options: Array<{ value: string; label: string }> }> = [
    {
      key: 'gzipMode',
      label: t('applicationsPage.gzipMode'),
      options: [
        { value: 'inherit', label: t('applicationsPage.httpMode.inherit') },
        { value: 'on', label: t('applicationsPage.httpMode.on') },
        { value: 'off', label: t('applicationsPage.httpMode.off') },
      ],
    },
    {
      key: 'bufferingMode',
      label: t('applicationsPage.bufferingMode'),
      options: [
        { value: 'inherit', label: t('applicationsPage.httpMode.inherit') },
        { value: 'on', label: t('applicationsPage.httpMode.on') },
        { value: 'off', label: t('applicationsPage.httpMode.off') },
      ],
    },
    {
      key: 'webSocketMode',
      label: t('applicationsPage.webSocketMode'),
      options: [
        { value: 'auto', label: t('applicationsPage.httpMode.auto') },
        { value: 'on', label: t('applicationsPage.httpMode.on') },
        { value: 'off', label: t('applicationsPage.httpMode.off') },
      ],
    },
  ];
  const numericFields: Array<{
    key: 'clientMaxBodySizeMb' | 'connectTimeoutSeconds' | 'readTimeoutSeconds' | 'sendTimeoutSeconds';
    label: string;
    hint: string;
  }> = [
    {
      key: 'clientMaxBodySizeMb',
      label: t('applicationsPage.clientMaxBodySizeMb'),
      hint: t('applicationsPage.facilityRecordBodySizeHint', { max: String(10240) }),
    },
    {
      key: 'connectTimeoutSeconds',
      label: t('applicationsPage.connectTimeoutSeconds'),
      hint: t('applicationsPage.facilityRecordConnectTimeoutHint', { max: String(300) }),
    },
    {
      key: 'readTimeoutSeconds',
      label: t('applicationsPage.readTimeoutSeconds'),
      hint: t('applicationsPage.facilityRecordReadTimeoutHint', { max: String(3600) }),
    },
    {
      key: 'sendTimeoutSeconds',
      label: t('applicationsPage.sendTimeoutSeconds'),
      hint: t('applicationsPage.facilityRecordSendTimeoutHint', { max: String(3600) }),
    },
  ];
  const headerEditors: Array<{
    key: 'requestHeaders' | 'responseHeaders';
    label: string;
    placeholderName: string;
  }> = [
    { key: 'requestHeaders', label: t('applicationsPage.requestHeaders'), placeholderName: t('applicationsPage.headerName') },
    { key: 'responseHeaders', label: t('applicationsPage.responseHeaders'), placeholderName: t('applicationsPage.headerName') },
  ];
  return (
    <div className={`fac-rp-advanced${expanded ? ' fac-rp-advanced--open' : ''}`}>
      <Button
        size="sm"
        variant="ghost"
        className="fac-rp-advanced__toggle"
        aria-expanded={expanded}
        aria-controls={`${idBase}-panel`}
        icon={expanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
        disabled={disabled}
        onClick={onToggle}
      >
        {t('applicationsPage.advancedOptions')}
        {customized > 0 ? (
          <Badge tone="info">{t('applicationsPage.facilityRecordAdvancedCount', { count: String(customized) })}</Badge>
        ) : null}
        <span className="fac-rp-advanced__toggle-hint">
          {expanded ? t('applicationsPage.facilityRecordAdvancedCollapse') : t('applicationsPage.facilityRecordAdvancedExpand')}
        </span>
      </Button>
      {expanded ? (
        <div id={`${idBase}-panel`} className="fac-rp-advanced__panel">
          <p className="fac-muted fac-small">{t('applicationsPage.facilityRecordAdvancedHint')}</p>
          <div className="fac-form-grid fac-form-grid--three">
            {headings.map((field) => (
              <FormField key={field.key} label={field.label} htmlFor={`${idBase}-${field.key}`}>
                <Select
                  id={`${idBase}-${field.key}`}
                  value={String(form[field.key])}
                  disabled={disabled}
                  options={field.options}
                  onChange={(event) => onChange({ ...form, [field.key]: event.target.value } as ProxyAdvancedForm)}
                />
              </FormField>
            ))}
            {numericFields.map((field) => (
              <FormField
                key={field.key}
                label={field.label}
                htmlFor={`${idBase}-${field.key}`}
                hint={field.hint}
                error={errors[field.key] ? t(errors[field.key] as string) : undefined}
              >
                <Input
                  id={`${idBase}-${field.key}`}
                  value={form[field.key]}
                  inputMode="numeric"
                  placeholder={t('applicationsPage.httpMode.inherit')}
                  invalid={Boolean(errors[field.key])}
                  disabled={disabled}
                  onChange={(event) => onChange({ ...form, [field.key]: event.target.value })}
                />
              </FormField>
            ))}
          </div>
          {headerEditors.map((editor) => (
            <fieldset key={editor.key} className="fac-rp-headers">
              <legend>{editor.label}</legend>
              {form[editor.key].length === 0 ? (
                <p className="fac-muted fac-small">{t('applicationsPage.facilityRecordHeadersEmpty')}</p>
              ) : (
                <div className="fac-rp-header-list">
                  {form[editor.key].map((header, headerIndex) => (
                    <div key={headerIndex} className="fac-rp-header-row">
                      <Input
                        value={header.name}
                        aria-label={`${editor.placeholderName} ${headerIndex + 1}`}
                        placeholder={editor.placeholderName}
                        spellCheck={false}
                        invalid={Boolean(errors[editor.key])}
                        disabled={disabled}
                        onChange={(event) => onHeaderChange(editor.key, headerIndex, { name: event.target.value })}
                      />
                      <Input
                        value={header.value}
                        aria-label={`${t('applicationsPage.headerValue')} ${headerIndex + 1}`}
                        placeholder={t('applicationsPage.headerValue')}
                        spellCheck={false}
                        invalid={Boolean(errors[editor.key])}
                        disabled={disabled}
                        onChange={(event) => onHeaderChange(editor.key, headerIndex, { value: event.target.value })}
                      />
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<Trash2 size={14} aria-hidden="true" />}
                        aria-label={`${t('applicationsPage.facilityRecordHeaderRemove')} ${headerIndex + 1}`}
                        title={t('applicationsPage.facilityRecordHeaderRemove')}
                        disabled={disabled}
                        onClick={() => onHeaderRemove(editor.key, headerIndex)}
                      />
                    </div>
                  ))}
                </div>
              )}
              {errors[editor.key] ? (
                <p className="fac-rp-error" role="alert">
                  {t(errors[editor.key] as string)}
                </p>
              ) : null}
              <div>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Plus size={14} aria-hidden="true" />}
                  disabled={disabled}
                  onClick={() => onHeaderAdd(editor.key)}
                >
                  {t('applicationsPage.facilityRecordHeaderAdd')}
                </Button>
              </div>
            </fieldset>
          ))}
        </div>
      ) : null}
    </div>
  );
}
