import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  KeyRound,
  Play,
  RefreshCcw,
  RotateCcw,
  ShieldCheck,
  Trash2,
} from '@/icons';
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  EmptyState,
  InfoBar,
  Input,
  Select,
  Switch,
  Table,
  Textarea,
  Tabs,
  useErrorDialog,
  useToast,
} from '@/components/ui';
import { Page, PageHeader } from '@/components/layout/Page';
import { useI18n } from '@/i18n';
import { eventsApi } from '@/api/events';
import { keyAssetsApi } from '@/api/keyAssets';
import { settingsApi } from '@/api/settings';
import { systemApi, type VersionInfo } from '@/api/system';
import { useSessionStore } from '@/stores/session';
import type { KeyAssetDto, SystemCertificateDto } from '@/types/keyAssets';
import type {
  RuntimeAgentSettings,
  RuntimeAutoUpdateUpdate,
  RuntimeBrandingUpdate,
  RuntimeCertificatesUpdate,
  RuntimeGeneralUpdate,
  RuntimeSecurityUpdate,
  RuntimeSettings,
  ServerVariableDefinition,
} from '@/types/settings';
import {
  browserTimeZoneLabel,
  formatDateTime,
  localTimeOfDayToUtc,
  utcTimeOfDayToLocal,
} from '@/utils/datetime';
import AppearanceSection from './AppearanceSection';
import EventsSection from './EventsSection';
import {
  AutoSaveStatus,
  FieldError,
  SettingsCard,
  SettingsSection,
  useAutoSaveLabels,
} from './SettingsPrimitives';
import {
  formatServerVariables,
  isValidEmail,
  isValidScheduleTime,
  normalizeAgentBaseUrl,
  normalizePanelDomain,
  parseServerVariables,
  parseWholeNumber,
} from './validation';
import { useDebouncedAutoSave, type AutoSaveState } from './useDebouncedAutoSave';
import type { Locale } from '@/i18n';
import './settings.css';

const SECTION_KEYS = [
  'general',
  'appearance',
  'events',
  'security',
  'certificates',
  'agent',
  'auto-update',
  'system-certificates',
  'system',
] as const;
type SectionKey = (typeof SECTION_KEYS)[number];

const SECTION_KEY_NAMES: Record<SectionKey, string> = {
  general: 'runtime',
  appearance: 'appearance',
  events: 'events',
  security: 'security',
  certificates: 'certificates',
  agent: 'agent',
  'auto-update': 'autoUpdate',
  'system-certificates': 'systemCertificates',
  system: 'system',
};

type EditableSection = 'general' | 'security' | 'certificates' | 'agent' | 'auto-update' | 'system';

function isSectionKey(value: string): value is SectionKey {
  return (SECTION_KEYS as readonly string[]).includes(value);
}

interface FormState {
  containerReportIntervalSeconds: string;
  tokenExpiration: string;
  language: Locale;
  logLevel: string;
  remoteCommandTimeoutSeconds: string;
  loginMaxFailuresPerHour: string;
  sshAccessSuccessRetentionDays: string;
  sshAccessFailureRetentionDays: string;
  reconcileTraceEnabled: boolean;
  loginTitle: string;
  loginSubtitle: string;
  certificateEmail: string;
  dnsPropagationDelaySeconds: string;
  panelDomain: string;
  panelTlsCertificateId: string;
  agentDownloadBaseUrl: string;
  agentDownloadVerifyTls: boolean;
  agentTransferTimeoutSeconds: string;
  autoUpdateAppsEnabled: boolean;
  autoUpdatePackagesEnabled: boolean;
  autoUpdatePackagesMode: 'security' | 'all';
  autoUpdateScheduleTime: string;
  variablesText: string;
}

type FieldKey = keyof FormState;

const EMPTY_FORM: FormState = {
  containerReportIntervalSeconds: '30',
  tokenExpiration: '1d',
  language: 'en',
  logLevel: 'info',
  remoteCommandTimeoutSeconds: '45',
  loginMaxFailuresPerHour: '3',
  sshAccessSuccessRetentionDays: '30',
  sshAccessFailureRetentionDays: '3',
  reconcileTraceEnabled: false,
  loginTitle: '',
  loginSubtitle: '',
  certificateEmail: '',
  dnsPropagationDelaySeconds: '30',
  panelDomain: 'localhost',
  panelTlsCertificateId: 'panel-tls',
  agentDownloadBaseUrl: '',
  agentDownloadVerifyTls: false,
  agentTransferTimeoutSeconds: '120',
  autoUpdateAppsEnabled: false,
  autoUpdatePackagesEnabled: false,
  autoUpdatePackagesMode: 'security',
  autoUpdateScheduleTime: '04:00',
  variablesText: '',
};

const SECTION_FIELDS: Record<EditableSection, FieldKey[]> = {
  general: ['containerReportIntervalSeconds', 'language', 'logLevel', 'reconcileTraceEnabled'],
  security: [
    'tokenExpiration',
    'remoteCommandTimeoutSeconds',
    'loginMaxFailuresPerHour',
    'sshAccessSuccessRetentionDays',
    'sshAccessFailureRetentionDays',
  ],
  certificates: ['panelDomain', 'panelTlsCertificateId', 'certificateEmail', 'dnsPropagationDelaySeconds'],
  agent: ['agentDownloadBaseUrl', 'agentDownloadVerifyTls', 'agentTransferTimeoutSeconds'],
  'auto-update': [
    'autoUpdateAppsEnabled',
    'autoUpdatePackagesEnabled',
    'autoUpdatePackagesMode',
    'autoUpdateScheduleTime',
  ],
  system: ['loginTitle', 'loginSubtitle'],
};

/** Certificate-section fields whose errors stay hidden until the section is touched. */
const CERTIFICATE_FIELDS: FieldKey[] = ['panelDomain', 'panelTlsCertificateId', 'certificateEmail', 'dnsPropagationDelaySeconds'];

function fieldsFromRuntime(settings: RuntimeSettings): FormState {
  const autoUpdate = settings.autoUpdate;
  return {
    containerReportIntervalSeconds: String(settings.containerReportIntervalSeconds ?? ''),
    tokenExpiration: settings.tokenExpiration ?? '1d',
    language: settings.language === 'zh-CN' ? 'zh-CN' : 'en',
    logLevel: settings.logLevel ?? 'info',
    remoteCommandTimeoutSeconds: String(settings.remoteCommandTimeoutSeconds ?? ''),
    loginMaxFailuresPerHour: String(settings.loginMaxFailuresPerHour ?? 3),
    sshAccessSuccessRetentionDays: String(settings.sshAccess?.successRetentionDays ?? 30),
    sshAccessFailureRetentionDays: String(settings.sshAccess?.failureRetentionDays ?? 3),
    reconcileTraceEnabled: Boolean(settings.reconcileTraceEnabled),
    loginTitle: settings.branding?.loginTitle ?? '',
    loginSubtitle: settings.branding?.loginSubtitle ?? '',
    certificateEmail: settings.certificates?.email ?? '',
    dnsPropagationDelaySeconds: String(settings.certificates?.dnsPropagationDelaySeconds ?? 30),
    panelDomain: settings.panel?.domain ?? 'localhost',
    panelTlsCertificateId: settings.panel?.tlsCertificateId || 'panel-tls',
    agentDownloadBaseUrl: settings.agent?.downloadBaseUrl ?? '',
    agentDownloadVerifyTls: Boolean(settings.agent?.downloadVerifyTls),
    agentTransferTimeoutSeconds: String(settings.agent?.transferTimeoutSeconds ?? 120),
    autoUpdateAppsEnabled: autoUpdate?.appsEnabled ?? false,
    autoUpdatePackagesEnabled: autoUpdate?.packagesEnabled ?? false,
    autoUpdatePackagesMode: autoUpdate?.packagesMode === 'all' ? 'all' : 'security',
    autoUpdateScheduleTime: utcTimeOfDayToLocal(autoUpdate?.scheduleTime || '04:00'),
    variablesText: '',
  };
}

function errorText(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return fallback;
}

function fixedWhole(raw: string, min: number, max?: number): number | null {
  const parsed = parseWholeNumber(raw);
  if (parsed === null || parsed < min) return null;
  if (max !== undefined && parsed > max) return null;
  return parsed;
}

interface ValidatedForm {
  errors: Partial<Record<FieldKey, string>>;
  interval: number | null;
  timeout: number | null;
  maxFailures: number | null;
  sshSuccess: number | null;
  sshFailure: number | null;
  dnsDelay: number | null;
  agentTimeout: number | null;
  domain: { value: string; valid: boolean };
  email: string;
  agentUrl: { value: string; valid: boolean };
  scheduleValid: boolean;
  scheduleUtc: string;
  variables: ServerVariableDefinition[];
}

interface ConfirmState {
  kind: 'jwt' | 'clear' | 'run' | 'cert';
  certificateId?: string;
  certificateName?: string;
}

const EDITABLE_AUTO_STATES: AutoSaveState[] = ['pending', 'saving', 'invalid', 'error'];

function runStatusTone(status?: string): 'neutral' | 'info' | 'success' | 'warning' | 'danger' {
  switch (status) {
    case 'running':
    case 'queued':
      return 'info';
    case 'succeeded':
    case 'success':
      return 'success';
    case 'failed':
    case 'error':
      return 'danger';
    case 'partial':
    case 'warning':
      return 'warning';
    default:
      return 'neutral';
  }
}

function certStatusTone(status?: string): 'neutral' | 'success' | 'warning' | 'danger' {
  switch (status) {
    case 'valid':
      return 'success';
    case 'expired':
      return 'danger';
    case 'expiring':
    case 'expiring_soon':
    case 'warning':
    case 'renewing':
      return 'warning';
    default:
      return 'neutral';
  }
}

/**
 * Settings page (UI-SET-001 / UI-SET-014 / SM-05): one layer of top tabs driven
 * by `/settings/:section`, auto-saved form sections (500ms debounce, per-section
 * serialization, inline saved/invalid/error + retry), explicit confirmations
 * for dangerous and discrete actions, and an actual refresh from the server.
 */
export default function SettingsPage() {
  const { t, locale, setLocale } = useI18n();
  const navigate = useNavigate();
  const params = useParams<{ section?: string }>();
  const session = useSessionStore();
  const reportError = useErrorDialog();
  const toast = useToast();
  const labels = useAutoSaveLabels();

  const rawSection = params.section ?? '';
  const activeSection: SectionKey = isSectionKey(rawSection) ? rawSection : 'general';

  const [runtime, setRuntime] = useState<RuntimeSettings | null>(null);
  const [version, setVersion] = useState<VersionInfo | null>(null);
  const [versionError, setVersionError] = useState('');
  const [serverVariables, setServerVariables] = useState<ServerVariableDefinition[]>([]);
  const [variablesError, setVariablesError] = useState('');
  const [systemCertificates, setSystemCertificates] = useState<SystemCertificateDto[]>([]);
  const [certsLoading, setCertsLoading] = useState(false);
  const [certsError, setCertsError] = useState('');
  const [tlsCertificates, setTlsCertificates] = useState<KeyAssetDto[]>([]);
  const [tlsError, setTlsError] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState('');
  const [autoRunTaskId, setAutoRunTaskId] = useState('');
  const [runWatch, setRunWatch] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [revision, setRevision] = useState(0);
  const [certTouched, setCertTouched] = useState(false);

  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const formRef = useRef<FormState>(EMPTY_FORM);
  const runtimeRef = useRef<RuntimeSettings | null>(null);
  const localeRef = useRef<Locale>(locale);
  localeRef.current = locale;
  const tRef = useRef(t);
  tRef.current = t;
  const reportErrorRef = useRef(reportError);
  reportErrorRef.current = reportError;
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const requestSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  // Redirect unknown sections to the canonical URL.
  useEffect(() => {
    if (!isSectionKey(rawSection)) navigate('/settings/general', { replace: true });
  }, [rawSection, navigate]);

  // Each section returns to its top when the tab changes.
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [activeSection]);

  function commitForm(next: FormState) {
    formRef.current = next;
    setForm(next);
  }

  function commitRuntime(settings: RuntimeSettings) {
    runtimeRef.current = settings;
    setRuntime(settings);
  }

  function applyRuntime(settings: RuntimeSettings) {
    commitRuntime(settings);
    commitForm({ ...fieldsFromRuntime(settings), variablesText: formRef.current.variablesText });
    const nextLocale: Locale = settings.language === 'zh-CN' ? 'zh-CN' : 'en';
    if (nextLocale !== localeRef.current) setLocale(nextLocale);
  }

  function applySectionFields(settings: RuntimeSettings, section: EditableSection) {
    const fresh = fieldsFromRuntime(settings);
    const next = { ...formRef.current };
    for (const key of SECTION_FIELDS[section]) {
      (next as Record<string, unknown>)[key] = fresh[key];
    }
    commitForm(next);
  }

  // ---- Auto-save controllers (one per section, each serialized) -------------

  function onSaveFailed(errorValue: unknown) {
    reportErrorRef.current(tRef.current('settingsPage.autoSave.failed'), errorValue);
  }

  const generalSave = useDebouncedAutoSave<RuntimeGeneralUpdate, RuntimeSettings>({
    save: (payload) => settingsApi.updateGeneral(payload),
    onSaved: (updated, _payload, meta) => {
      commitRuntime(updated);
      if (!meta.queued) {
        applySectionFields(updated, 'general');
        const nextLocale: Locale = updated.language === 'zh-CN' ? 'zh-CN' : 'en';
        if (nextLocale !== localeRef.current) setLocale(nextLocale);
      }
    },
    onFailed: (errorValue, payload) => {
      onSaveFailed(errorValue);
      const persisted = runtimeRef.current?.language === 'zh-CN' ? 'zh-CN' : 'en';
      if (payload.language !== persisted && formRef.current.language === payload.language) setLocale(persisted);
    },
  });

  const securitySave = useDebouncedAutoSave<RuntimeSecurityUpdate, RuntimeSettings>({
    save: (payload) => settingsApi.updateSecurity(payload),
    onSaved: (updated, _payload, meta) => {
      commitRuntime(updated);
      if (!meta.queued) applySectionFields(updated, 'security');
    },
    onFailed: onSaveFailed,
  });

  const certificatesSave = useDebouncedAutoSave<RuntimeCertificatesUpdate, RuntimeSettings>({
    save: (payload) => settingsApi.updateCertificates(payload),
    onSaved: (updated, _payload, meta) => {
      commitRuntime(updated);
      if (!meta.queued) applySectionFields(updated, 'certificates');
    },
    onFailed: onSaveFailed,
  });

  const agentSave = useDebouncedAutoSave<RuntimeAgentSettings, RuntimeSettings>({
    save: (payload) => settingsApi.updateAgent(payload),
    onSaved: (updated, _payload, meta) => {
      commitRuntime(updated);
      if (!meta.queued) applySectionFields(updated, 'agent');
    },
    onFailed: onSaveFailed,
  });

  const brandingSave = useDebouncedAutoSave<RuntimeBrandingUpdate, RuntimeSettings>({
    save: (payload) => settingsApi.updateBranding(payload),
    onSaved: (updated, _payload, meta) => {
      commitRuntime(updated);
      if (!meta.queued) applySectionFields(updated, 'system');
    },
    onFailed: onSaveFailed,
  });

  const autoUpdateSave = useDebouncedAutoSave<RuntimeAutoUpdateUpdate, RuntimeSettings>({
    save: (payload) => settingsApi.updateAutoUpdate(payload),
    onSaved: (updated, _payload, meta) => {
      commitRuntime(updated);
      if (!meta.queued) applySectionFields(updated, 'auto-update');
    },
    onFailed: onSaveFailed,
  });

  const variablesSave = useDebouncedAutoSave<ServerVariableDefinition[], ServerVariableDefinition[]>({
    save: (definitions) => settingsApi.updateServerVariables(definitions),
    onSaved: (result, _payload, meta) => {
      setServerVariables(result);
      if (!meta.queued) {
        commitForm({ ...formRef.current, variablesText: formatServerVariables(result) });
      }
    },
    onFailed: onSaveFailed,
  });

  const controllersRef = useRef<
    Array<{ status: AutoSaveState; cancel: () => void; dispose: () => void; flush: () => Promise<void> }>
  >([]);
  controllersRef.current = [generalSave, securitySave, certificatesSave, agentSave, brandingSave, autoUpdateSave, variablesSave];

  // ---- Validation -----------------------------------------------------------

  function validate(f: FormState): ValidatedForm {
    const errors: Partial<Record<FieldKey, string>> = {};
    const whole = (
      key: FieldKey,
      raw: string,
      min: number,
      max?: number,
    ): number | null => {
      const value = raw.trim();
      if (!value) {
        errors[key] = t('settingsPage.validation.required');
        return null;
      }
      const parsed = parseWholeNumber(value);
      if (parsed === null) {
        errors[key] = t('settingsPage.validation.wholeNumber');
        return null;
      }
      if (parsed < min) {
        errors[key] = t('settingsPage.validation.min', { min });
        return null;
      }
      if (max !== undefined && parsed > max) {
        errors[key] = t('settingsPage.validation.max', { max });
        return null;
      }
      return parsed;
    };

    const interval = whole('containerReportIntervalSeconds', f.containerReportIntervalSeconds, 1);
    const timeout = whole('remoteCommandTimeoutSeconds', f.remoteCommandTimeoutSeconds, 1);
    const maxFailures = whole('loginMaxFailuresPerHour', f.loginMaxFailuresPerHour, 1, 100);
    const sshSuccess = whole('sshAccessSuccessRetentionDays', f.sshAccessSuccessRetentionDays, 1, 3650);
    const sshFailure = whole('sshAccessFailureRetentionDays', f.sshAccessFailureRetentionDays, 1, 3650);
    const dnsDelay = whole('dnsPropagationDelaySeconds', f.dnsPropagationDelaySeconds, 0);
    const agentTimeout = whole('agentTransferTimeoutSeconds', f.agentTransferTimeoutSeconds, 60, 3600);

    const domain = normalizePanelDomain(f.panelDomain);
    if (!f.panelDomain.trim()) errors.panelDomain = t('settingsPage.validation.required');
    else if (!domain.valid) errors.panelDomain = t('settingsPage.validation.panelDomain');

    const email = f.certificateEmail.trim();
    if (!email) errors.certificateEmail = t('settingsPage.validation.required');
    else if (!isValidEmail(email)) errors.certificateEmail = t('settingsPage.validation.email');

    const agentUrl = normalizeAgentBaseUrl(f.agentDownloadBaseUrl);
    if (!agentUrl.valid) errors.agentDownloadBaseUrl = t('settingsPage.validation.agentBaseUrl');

    const scheduleRaw = f.autoUpdateScheduleTime.trim();
    const scheduleValid = isValidScheduleTime(scheduleRaw);
    if (!scheduleRaw) errors.autoUpdateScheduleTime = t('settingsPage.validation.required');
    else if (!scheduleValid) errors.autoUpdateScheduleTime = t('settingsPage.validation.scheduleTime');

    if (!f.loginTitle.trim()) errors.loginTitle = t('settingsPage.validation.loginTitleRequired');

    const parsedVariables = parseServerVariables(f.variablesText);
    if (parsedVariables.error) {
      if (parsedVariables.error.kind === 'duplicate') {
        errors.variablesText = t('settingsPage.validation.variablesDuplicate', {
          line: parsedVariables.error.line,
          key: parsedVariables.error.key,
        });
      } else {
        errors.variablesText = t('settingsPage.validation.variablesSyntax', { line: parsedVariables.error.line });
      }
    }

    return {
      errors,
      interval,
      timeout,
      maxFailures,
      sshSuccess,
      sshFailure,
      dnsDelay,
      agentTimeout,
      domain,
      email,
      agentUrl,
      scheduleValid,
      scheduleUtc: scheduleValid ? localTimeOfDayToUtc(scheduleRaw) : '',
      variables: parsedVariables.error ? [] : parsedVariables.definitions,
    };
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const validated = useMemo(() => validate(form), [form, t]);
  const errors = validated.errors;

  // ---- Collectors (read the live form ref) ----------------------------------

  function collectGeneral(): RuntimeGeneralUpdate | null {
    const f = formRef.current;
    const v = validate(f);
    if (v.interval === null) return null;
    return {
      containerReportIntervalSeconds: v.interval,
      language: f.language,
      logLevel: f.logLevel,
      reconcileTraceEnabled: f.reconcileTraceEnabled,
    };
  }

  function collectSecurity(): RuntimeSecurityUpdate | null {
    const f = formRef.current;
    const v = validate(f);
    if (v.timeout === null || v.maxFailures === null || v.sshSuccess === null || v.sshFailure === null) return null;
    return {
      tokenExpiration: f.tokenExpiration,
      remoteCommandTimeoutSeconds: v.timeout,
      loginMaxFailuresPerHour: v.maxFailures,
      sshAccess: { successRetentionDays: v.sshSuccess, failureRetentionDays: v.sshFailure },
    };
  }

  function collectCertificates(): RuntimeCertificatesUpdate | null {
    const f = formRef.current;
    const v = validate(f);
    if (!v.domain.valid || v.dnsDelay === null || !v.email || !isValidEmail(v.email)) return null;
    return {
      panel: {
        domain: v.domain.value,
        tlsCertificateId: f.panelTlsCertificateId === 'panel-tls' ? '' : f.panelTlsCertificateId,
      },
      certificates: { email: v.email, dnsPropagationDelaySeconds: v.dnsDelay },
    };
  }

  function collectAgent(): RuntimeAgentSettings | null {
    const f = formRef.current;
    const v = validate(f);
    if (!v.agentUrl.valid || v.agentTimeout === null) return null;
    return {
      downloadBaseUrl: v.agentUrl.value,
      downloadVerifyTls: f.agentDownloadVerifyTls,
      transferTimeoutSeconds: v.agentTimeout,
    };
  }

  function collectBranding(): RuntimeBrandingUpdate | null {
    const f = formRef.current;
    if (!f.loginTitle.trim()) return null;
    return { loginTitle: f.loginTitle.trim(), loginSubtitle: f.loginSubtitle.trim() };
  }

  function collectAutoUpdate(): RuntimeAutoUpdateUpdate | null {
    const f = formRef.current;
    const v = validate(f);
    if (!v.scheduleValid) return null;
    return {
      appsEnabled: f.autoUpdateAppsEnabled,
      packagesEnabled: f.autoUpdatePackagesEnabled,
      packagesMode: f.autoUpdatePackagesMode,
      scheduleTime: v.scheduleUtc,
    };
  }

  function collectVariables(): ServerVariableDefinition[] | null {
    const parsed = parseServerVariables(formRef.current.variablesText);
    return parsed.error ? null : parsed.definitions;
  }

  function scheduleForSection(section: SectionKey) {
    switch (section) {
      case 'general':
        generalSave.schedule(collectGeneral);
        break;
      case 'security':
        securitySave.schedule(collectSecurity);
        break;
      case 'certificates':
        certificatesSave.schedule(collectCertificates);
        break;
      case 'agent':
        agentSave.schedule(collectAgent);
        break;
      case 'auto-update':
        autoUpdateSave.schedule(collectAutoUpdate);
        break;
      case 'system':
        brandingSave.schedule(collectBranding);
        break;
      default:
        break;
    }
  }

  function updateField<K extends FieldKey>(section: SectionKey, key: K, value: FormState[K]) {
    const next: FormState = { ...formRef.current, [key]: value };
    commitForm(next);
    if (section === 'certificates') setCertTouched(true);
    if (key === 'language') {
      const nextLocale: Locale = value === 'zh-CN' ? 'zh-CN' : 'en';
      if (nextLocale !== localeRef.current) setLocale(nextLocale);
    }
    if (section === 'system' && key === 'variablesText') {
      variablesSave.schedule(collectVariables);
      return;
    }
    scheduleForSection(section);
  }

  // ---- Loading / refresh ----------------------------------------------------

  async function loadVersion() {
    setVersionError('');
    try {
      const result = await systemApi.version();
      if (!mountedRef.current) return;
      setVersion(result);
    } catch (err) {
      if (!mountedRef.current) return;
      setVersionError(errorText(err, t('settingsPage.loadFailed')));
    }
  }

  async function loadTls() {
    setTlsError('');
    try {
      const result = await keyAssetsApi.tlsCertificates();
      if (!mountedRef.current) return;
      setTlsCertificates(result);
    } catch (err) {
      if (!mountedRef.current) return;
      setTlsError(errorText(err, t('settingsPage.loadFailed')));
    }
  }

  async function loadCerts() {
    setCertsLoading(true);
    setCertsError('');
    try {
      const result = await keyAssetsApi.systemCertificates();
      if (!mountedRef.current) return;
      setSystemCertificates(result);
    } catch (err) {
      if (!mountedRef.current) return;
      setCertsError(errorText(err, t('settingsPage.loadFailed')));
    } finally {
      if (mountedRef.current) setCertsLoading(false);
    }
  }

  async function loadVariables() {
    setVariablesError('');
    try {
      const result = await settingsApi.serverVariables();
      if (!mountedRef.current) return;
      setServerVariables(result);
      commitForm({ ...formRef.current, variablesText: formatServerVariables(result) });
    } catch (err) {
      if (!mountedRef.current) return;
      setVariablesError(errorText(err, t('settingsPage.loadFailed')));
    }
  }

  async function load(showSpinner = true) {
    const seq = ++requestSeqRef.current;
    if (showSpinner) setLoading(true);
    setError('');
    try {
      const [settingsRes, variablesRes, versionRes, certsRes, tlsRes] = await Promise.allSettled([
        settingsApi.runtime(),
        settingsApi.serverVariables(),
        systemApi.version(),
        keyAssetsApi.systemCertificates(),
        keyAssetsApi.tlsCertificates(),
      ]);
      if (seq !== requestSeqRef.current || !mountedRef.current) return;

      if (settingsRes.status === 'fulfilled') {
        applyRuntime(settingsRes.value);
      } else {
        setError(errorText(settingsRes.reason, t('settingsPage.loadFailed')));
      }

      if (variablesRes.status === 'fulfilled') {
        setVariablesError('');
        setServerVariables(variablesRes.value);
        commitForm({ ...formRef.current, variablesText: formatServerVariables(variablesRes.value) });
      } else {
        setVariablesError(errorText(variablesRes.reason, t('settingsPage.loadFailed')));
      }

      if (versionRes.status === 'fulfilled') {
        setVersionError('');
        setVersion(versionRes.value);
      } else {
        setVersionError(errorText(versionRes.reason, t('settingsPage.loadFailed')));
      }

      if (certsRes.status === 'fulfilled') {
        setCertsError('');
        setSystemCertificates(certsRes.value);
      } else {
        setCertsError(errorText(certsRes.reason, t('settingsPage.loadFailed')));
      }

      if (tlsRes.status === 'fulfilled') {
        setTlsError('');
        setTlsCertificates(tlsRes.value);
      } else {
        setTlsError(errorText(tlsRes.reason, t('settingsPage.loadFailed')));
      }
    } catch (err) {
      if (seq === requestSeqRef.current && mountedRef.current) {
        setError(errorText(err, t('settingsPage.loadFailed')));
      }
    } finally {
      if (seq === requestSeqRef.current && mountedRef.current) setLoading(false);
    }
  }

  async function refresh() {
    for (const controller of controllersRef.current) controller.cancel();
    await load(true);
    // Re-hydrate the Events section from the refreshed snapshot and cancel its
    // pending debounce (revision is part of its effect dependency).
    if (mountedRef.current) setRevision((value) => value + 1);
  }

  // Initial load + unmount cleanup (flush pending auto-saves fire-and-forget).
  useEffect(() => {
    mountedRef.current = true;
    void load(true);
    return () => {
      mountedRef.current = false;
      requestSeqRef.current += 1;
      for (const controller of controllersRef.current) controller.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- Auto-update polling while a run is active ----------------------------

  const autoUpdate = runtime?.autoUpdate;
  const autoRunning = autoUpdate?.lastRunStatus === 'running';

  useEffect(() => {
    if (!autoRunning && !runWatch) return;
    let disposed = false;
    let ticks = 0;
    const timer = window.setInterval(async () => {
      ticks += 1;
      try {
        const updated = await settingsApi.runtime();
        if (disposed || !mountedRef.current) return;
        runtimeRef.current = updated;
        setRuntime(updated);
        if (runWatch && updated.autoUpdate?.lastRunStatus && updated.autoUpdate.lastRunStatus !== 'running' && ticks >= 3) {
          setRunWatch(false);
        }
      } catch {
        // Background refresh: keep the last snapshot and retry on the next tick.
      }
      if (ticks >= 36) {
        if (!disposed && mountedRef.current) setRunWatch(false);
      }
    }, 5000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [autoRunning, runWatch]);

  // ---- Explicit actions -----------------------------------------------------

  async function performRunNow() {
    setPending('run');
    try {
      const result = await settingsApi.runAutoUpdate();
      if (!mountedRef.current) return;
      setConfirm(null);
      setAutoRunTaskId(result.taskId || '');
      toastRef.current.success(
        result.taskId
          ? tRef.current('settingsPage.autoUpdate.runAccepted', { taskId: result.taskId })
          : tRef.current('settingsPage.autoUpdate.runAcceptedWithoutId'),
      );
      setRunWatch(true);
      // Pick up the new `running` state immediately when possible.
      try {
        const updated = await settingsApi.runtime();
        if (mountedRef.current) {
          runtimeRef.current = updated;
          setRuntime(updated);
        }
      } catch {
        // The polling loop above will retry.
      }
    } catch (err) {
      reportErrorRef.current(tRef.current('common.operationFailed'), err);
    } finally {
      if (mountedRef.current) setPending('');
    }
  }

  async function performJwtReset() {
    setPending('jwt');
    try {
      await session.updateJwtSecret();
      if (!mountedRef.current) return;
      setConfirm(null);
      toastRef.current.success(tRef.current('settingsPage.jwtSecretReset'));
      navigate('/login?changed=1', { replace: true });
    } catch (err) {
      reportErrorRef.current(tRef.current('common.operationFailed'), err);
    } finally {
      if (mountedRef.current) setPending('');
    }
  }

  async function performClearEvents() {
    setPending('clear');
    try {
      await eventsApi.clear();
      if (!mountedRef.current) return;
      setConfirm(null);
      toastRef.current.success(tRef.current('settingsPage.clearEventsLogsSucceeded'));
    } catch (err) {
      reportErrorRef.current(tRef.current('common.operationFailed'), err);
    } finally {
      if (mountedRef.current) setPending('');
    }
  }

  async function performCertReset() {
    if (!confirm || confirm.kind !== 'cert' || !confirm.certificateId) return;
    const certId = confirm.certificateId;
    setPending('cert');
    try {
      const result = await keyAssetsApi.resetSystemCertificate(certId);
      if (!mountedRef.current) return;
      setConfirm(null);
      toastRef.current.success(
        tRef.current('settingsPage.systemCertificateResetAccepted', { taskId: result.taskId }),
      );
      void loadCerts();
    } catch (err) {
      reportErrorRef.current(tRef.current('common.operationFailed'), err);
    } finally {
      if (mountedRef.current) setPending('');
    }
  }

  async function handleConfirm() {
    if (!confirm) return;
    if (pending) return;
    if (confirm.kind === 'run') await performRunNow();
    else if (confirm.kind === 'jwt') await performJwtReset();
    else if (confirm.kind === 'clear') await performClearEvents();
    else if (confirm.kind === 'cert') await performCertReset();
  }

  function closeConfirm() {
    if (pending) return;
    setConfirm(null);
  }

  // ---- Derived options ------------------------------------------------------

  const tabs = useMemo(
    () =>
      SECTION_KEYS.map((key) => ({
        value: key,
        label: t(`settingsPage.section.${SECTION_KEY_NAMES[key]}`),
      })),
    [t],
  );

  const tokenOptions = ['10m', '1h', '1d', '5d', '30d', 'never'].map((value) => ({
    value,
    label: t(`settingsPage.token.${value}`),
  }));
  const languageOptions = [
    { value: 'en', label: t('settingsPage.language.en') },
    { value: 'zh-CN', label: t('settingsPage.language.zh') },
  ];
  const logOptions = ['debug', 'info', 'warn', 'error'].map((value) => ({ value, label: value }));
  const tlsOptions = [
    { value: 'panel-tls', label: t('settingsPage.panelBuiltInCertificate') },
    // The built-in entry is added above; drop it from the list to avoid a
    // duplicate option value/key when the API also returns `panel-tls`.
    ...tlsCertificates
      .filter((item) => item.id !== 'panel-tls')
      .map((item) => ({ value: item.id, label: item.name })),
  ];
  const packagesModeOptions = [
    { value: 'security', label: t('settingsPage.autoUpdate.packagesMode.security') },
    { value: 'all', label: t('settingsPage.autoUpdate.packagesMode.all') },
  ];

  const canManage = session.can('settings.manage');
  const canSecurity = session.can('settings.security');
  const canClearEvents = session.can('events.manage');
  const busy = Boolean(pending) || loading;
  const anyAutoBusy =
    controllersRef.current.some((controller) => EDITABLE_AUTO_STATES.includes(controller.status));
  const autoSwitchesOff = !form.autoUpdateAppsEnabled && !form.autoUpdatePackagesEnabled;
  const runNowDisabled = autoSwitchesOff || autoRunning || !canManage;
  const runNowHint = autoSwitchesOff
    ? t('settingsPage.autoUpdate.runNowDisabled')
    : autoRunning
      ? t('settingsPage.autoUpdate.runNowRunning')
      : !canManage
        ? t('settingsPage.autoUpdate.runNowNoPermission')
        : '';

  const certResetTarget = systemCertificates.find((row) => row.id === confirm?.certificateId);
  const certName = confirm?.certificateName ?? certResetTarget?.name ?? '';
  const certOwner = certResetTarget?.serverName || certResetTarget?.commonName || t('common.notAvailable');

  // Field binding helpers (label via SettingsCard htmlFor, error via aria-describedby).
  function bind(key: FieldKey) {
    const err = fieldError(key);
    const id = `settings-${key}`;
    return {
      id,
      invalid: Boolean(err),
      'aria-invalid': err ? true : undefined,
      'aria-describedby': err ? `${id}-err` : undefined,
    } as const;
  }
  function hintFor(key: FieldKey): ReactNode {
    const message = fieldError(key);
    return message ? <FieldError id={`settings-${key}-err`}>{message}</FieldError> : undefined;
  }
  // Errors in the certificates section stay hidden until the user touches one
  // of its fields, so an old invalid value loaded from the server does not
  // greet the user with red fields before they changed anything.
  function fieldError(key: FieldKey): string | undefined {
    const message = errors[key];
    if (!message) return undefined;
    if (CERTIFICATE_FIELDS.includes(key) && !certTouched) return undefined;
    return message;
  }

  // ---- Rendering ------------------------------------------------------------

  function renderGeneral() {
    return (
      <SettingsSection
        title={t('settingsPage.section.runtime')}
        description={t('settingsPage.sectionDescriptions.general')}
        actions={<AutoSaveStatus status={generalSave.status} labels={labels} onRetry={() => void generalSave.flush()} />}
      >
        <SettingsCard
          title={t('settingsPage.containerInterval')}
          htmlFor="settings-containerReportIntervalSeconds"
          invalid={Boolean(errors.containerReportIntervalSeconds)}
          hint={hintFor('containerReportIntervalSeconds')}
          control={
            <Input
              type="number"
              inputMode="numeric"
              min={1}
              step={1}
              autoComplete="off"
              className="settings-input settings-input--number"
              value={form.containerReportIntervalSeconds}
              onChange={(event) => updateField('general', 'containerReportIntervalSeconds', event.target.value)}
              {...bind('containerReportIntervalSeconds')}
            />
          }
        />
        <SettingsCard
          title={t('settingsPage.language')}
          htmlFor="settings-language"
          control={
            <Select
              className="settings-select"
              value={form.language}
              options={languageOptions}
              onChange={(event) => updateField('general', 'language', event.target.value as Locale)}
              {...bind('language')}
            />
          }
        />
        <SettingsCard
          title={t('settingsPage.logLevel')}
          htmlFor="settings-logLevel"
          control={
            <Select
              className="settings-select"
              value={form.logLevel}
              options={logOptions}
              onChange={(event) => updateField('general', 'logLevel', event.target.value)}
              {...bind('logLevel')}
            />
          }
        />
        <SettingsCard
          title={t('settingsPage.reconcileTrace')}
          tip={t('settingsPage.reconcileTraceHint')}
          control={
            <Switch
              checked={form.reconcileTraceEnabled}
              aria-label={t('settingsPage.reconcileTrace')}
              onChange={(checked) => updateField('general', 'reconcileTraceEnabled', checked)}
            />
          }
        />
        <SettingsCard
          title={t('settingsPage.clearEventsLogs')}
          description={t('settingsPage.clearEventsLogsHint')}
          control={
            <Button
              variant="danger"
              icon={<Trash2 size={14} aria-hidden="true" />}
              disabled={busy || !canClearEvents}
              title={!canClearEvents ? t('settingsPage.permissionRequired') : undefined}
              onClick={() => setConfirm({ kind: 'clear' })}
            >
              {t('settingsPage.clearEventsLogs')}
            </Button>
          }
        />
      </SettingsSection>
    );
  }

  function renderSecurity() {
    return (
      <SettingsSection
        title={t('settingsPage.section.security')}
        description={t('settingsPage.sectionDescriptions.security')}
        actions={
          <AutoSaveStatus status={securitySave.status} labels={labels} onRetry={() => void securitySave.flush()} />
        }
      >
        <SettingsCard
          title={t('settingsPage.tokenExpiration')}
          htmlFor="settings-tokenExpiration"
          control={
            <Select
              className="settings-select"
              value={form.tokenExpiration}
              options={tokenOptions}
              onChange={(event) => updateField('security', 'tokenExpiration', event.target.value)}
              {...bind('tokenExpiration')}
            />
          }
        />
        <SettingsCard
          title={t('settingsPage.remoteTimeout')}
          htmlFor="settings-remoteCommandTimeoutSeconds"
          invalid={Boolean(errors.remoteCommandTimeoutSeconds)}
          hint={hintFor('remoteCommandTimeoutSeconds')}
          control={
            <Input
              type="number"
              inputMode="numeric"
              min={1}
              step={1}
              autoComplete="off"
              className="settings-input settings-input--number"
              value={form.remoteCommandTimeoutSeconds}
              onChange={(event) => updateField('security', 'remoteCommandTimeoutSeconds', event.target.value)}
              {...bind('remoteCommandTimeoutSeconds')}
            />
          }
        />
        <SettingsCard
          title={t('settingsPage.loginMaxFailuresPerHour')}
          tip={t('settingsPage.loginMaxFailuresPerHourHint')}
          htmlFor="settings-loginMaxFailuresPerHour"
          invalid={Boolean(errors.loginMaxFailuresPerHour)}
          hint={hintFor('loginMaxFailuresPerHour')}
          control={
            <Input
              type="number"
              inputMode="numeric"
              min={1}
              max={100}
              step={1}
              autoComplete="off"
              className="settings-input settings-input--number"
              value={form.loginMaxFailuresPerHour}
              onChange={(event) => updateField('security', 'loginMaxFailuresPerHour', event.target.value)}
              {...bind('loginMaxFailuresPerHour')}
            />
          }
        />
        <SettingsCard
          title={t('settingsPage.sshAccessSuccessRetention')}
          tip={t('settingsPage.sshAccessRetentionHint')}
          htmlFor="settings-sshAccessSuccessRetentionDays"
          invalid={Boolean(errors.sshAccessSuccessRetentionDays)}
          hint={hintFor('sshAccessSuccessRetentionDays')}
          control={
            <Input
              type="number"
              inputMode="numeric"
              min={1}
              max={3650}
              step={1}
              autoComplete="off"
              className="settings-input settings-input--number"
              value={form.sshAccessSuccessRetentionDays}
              onChange={(event) => updateField('security', 'sshAccessSuccessRetentionDays', event.target.value)}
              {...bind('sshAccessSuccessRetentionDays')}
            />
          }
        />
        <SettingsCard
          title={t('settingsPage.sshAccessFailureRetention')}
          htmlFor="settings-sshAccessFailureRetentionDays"
          invalid={Boolean(errors.sshAccessFailureRetentionDays)}
          hint={hintFor('sshAccessFailureRetentionDays')}
          control={
            <Input
              type="number"
              inputMode="numeric"
              min={1}
              max={3650}
              step={1}
              autoComplete="off"
              className="settings-input settings-input--number"
              value={form.sshAccessFailureRetentionDays}
              onChange={(event) => updateField('security', 'sshAccessFailureRetentionDays', event.target.value)}
              {...bind('sshAccessFailureRetentionDays')}
            />
          }
        />
        <SettingsCard
          title={t('settingsPage.jwtSecretConfigured')}
          tip={t('settingsPage.jwtSecretHint')}
          control={
            <div className="settings-inline-actions">
              <Badge tone={runtime?.jwtSecretConfigured ? 'success' : 'warning'}>
                {runtime?.jwtSecretConfigured ? t('state.healthy') : t('state.warning')}
              </Badge>
              <Button
                variant="secondary"
                icon={<KeyRound size={14} aria-hidden="true" />}
                loading={pending === 'jwt'}
                disabled={busy || !canSecurity}
                title={!canSecurity ? t('settingsPage.permissionRequired') : undefined}
                onClick={() => setConfirm({ kind: 'jwt' })}
              >
                {t('settingsPage.resetJwtSecret')}
              </Button>
            </div>
          }
        />
      </SettingsSection>
    );
  }

  function renderCertificates() {
    const invalidField = CERTIFICATE_FIELDS.find((key) => errors[key]);
    const invalidFieldLabel =
      invalidField === 'panelDomain'
        ? t('settingsPage.panelDomain')
        : invalidField === 'certificateEmail'
          ? t('settingsPage.certificateEmail')
          : invalidField === 'dnsPropagationDelaySeconds'
            ? t('settingsPage.dnsDelay')
            : '';
    const certLabels = invalidFieldLabel
      ? { ...labels, invalid: t('settingsPage.autoSave.invalidField', { field: invalidFieldLabel }) }
      : labels;
    return (
      <SettingsSection
        title={t('settingsPage.section.certificates')}
        description={t('settingsPage.panelHttpsHint')}
        actions={
          <AutoSaveStatus
            status={certificatesSave.status}
            labels={certLabels}
            onRetry={() => void certificatesSave.flush()}
          />
        }
      >
        {tlsError ? (
          <div className="settings-inline-pad">
            <InfoBar tone="warning">
              <span className="settings-inline-bar">
                <span>{t('settingsPage.tlsCertificatesLoadFailed')}</span>
                <Button size="sm" variant="secondary" icon={<RefreshCcw size={14} aria-hidden="true" />} onClick={() => void loadTls()}>
                  {t('common.retry')}
                </Button>
              </span>
            </InfoBar>
          </div>
        ) : null}
        <SettingsCard
          title={t('settingsPage.panelDomain')}
          htmlFor="settings-panelDomain"
          invalid={Boolean(fieldError('panelDomain'))}
          hint={hintFor('panelDomain')}
          control={
            <Input
              value={form.panelDomain}
              autoComplete="off"
              spellCheck={false}
              className="settings-input"
              onChange={(event) => updateField('certificates', 'panelDomain', event.target.value)}
              {...bind('panelDomain')}
            />
          }
        />
        <SettingsCard
          title={t('settingsPage.panelTlsCertificate')}
          htmlFor="settings-panelTlsCertificateId"
          control={
            <Select
              className="settings-select"
              value={form.panelTlsCertificateId}
              options={tlsOptions}
              onChange={(event) => updateField('certificates', 'panelTlsCertificateId', event.target.value)}
              {...bind('panelTlsCertificateId')}
            />
          }
        />
        <SettingsCard
          title={t('settingsPage.certificateEmail')}
          htmlFor="settings-certificateEmail"
          invalid={Boolean(fieldError('certificateEmail'))}
          hint={hintFor('certificateEmail')}
          control={
            <Input
              type="email"
              value={form.certificateEmail}
              autoComplete="off"
              spellCheck={false}
              placeholder="admin@example.com"
              className="settings-input"
              onChange={(event) => updateField('certificates', 'certificateEmail', event.target.value)}
              {...bind('certificateEmail')}
            />
          }
        />
        <SettingsCard
          title={t('settingsPage.dnsDelay')}
          htmlFor="settings-dnsPropagationDelaySeconds"
          invalid={Boolean(fieldError('dnsPropagationDelaySeconds'))}
          hint={hintFor('dnsPropagationDelaySeconds')}
          control={
            <Input
              type="number"
              inputMode="numeric"
              min={0}
              step={1}
              autoComplete="off"
              className="settings-input settings-input--number"
              value={form.dnsPropagationDelaySeconds}
              onChange={(event) => updateField('certificates', 'dnsPropagationDelaySeconds', event.target.value)}
              {...bind('dnsPropagationDelaySeconds')}
            />
          }
        />
      </SettingsSection>
    );
  }

  function renderAgent() {
    return (
      <SettingsSection
        title={t('settingsPage.section.agent')}
        description={t('settingsPage.agentDownloadHint')}
        actions={<AutoSaveStatus status={agentSave.status} labels={labels} onRetry={() => void agentSave.flush()} />}
      >
        <SettingsCard
          title={t('settingsPage.agentDownloadBaseUrl')}
          tip={t('settingsPage.agentDownloadBaseUrlHint')}
          htmlFor="settings-agentDownloadBaseUrl"
          invalid={Boolean(errors.agentDownloadBaseUrl)}
          hint={hintFor('agentDownloadBaseUrl')}
          control={
            <Input
              value={form.agentDownloadBaseUrl}
              autoComplete="off"
              spellCheck={false}
              placeholder={t('settingsPage.agentDownloadBaseUrlPlaceholder')}
              className="settings-input"
              onChange={(event) => updateField('agent', 'agentDownloadBaseUrl', event.target.value)}
              {...bind('agentDownloadBaseUrl')}
            />
          }
        />
        <SettingsCard
          title={t('settingsPage.agentTransferTimeout')}
          tip={t('settingsPage.agentTransferTimeoutHint')}
          htmlFor="settings-agentTransferTimeoutSeconds"
          invalid={Boolean(errors.agentTransferTimeoutSeconds)}
          hint={hintFor('agentTransferTimeoutSeconds')}
          control={
            <Input
              type="number"
              inputMode="numeric"
              min={60}
              max={3600}
              step={1}
              autoComplete="off"
              className="settings-input settings-input--number"
              value={form.agentTransferTimeoutSeconds}
              onChange={(event) => updateField('agent', 'agentTransferTimeoutSeconds', event.target.value)}
              {...bind('agentTransferTimeoutSeconds')}
            />
          }
        />
        <SettingsCard
          title={t('settingsPage.agentDownloadVerifyTls')}
          tip={t('settingsPage.agentDownloadVerifyTlsHint')}
          control={
            <Switch
              checked={form.agentDownloadVerifyTls}
              aria-label={t('settingsPage.agentDownloadVerifyTls')}
              onChange={(checked) => updateField('agent', 'agentDownloadVerifyTls', checked)}
            />
          }
        />
      </SettingsSection>
    );
  }

  function renderAutoUpdate() {
    const lastRunAt = formatDateTime(autoUpdate?.lastRunAt, t('common.notAvailable'));
    const lastAutoRunAt = formatDateTime(autoUpdate?.lastAutoRunAt, t('common.notAvailable'));
    const lastStatus = autoUpdate?.lastRunStatus;
    const statusLabel = lastStatus
      ? (() => {
          const key = `settingsPage.autoUpdate.runStatus.${lastStatus}`;
          const translated = t(key);
          return translated === key ? lastStatus : translated;
        })()
      : '';
    return (
      <div className="settings-stack">
        <SettingsSection
          title={t('settingsPage.section.autoUpdate')}
          description={t('settingsPage.autoUpdateHint')}
          actions={
            <div className="settings-section__action-group">
              <AutoSaveStatus
                status={autoUpdateSave.status}
                labels={labels}
                onRetry={() => void autoUpdateSave.flush()}
              />
              <div className="settings-run-now">
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Play size={14} aria-hidden="true" />}
                  loading={pending === 'run'}
                  disabled={runNowDisabled || Boolean(pending) || busy}
                  title={runNowHint || undefined}
                  aria-describedby={runNowHint ? 'settings-run-now-hint' : undefined}
                  onClick={() => setConfirm({ kind: 'run' })}
                >
                  {t('settingsPage.autoUpdate.runNow')}
                </Button>
                {runNowHint ? (
                  <span id="settings-run-now-hint" className="settings-caption settings-run-hint">
                    {runNowHint}
                  </span>
                ) : null}
              </div>
            </div>
          }
        >
          <SettingsCard
            title={t('settingsPage.autoUpdate.appsEnabled')}
            description={t('settingsPage.autoUpdate.appsEnabledHint')}
            control={
              <Switch
                checked={form.autoUpdateAppsEnabled}
                aria-label={t('settingsPage.autoUpdate.appsEnabled')}
                onChange={(checked) => updateField('auto-update', 'autoUpdateAppsEnabled', checked)}
              />
            }
          />
          <SettingsCard
            title={t('settingsPage.autoUpdate.packagesEnabled')}
            description={t('settingsPage.autoUpdate.packagesEnabledHint')}
            control={
              <Switch
                checked={form.autoUpdatePackagesEnabled}
                aria-label={t('settingsPage.autoUpdate.packagesEnabled')}
                onChange={(checked) => updateField('auto-update', 'autoUpdatePackagesEnabled', checked)}
              />
            }
          />
          <SettingsCard
            title={t('settingsPage.autoUpdate.packagesMode')}
            htmlFor="settings-autoUpdatePackagesMode"
            control={
              <Select
                className="settings-select"
                value={form.autoUpdatePackagesMode}
                options={packagesModeOptions}
                disabled={!form.autoUpdatePackagesEnabled}
                onChange={(event) =>
                  updateField('auto-update', 'autoUpdatePackagesMode', event.target.value as 'security' | 'all')
                }
                {...bind('autoUpdatePackagesMode')}
              />
            }
          />
          <SettingsCard
            title={t('settingsPage.autoUpdate.scheduleTime')}
            description={t('settingsPage.autoUpdate.scheduleTimeHint')}
            htmlFor="settings-autoUpdateScheduleTime"
            invalid={Boolean(errors.autoUpdateScheduleTime)}
            hint={
              <div className="settings-schedule">
                <span className="settings-caption">
                  {t('settingsPage.autoUpdate.localTimeHint', { tz: browserTimeZoneLabel() })}
                </span>
                {hintFor('autoUpdateScheduleTime')}
              </div>
            }
            control={
              <div className="settings-schedule__control">
                <Input
                  type="time"
                  step={60}
                  className="settings-input settings-input--time"
                  value={form.autoUpdateScheduleTime}
                  onChange={(event) => updateField('auto-update', 'autoUpdateScheduleTime', event.target.value)}
                  {...bind('autoUpdateScheduleTime')}
                />
              </div>
            }
          />
          {autoRunTaskId ? (
            <div className="settings-inline-pad">
              <InfoBar tone="info">
                {t('settingsPage.autoUpdate.runAccepted', { taskId: autoRunTaskId })}
              </InfoBar>
            </div>
          ) : null}
        </SettingsSection>

        <SettingsSection
          title={t('settingsPage.autoUpdate.lastRun')}
          description={t('settingsPage.autoUpdate.lastRunHint')}
        >
          <dl className="settings-readonly">
            <div className="settings-readonly__item">
              <dt>{t('settingsPage.autoUpdate.lastRunAt')}</dt>
              <dd>{lastRunAt}</dd>
            </div>
            <div className="settings-readonly__item">
              <dt>{t('settingsPage.autoUpdate.lastRunStatus')}</dt>
              <dd>
                {lastStatus ? (
                  <Badge tone={runStatusTone(lastStatus)}>{statusLabel}</Badge>
                ) : (
                  <span className="settings-caption">{t('common.notAvailable')}</span>
                )}
              </dd>
            </div>
            <div className="settings-readonly__item">
              <dt>{t('settingsPage.autoUpdate.lastAutoRunAt')}</dt>
              <dd>{lastAutoRunAt}</dd>
            </div>
            <div className="settings-readonly__item">
              <dt>{t('settingsPage.autoUpdate.lastRunTask')}</dt>
              <dd className="settings-mono">{autoUpdate?.lastRunTaskId || t('common.notAvailable')}</dd>
            </div>
            <div className="settings-readonly__item settings-readonly__item--wide">
              <dt>{t('settingsPage.autoUpdate.lastRunSummary')}</dt>
              <dd className="settings-readonly__summary">
                {autoUpdate?.lastRunSummary || t('common.notAvailable')}
              </dd>
            </div>
          </dl>
        </SettingsSection>
      </div>
    );
  }

  function renderSystemCertificates() {
    return (
      <SettingsSection
        title={t('settingsPage.section.systemCertificates')}
        description={t('settingsPage.systemCertificatesHint')}
      >
        {certsError ? (
          <div className="settings-inline-pad">
            <InfoBar tone="danger">
              <span className="settings-inline-bar">
                <span>{certsError}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<RefreshCcw size={14} aria-hidden="true" />}
                  loading={certsLoading}
                  onClick={() => void loadCerts()}
                >
                  {t('common.retry')}
                </Button>
              </span>
            </InfoBar>
          </div>
        ) : null}
        {certsLoading && systemCertificates.length === 0 ? (
          <div className="settings-skeleton" aria-hidden="true">
            <div className="settings-skeleton__row" />
            <div className="settings-skeleton__row" />
            <div className="settings-skeleton__row" />
          </div>
        ) : !certsError && systemCertificates.length === 0 ? (
          <div className="settings-inline-pad">
            <EmptyState
              compact
              icon={<ShieldCheck size={18} aria-hidden="true" />}
              title={t('settingsPage.systemCertificatesEmpty')}
              description={t('settingsPage.systemCertificatesEmptyHint')}
            />
          </div>
        ) : systemCertificates.length > 0 ? (
          <div className="settings-table">
            <Table density="sm" stickyHeader className="settings-cert-table">
              <thead>
                <tr>
                  <th scope="col">{t('common.name')}</th>
                  <th scope="col">{t('common.type')}</th>
                  <th scope="col">{t('common.status')}</th>
                  <th scope="col">{t('settingsPage.systemCertificateNotAfter')}</th>
                  <th scope="col" className="settings-cell-right">
                    {t('common.actions')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {systemCertificates.map((row) => {
                  const statusKey = row.status ? `settingsPage.certificateStatus.${row.status}` : '';
                  const statusLabel = row.status
                    ? (() => {
                        const translated = t(statusKey);
                        return translated === statusKey ? row.status : translated;
                      })()
                    : t('common.notAvailable');
                  return (
                    <tr key={row.id}>
                      <td>
                        <div className="settings-cert-name">
                          <span className="settings-cert-name__title">{row.name}</span>
                          <span className="settings-cert-name__meta">
                            {[
                              row.commonName,
                              row.serverName,
                              row.builtIn ? t('settingsPage.systemCertificateBuiltIn') : '',
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                          {row.fingerprint ? (
                            <span className="settings-cert-name__fingerprint" title={row.fingerprint}>
                              {row.fingerprint}
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td data-label={t('common.type')}>
                        <Badge tone="info">
                          {row.type === 'ca_certificate'
                            ? t('certificatesPage.assetCa')
                            : row.type === 'tls_certificate'
                              ? t('certificatesPage.assetTls')
                              : row.type}
                        </Badge>
                      </td>
                      <td data-label={t('common.status')}>
                        <Badge tone={certStatusTone(row.status)}>{statusLabel}</Badge>
                      </td>
                      <td className="settings-cell-nowrap" data-label={t('settingsPage.systemCertificateNotAfter')}>{formatDateTime(row.notAfter, t('common.notAvailable'))}</td>
                      <td className="settings-cell-right">
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<RotateCcw size={14} aria-hidden="true" />}
                          disabled={!row.canReset || busy}
                          loading={pending === 'cert' && confirm?.certificateId === row.id}
                          onClick={() =>
                            setConfirm({ kind: 'cert', certificateId: row.id, certificateName: row.name })
                          }
                        >
                          {t('settingsPage.systemCertificateReset')}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          </div>
        ) : null}
      </SettingsSection>
    );
  }

  function renderSystem() {
    const updateUnavailable = Boolean(
      !version || (!version.latestVersion && !version.updateAvailable && !version.checkError),
    );
    const versionBadgeTone: 'danger' | 'warning' | 'success' | 'neutral' = versionError
      ? 'danger'
      : version?.checkError
        ? 'danger'
        : version?.updateAvailable
          ? 'warning'
          : updateUnavailable
            ? 'neutral'
            : 'success';
    const versionBadgeLabel = versionError
      ? t('settingsPage.versionCheckError')
      : !version
        ? t('common.notAvailable')
        : version.checkError
          ? t('settingsPage.versionCheckError')
          : version.updateAvailable
            ? t('settingsPage.updateAvailable')
            : updateUnavailable
              ? t('settingsPage.updateStatusUnavailable')
              : t('settingsPage.upToDate');
    return (
      <SettingsSection
        title={t('settingsPage.section.system')}
        description={t('settingsPage.sectionDescriptions.system')}
        actions={<AutoSaveStatus status={brandingSave.status} labels={labels} onRetry={() => void brandingSave.flush()} />}
      >
        <SettingsCard stacked>
          <div className="settings-system-info">
            <div className="settings-system-info__item">
              <span className="settings-caption">{t('settingsPage.panelVersion')}</span>
              <strong className="settings-system-info__value">{version?.version || t('common.notAvailable')}</strong>
            </div>
            <div className="settings-system-info__item">
              <span className="settings-caption">{t('settingsPage.releaseChannel')}</span>
              <strong className="settings-system-info__value">{version?.channel || t('common.notAvailable')}</strong>
            </div>
            <div className="settings-system-info__item">
              <span className="settings-caption">{t('settingsPage.latestVersion')}</span>
              <strong className="settings-system-info__value">
                {version?.latestVersion || t('common.notAvailable')}
              </strong>
            </div>
            <div className="settings-system-info__item">
              <span className="settings-caption">{t('settingsPage.updateStatus')}</span>
              <Badge tone={versionBadgeTone}>{versionBadgeLabel}</Badge>
            </div>
          </div>
          {versionError ? (
            <InfoBar tone="warning">
              <span className="settings-inline-bar">
                <span>{t('settingsPage.versionLoadFailed')}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<RefreshCcw size={14} aria-hidden="true" />}
                  onClick={() => void loadVersion()}
                >
                  {t('common.retry')}
                </Button>
              </span>
            </InfoBar>
          ) : null}
        </SettingsCard>
        <SettingsCard
          title={t('settingsPage.loginTitle')}
          htmlFor="settings-loginTitle"
          invalid={Boolean(errors.loginTitle)}
          hint={hintFor('loginTitle')}
          control={
            <Input
              value={form.loginTitle}
              autoComplete="off"
              className="settings-input"
              onChange={(event) => updateField('system', 'loginTitle', event.target.value)}
              {...bind('loginTitle')}
            />
          }
        />
        <SettingsCard
          title={t('settingsPage.loginSubtitle')}
          htmlFor="settings-loginSubtitle"
          control={
            <Input
              value={form.loginSubtitle}
              autoComplete="off"
              className="settings-input"
              onChange={(event) => updateField('system', 'loginSubtitle', event.target.value)}
              {...bind('loginSubtitle')}
            />
          }
        />
        <SettingsCard
          stacked
          title={t('settingsPage.serverVariables')}
          htmlFor="settings-variablesText"
          invalid={Boolean(errors.variablesText)}
          hint={
            <div className="settings-variables__meta">
              {hintFor('variablesText')}
              {variablesError ? (
                <InfoBar tone="warning">
                  <span className="settings-inline-bar">
                    <span>{t('settingsPage.variablesLoadFailed')}</span>
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<RefreshCcw size={14} aria-hidden="true" />}
                      onClick={() => void loadVariables()}
                    >
                      {t('common.retry')}
                    </Button>
                  </span>
                </InfoBar>
              ) : null}
              <AutoSaveStatus
                status={variablesSave.status}
                labels={labels}
                onRetry={() => void variablesSave.flush()}
              />
            </div>
          }
          control={
            <Textarea
              rows={8}
              spellCheck={false}
              className="settings-variables"
              value={form.variablesText}
              placeholder={t('settingsPage.serverVariablesHint')}
              onChange={(event) => updateField('system', 'variablesText', event.target.value)}
              {...bind('variablesText')}
            />
          }
        />
      </SettingsSection>
    );
  }

  function renderSectionBody() {
    if (activeSection === 'appearance') return <AppearanceSection />;
    if (activeSection === 'events') {
      if (!runtime) {
        return loading ? (
          <SettingsSkeleton />
        ) : error ? null : (
          <SettingsSkeleton />
        );
      }
      return (
        <EventsSection
          runtime={runtime}
          revision={revision}
          onUpdated={(updated) => commitRuntime(updated)}
        />
      );
    }
    if (activeSection === 'system-certificates') return renderSystemCertificates();
    if (!runtime) {
      return loading ? <SettingsSkeleton /> : error ? null : null;
    }
    switch (activeSection) {
      case 'general':
        return renderGeneral();
      case 'security':
        return renderSecurity();
      case 'certificates':
        return renderCertificates();
      case 'agent':
        return renderAgent();
      case 'auto-update':
        return renderAutoUpdate();
      case 'system':
        return renderSystem();
      default:
        return null;
    }
  }

  const effectiveConfirm = confirm;

  return (
    <Page className="settings-page">
      <PageHeader
        title={t('routes.settings.title')}
        description={t('settingsPage.description')}
        actions={
          <div className="settings-page__header-actions">
            {loading || pending ? <Badge tone="warning">{t('settingsPage.pending')}</Badge> : null}
            <Button
              size="sm"
              variant="secondary"
              icon={<RefreshCcw size={14} aria-hidden="true" />}
              loading={loading}
              onClick={() => void refresh()}
            >
              {t('common.refresh')}
            </Button>
          </div>
        }
      />

      <div className="settings-page__tabs">
        <Tabs
          tabs={tabs}
          value={activeSection}
          onChange={(value) => {
            if (value !== activeSection && isSectionKey(value)) {
              void navigate(`/settings/${value}`);
            }
          }}
          ariaLabel={t('routes.settings.title')}
          idPrefix="settings-tab"
        />
      </div>

      <div
        ref={scrollRef}
        id={`settings-panel-${activeSection}`}
        role="tabpanel"
        aria-labelledby={`settings-tab-${activeSection}`}
        className="settings-page__body"
        data-settings-scroll=""
      >
        <div className="settings-page__inner">
          {error && runtime ? (
            <InfoBar tone="danger">
              <span className="settings-inline-bar">
                <span>{t('settingsPage.refreshFailed')}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<RefreshCcw size={14} aria-hidden="true" />}
                  loading={loading}
                  onClick={() => void refresh()}
                >
                  {t('common.retry')}
                </Button>
              </span>
              <span className="settings-caption settings-error-detail">{error}</span>
            </InfoBar>
          ) : null}

          {!runtime && !loading && error ? (
            <div className="settings-page__error">
              <EmptyState
                icon={<ShieldCheck size={20} aria-hidden="true" />}
                title={t('common.loadFailed')}
                description={error}
                action={
                  <Button
                    size="sm"
                    loading={loading}
                    icon={<RefreshCcw size={14} aria-hidden="true" />}
                    onClick={() => void refresh()}
                  >
                    {t('common.retry')}
                  </Button>
                }
              />
            </div>
          ) : (
            renderSectionBody()
          )}
        </div>
      </div>

      {effectiveConfirm && (effectiveConfirm.kind === 'jwt' || effectiveConfirm.kind === 'clear') ? (
        <CheckboxConfirmDialog
          key={effectiveConfirm.kind}
          open
          title={t(`settingsPage.confirm.${effectiveConfirm.kind === 'jwt' ? 'jwt-secret' : 'clear-events-logs'}.title`)}
          description={t(
            `settingsPage.confirm.${effectiveConfirm.kind === 'jwt' ? 'jwt-secret' : 'clear-events-logs'}.description`,
          )}
          impact={t(
            effectiveConfirm.kind === 'clear'
              ? 'settingsPage.confirm.clear-events-logs.impact'
              : 'settingsPage.confirm.jwt-secret.impact',
          )}
          checkboxLabel={t(
            effectiveConfirm.kind === 'clear'
              ? 'settingsPage.confirm.clear-events-logs.checkbox'
              : 'settingsPage.confirm.jwt-secret.checkbox',
          )}
          confirmLabel={t(
            effectiveConfirm.kind === 'clear'
              ? 'settingsPage.clearEventsLogs'
              : 'settingsPage.resetJwtSecret',
          )}
          cancelLabel={t('common.cancel')}
          loading={effectiveConfirm.kind === 'jwt' ? pending === 'jwt' : pending === 'clear'}
          onOpenChange={(open) => {
            if (!open) closeConfirm();
          }}
          onConfirm={() => void handleConfirm()}
        />
      ) : null}

      {effectiveConfirm && effectiveConfirm.kind === 'run' ? (
        <ConfirmDialogShell
          open
          title={t('settingsPage.confirm.auto-update-run.title')}
          description={t('settingsPage.confirm.auto-update-run.description')}
          impact={t('settingsPage.confirm.auto-update-run.impact')}
          confirmLabel={t('settingsPage.autoUpdate.runNow')}
          cancelLabel={t('common.cancel')}
          loading={pending === 'run'}
          onOpenChange={(open) => {
            if (!open) closeConfirm();
          }}
          onConfirm={() => void handleConfirm()}
        />
      ) : null}

      {effectiveConfirm && effectiveConfirm.kind === 'cert' ? (
        <ConfirmDialogShell
          open
          title={t('settingsPage.confirm.system-certificate.title')}
          description={t('settingsPage.confirm.system-certificate.description', { name: certName, owner: certOwner })}
          impact={t('settingsPage.confirm.system-certificate.impact')}
          confirmLabel={t('settingsPage.systemCertificateReset')}
          cancelLabel={t('common.cancel')}
          loading={pending === 'cert'}
          onOpenChange={(open) => {
            if (!open) closeConfirm();
          }}
          onConfirm={() => void handleConfirm()}
        />
      ) : null}
    </Page>
  );
}

function SettingsSkeleton() {
  return (
    <div className="settings-skeleton" aria-hidden="true">
      <div className="settings-skeleton__title" />
      <div className="settings-skeleton__card">
        <div className="settings-skeleton__row" />
        <div className="settings-skeleton__row" />
        <div className="settings-skeleton__row" />
        <div className="settings-skeleton__row" />
      </div>
    </div>
  );
}

interface CheckboxConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  impact?: string;
  checkboxLabel: string;
  confirmLabel: string;
  cancelLabel: string;
  loading?: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void | Promise<void>;
}

/**
 * Danger confirmation with an explicit acknowledgement checkbox (JWT rotation,
 * clearing events & logs). The confirm button stays disabled until the user
 * checks the acknowledgement; initial focus is Cancel (SM-07).
 */
function CheckboxConfirmDialog({
  open,
  title,
  description,
  impact,
  checkboxLabel,
  confirmLabel,
  cancelLabel,
  loading = false,
  onOpenChange,
  onConfirm,
}: CheckboxConfirmDialogProps) {
  const [checked, setChecked] = useState(false);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const [pendingLocal, setPendingLocal] = useState(false);
  const busy = loading || pendingLocal;

  useEffect(() => {
    if (open) setChecked(false);
  }, [open]);

  async function handleClick() {
    if (busy || !checked) return;
    try {
      const result = onConfirm();
      if (result && typeof (result as Promise<void>).then === 'function') {
        setPendingLocal(true);
        try {
          await result;
        } catch {
          // The caller reports the failure; keep the dialog open for retry.
        } finally {
          setPendingLocal(false);
        }
      }
    } catch {
      // Reported by the caller.
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
      title={title}
      description={description}
      size="sm"
      className="ui-confirm-dialog"
      hideCloseButton
      dismissible={!busy}
      closeOnBackdrop={!busy}
      initialFocusRef={cancelRef}
      footer={
        <div className="ui-confirm-dialog__actions">
          <Button
            ref={cancelRef}
            variant="secondary"
            disabled={busy}
            onClick={() => {
              if (!busy) onOpenChange(false);
            }}
          >
            {cancelLabel}
          </Button>
          <Button
            variant="danger"
            loading={busy}
            aria-busy={busy || undefined}
            disabled={!checked}
            onClick={() => void handleClick()}
          >
            {confirmLabel}
          </Button>
        </div>
      }
    >
      <div className="settings-confirm">
        {impact ? <InfoBar tone="danger">{impact}</InfoBar> : null}
        <Checkbox
          checked={checked}
          onChange={(event) => setChecked(event.target.checked)}
          label={checkboxLabel}
        />
      </div>
    </Dialog>
  );
}

interface ConfirmDialogShellProps {
  open: boolean;
  title: string;
  description: string;
  impact?: string;
  confirmLabel: string;
  cancelLabel: string;
  loading?: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void | Promise<void>;
}

/** Non-checkbox confirmation for discrete actions (run now, reset certificate). */
function ConfirmDialogShell({
  open,
  title,
  description,
  impact,
  confirmLabel,
  cancelLabel,
  loading = false,
  onOpenChange,
  onConfirm,
}: ConfirmDialogShellProps) {
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const [pendingLocal, setPendingLocal] = useState(false);
  const busy = loading || pendingLocal;
  const hasImpact = Boolean(impact);

  async function handleClick() {
    if (busy) return;
    try {
      const result = onConfirm();
      if (result && typeof (result as Promise<void>).then === 'function') {
        setPendingLocal(true);
        try {
          await result;
        } catch {
          // Reported by the caller; dialog stays open.
        } finally {
          setPendingLocal(false);
        }
      }
    } catch {
      // Reported by the caller.
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
      title={title}
      description={description}
      size="sm"
      className="ui-confirm-dialog"
      hideCloseButton
      dismissible={!busy}
      closeOnBackdrop={!busy}
      initialFocusRef={hasImpact ? cancelRef : confirmRef}
      footer={
        <div className="ui-confirm-dialog__actions">
          <Button
            ref={cancelRef}
            variant="secondary"
            disabled={busy}
            onClick={() => {
              if (!busy) onOpenChange(false);
            }}
          >
            {cancelLabel}
          </Button>
          <Button
            ref={confirmRef}
            variant="danger"
            loading={busy}
            aria-busy={busy || undefined}
            onClick={() => void handleClick()}
          >
            {confirmLabel}
          </Button>
        </div>
      }
    >
      {impact ? (
        <div className="settings-confirm">
          <InfoBar tone="danger">{impact}</InfoBar>
        </div>
      ) : (
        <span className="sr-only">{title}</span>
      )}
    </Dialog>
  );
}
