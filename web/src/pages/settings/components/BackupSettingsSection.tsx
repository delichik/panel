import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  CloudUpload,
  DatabaseBackup,
  Download,
  Eye,
  MoreHorizontal,
  RefreshCw,
  RotateCcw,
  Trash2,
} from '@/icons';
import { ApiError } from '@/api/client';
import { settingsApi } from '@/api/settings';
import { saveBlobDownload } from '@/api/download';
import {
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  EmptyState,
  FormField,
  IconButton,
  InfoBar,
  Input,
  Menu,
  SegmentedControl,
  Skeleton,
  Switch,
  useErrorDialog,
  useToast,
  type MenuItem,
} from '@/components/ui';
import { useI18n } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import type {
  BackupRecordItem,
  RestorePreflightResponse,
  RuntimeBackupSettings,
  RuntimeBackupUpdate,
  RuntimeSettings,
} from '@/types/settings';
import {
  browserTimeZoneLabel,
  formatDateTime,
  localTimeOfDayToUtc,
  utcTimeOfDayToLocal,
} from '@/utils/datetime';
import { useDebouncedAutoSave } from '../useDebouncedAutoSave';
import {
  AutoSaveStatus,
  FieldError,
  SettingsCard,
  SettingsSection,
  useAutoSaveLabels,
} from '../SettingsPrimitives';
import SecretRevealDialog, { type SecretRevealItem } from './SecretRevealDialog';
import '../settings.css';
import './backup.css';

function resolveApiErrorMessage(err: unknown, fallback: string) {
  return err instanceof Error && err.message ? err.message : fallback;
}

const scheduleTimePattern = /^([01]\d|2[0-3]):[0-5]\d$/;

interface BackupFormState {
  systemEnabled: boolean;
  appsEnabled: boolean;
  scheduleTimeLocal: string;
  retentionCount: string;
  includeMetrics: boolean;
  includeLogs: boolean;
  passwordInput: string;
}

function formFromProps(cfg?: RuntimeBackupSettings, passwordInput = ''): BackupFormState {
  return {
    systemEnabled: Boolean(cfg?.systemEnabled),
    appsEnabled: Boolean(cfg?.appsEnabled),
    scheduleTimeLocal: utcTimeOfDayToLocal(cfg?.scheduleTime || '03:00'),
    retentionCount: String(cfg?.retentionCount || 7),
    includeMetrics: Boolean(cfg?.includeMetrics),
    includeLogs: Boolean(cfg?.includeLogs),
    passwordInput,
  };
}

function parseRetention(rawValue: string): number | null {
  const raw = rawValue.trim();
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 365 ? parsed : null;
}

export interface BackupSettingsSectionProps {
  backupSettings?: RuntimeBackupSettings;
  onUpdated?: (settings: RuntimeSettings) => void;
}

export interface BackupSettingsSectionHandle {
  cancel: () => void;
  dispose: () => void;
  reload: (source?: RuntimeBackupSettings) => void;
  status: string;
}

interface AcknowledgeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  impact?: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  requireCheckbox?: boolean;
  checkboxLabel?: string;
  tone?: 'primary' | 'danger';
  loading?: boolean;
  onConfirm: () => void | Promise<void>;
  children?: ReactNode;
}

/**
 * Confirmation dialog with an explicit acknowledgement checkbox for
 * irreversible restore/overwrite actions (SM-05: dangerous actions keep an
 * independent confirmation). Built on the shared Dialog; defaults focus to
 * Cancel for destructive actions and the confirm button stays disabled until
 * the checkbox is ticked.
 */
function AcknowledgeDialog({
  open,
  onOpenChange,
  title,
  description,
  impact,
  confirmLabel,
  cancelLabel,
  requireCheckbox = false,
  checkboxLabel,
  tone = 'danger',
  loading = false,
  onConfirm,
  children,
}: AcknowledgeDialogProps) {
  const [ack, setAck] = useState(false);
  const [pending, setPending] = useState(false);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const busy = loading || pending;

  useEffect(() => {
    if (open) {
      setAck(false);
      setPending(false);
    }
  }, [open]);

  async function handleConfirm() {
    if (busy || (requireCheckbox && !ack)) return;
    try {
      const result = onConfirm();
      if (result && typeof (result as Promise<void>).then === 'function') {
        setPending(true);
        try {
          await result;
        } catch {
          // Caller reports the error and leaves the dialog open for retry.
        } finally {
          setPending(false);
        }
      }
    } catch {
      // Synchronous failure is reported by the caller; keep the dialog open.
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
      initialFocusRef={tone === 'danger' ? cancelRef : undefined}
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
            variant={tone === 'danger' ? 'danger' : 'primary'}
            loading={busy}
            disabled={requireCheckbox && !ack}
            onClick={() => void handleConfirm()}
          >
            {confirmLabel}
          </Button>
        </div>
      }
    >
      <div className="ui-confirm-dialog__content backup-dialog">
        {impact ? <p className="backup-dialog__impact">{impact}</p> : null}
        {children}
        {requireCheckbox ? (
          <Checkbox
            checked={ack}
            onChange={(event) => setAck(event.target.checked)}
            label={checkboxLabel}
            disabled={busy}
          />
        ) : null}
      </div>
    </Dialog>
  );
}

/**
 * Unified backup partition (UI-SET / backups page): policy auto-save, backup
 * repository list + run-now/download/delete, restore from an existing record
 * and restore from an uploaded backup archive. Mirrors the legacy
 * `BackupSettingsSection` including its confirmations and maintenance probe.
 */
const BackupSettingsSection = forwardRef<BackupSettingsSectionHandle, BackupSettingsSectionProps>(
  function BackupSettingsSection({ backupSettings, onUpdated }, ref) {
    const onUpdatedRef = useRef(onUpdated);
    onUpdatedRef.current = onUpdated;

    const { t } = useI18n();
    const session = useSessionStore();
    const toast = useToast();
    const notifyError = useErrorDialog();
    const labels = useAutoSaveLabels();

    const canManageSettings = !session.ready || session.can('settings.manage');
    const canExportBackups = !session.ready || session.can('backups.export');
    const canRestoreBackups = !session.ready || session.can('backups.restore');
    const canRevealSecret = session.can('secrets.read');
    const canManageSettingsRef = useRef(canManageSettings);
    canManageSettingsRef.current = canManageSettings;
    const canExportRef = useRef(canExportBackups);
    canExportRef.current = canExportBackups;

    const [form, setForm] = useState<BackupFormState>(() => formFromProps(backupSettings));
    const formRef = useRef(form);

    const applyForm = useCallback((next: BackupFormState) => {
      formRef.current = next;
      setForm(next);
    }, []);

    const syncFromProps = useCallback(
      (cfg?: RuntimeBackupSettings) => {
        if (!cfg) return;
        applyForm(formFromProps(cfg, formRef.current.passwordInput));
      },
      [applyForm],
    );

    const [savingPassword, setSavingPassword] = useState(false);
    const [runningSystem, setRunningSystem] = useState(false);
    const [runningApps, setRunningApps] = useState(false);

    const [records, setRecords] = useState<BackupRecordItem[]>([]);
    const [totalBytes, setTotalBytes] = useState(0);
    const [loadingRecords, setLoadingRecords] = useState(false);
    const [recordsError, setRecordsError] = useState('');
    const [kindFilter, setKindFilter] = useState<'all' | 'system' | 'application'>('all');
    const [busyRecordId, setBusyRecordId] = useState<string | null>(null);
    const [deletingId, setDeletingId] = useState<string | null>(null);

    const [deleteTarget, setDeleteTarget] = useState<BackupRecordItem | null>(null);
    const [restoreRecordTarget, setRestoreRecordTarget] = useState<BackupRecordItem | null>(null);
    const [restoreRecordPassword, setRestoreRecordPassword] = useState('');
    const [restoringRecord, setRestoringRecord] = useState(false);

    const [uploadPassword, setUploadPassword] = useState('');
    const [uploadPreflight, setUploadPreflight] = useState<RestorePreflightResponse | null>(null);
    const [uploadConfirm, setUploadConfirm] = useState(false);
    const [uploadPreflighting, setUploadPreflighting] = useState(false);
    const [uploadConfirming, setUploadConfirming] = useState(false);
    const [uploadNeedsPassword, setUploadNeedsPassword] = useState(false);
    const [uploadConfirmDialogOpen, setUploadConfirmDialogOpen] = useState(false);
    const fileInputRef = useRef<HTMLInputElement | null>(null);

    const [restoreRestarting, setRestoreRestarting] = useState(false);
    const [restorePendingManual, setRestorePendingManual] = useState(false);
    const restoreProbeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const runTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);

    const [backupPasswordOpen, setBackupPasswordOpen] = useState(false);
    const [backupPasswordLoading, setBackupPasswordLoading] = useState(false);
    const [backupPasswordError, setBackupPasswordError] = useState('');
    const [backupPasswordItems, setBackupPasswordItems] = useState<SecretRevealItem[]>([]);

    const passwordConfigured = Boolean(backupSettings?.passwordConfigured);
    const passwordTooShort = form.passwordInput.length > 0 && form.passwordInput.length < 6;

    const retentionValue = useMemo(() => parseRetention(form.retentionCount), [form.retentionCount]);

    const fieldErrors = useMemo<Record<string, string>>(() => {
      const errors: Record<string, string> = {};
      if (!scheduleTimePattern.test(form.scheduleTimeLocal.trim())) {
        errors.scheduleTimeLocal = 'settingsPage.validationAutoUpdateScheduleTime';
      }
      if (retentionValue === null) {
        errors.retentionCount = 'settingsPage.backupRetentionInvalid';
      }
      return errors;
    }, [form.scheduleTimeLocal, retentionValue]);

    const filteredRecords = useMemo(() => {
      if (kindFilter === 'all') return records;
      return records.filter((item) => item.kind === kindFilter);
    }, [kindFilter, records]);

    function collectPolicyPayload(): RuntimeBackupUpdate | null {
      if (!canManageSettingsRef.current) return null;
      const current = formRef.current;
      const localTime = current.scheduleTimeLocal.trim();
      if (!scheduleTimePattern.test(localTime)) return null;
      const retention = parseRetention(current.retentionCount);
      if (retention === null) return null;
      return {
        systemEnabled: current.systemEnabled,
        appsEnabled: current.appsEnabled,
        scheduleTime: localTimeOfDayToUtc(localTime),
        retentionCount: retention,
        includeMetrics: current.includeMetrics,
        includeLogs: current.includeLogs,
      };
    }

    const policyAutoSave = useDebouncedAutoSave<RuntimeBackupUpdate, RuntimeSettings>({
      save: (payload) => settingsApi.updateBackup(payload),
      onSaved(updated, _payload, meta) {
        onUpdatedRef.current?.(updated);
        if (!meta.queued) syncFromProps(updated.backup);
        void loadBackups();
      },
    });
    const policyStatusRef = useRef(policyAutoSave.status);
    policyStatusRef.current = policyAutoSave.status;

    useEffect(() => {
      if (policyStatusRef.current === 'saving' || policyStatusRef.current === 'pending') return;
      syncFromProps(backupSettings);
    }, [backupSettings, syncFromProps]);

    function schedulePolicySave() {
      if (!canManageSettingsRef.current) return;
      policyAutoSave.schedule(collectPolicyPayload);
    }

    function updatePolicyField<K extends keyof BackupFormState>(key: K, value: BackupFormState[K]) {
      applyForm({ ...formRef.current, [key]: value });
      schedulePolicySave();
    }

    function formatBytes(bytes: number): string {
      if (!bytes || bytes <= 0) return '0 B';
      const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
      let index = 0;
      let value = bytes;
      while (value >= 1024 && index < units.length - 1) {
        value /= 1024;
        index++;
      }
      return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
    }

    async function loadBackups() {
      if (!canExportRef.current) return;
      setLoadingRecords(true);
      setRecordsError('');
      try {
        const resp = await settingsApi.listBackups();
        setRecords(resp.items ?? []);
        setTotalBytes(resp.totalBytes ?? 0);
      } catch (err) {
        setRecordsError(resolveApiErrorMessage(err, t('settingsPage.backupLoadFailed')));
      } finally {
        setLoadingRecords(false);
      }
    }

    async function savePassword() {
      const passwordInput = formRef.current.passwordInput;
      if (!canManageSettingsRef.current || !passwordInput.trim() || passwordInput.length < 6) return;
      setSavingPassword(true);
      try {
        const updated = await settingsApi.updateBackup({ password: passwordInput });
        applyForm({ ...formRef.current, passwordInput: '' });
        onUpdatedRef.current?.(updated);
        toast.success(t('settingsPage.backupPasswordSaved'));
      } catch (err) {
        notifyError(resolveApiErrorMessage(err, t('settingsPage.backupSaveFailed')), err);
      } finally {
        setSavingPassword(false);
      }
    }

    function scheduleRecordsReload(delay: number) {
      const handle = setTimeout(() => {
        runTimersRef.current = runTimersRef.current.filter((value) => value !== handle);
        void loadBackups();
      }, delay);
      runTimersRef.current.push(handle);
    }

    async function runSystemBackupNow() {
      setRunningSystem(true);
      try {
        await settingsApi.runSystemBackup();
        toast.success(t('settingsPage.backupTaskStarted'));
        scheduleRecordsReload(2500);
      } catch (err) {
        notifyError(resolveApiErrorMessage(err, t('settingsPage.backupRunFailed')), err);
      } finally {
        setRunningSystem(false);
      }
    }

    async function runAppsBackupNow() {
      setRunningApps(true);
      try {
        await settingsApi.runApplicationsBackup();
        toast.success(t('settingsPage.backupAppsTaskStarted'));
        scheduleRecordsReload(3000);
      } catch (err) {
        notifyError(resolveApiErrorMessage(err, t('settingsPage.backupRunFailed')), err);
      } finally {
        setRunningApps(false);
      }
    }

    async function downloadRecord(item: BackupRecordItem) {
      setBusyRecordId(item.id);
      try {
        const result = await settingsApi.downloadBackup(item.id, item.filename);
        saveBlobDownload(result);
      } catch (err) {
        notifyError(resolveApiErrorMessage(err, t('settingsPage.backupDownloadFailed')), err);
      } finally {
        setBusyRecordId(null);
      }
    }

    async function confirmDeleteRecord() {
      if (!deleteTarget) return;
      const target = deleteTarget;
      setDeletingId(target.id);
      try {
        await settingsApi.deleteBackup(target.id);
        setDeleteTarget(null);
        toast.success(t('settingsPage.backupDeleted'));
        await loadBackups();
      } catch (err) {
        notifyError(resolveApiErrorMessage(err, t('settingsPage.backupDeleteFailed')), err);
      } finally {
        setDeletingId(null);
      }
    }

    function openRestoreRecordDialog(item: BackupRecordItem) {
      setRestoreRecordTarget(item);
      setRestoreRecordPassword('');
    }

    function clearRestoreProbeTimer() {
      if (restoreProbeTimerRef.current !== null) {
        clearTimeout(restoreProbeTimerRef.current);
        restoreProbeTimerRef.current = null;
      }
    }

    function startRestoreMaintenanceProbe() {
      clearRestoreProbeTimer();
      const probe = async () => {
        try {
          const res = await fetch('/api/v1/restore/status', { cache: 'no-store' });
          if (res.status === 401 || res.ok) {
            window.location.href = '/maintenance/restore';
            return;
          }
        } catch {
          // The server is restarting into the maintenance restore app.
        }
        restoreProbeTimerRef.current = setTimeout(() => {
          void probe();
        }, 1500);
      };
      restoreProbeTimerRef.current = setTimeout(() => {
        void probe();
      }, 1800);
    }

    function handleSystemRestoreStarted(restartSupported: boolean) {
      if (restartSupported) {
        setRestoreRestarting(true);
        setRestorePendingManual(false);
        startRestoreMaintenanceProbe();
      } else {
        setRestoreRestarting(false);
        setRestorePendingManual(true);
      }
    }

    async function executeRestoreRecord() {
      if (!restoreRecordTarget) return;
      const target = restoreRecordTarget;
      setRestoringRecord(true);
      try {
        const res = await settingsApi.restoreBackupRecord(target.id, {
          confirmOverwrite: true,
          ...(restoreRecordPassword.trim() ? { password: restoreRecordPassword } : {}),
        });
        setRestoreRecordTarget(null);
        if (target.kind === 'application') {
          toast.success(t('settingsPage.backupAppRestored'));
          void loadBackups();
          return;
        }
        handleSystemRestoreStarted(Boolean(res.restartSupported));
      } catch (err) {
        notifyError(resolveApiErrorMessage(err, t('settingsPage.backupRestoreFailed')), err);
      } finally {
        setRestoringRecord(false);
      }
    }

  async function handleUploadRestoreFile(file: File) {
    setUploadPreflight(null);
    setUploadConfirm(false);
    setUploadNeedsPassword(false);
    setUploadPreflighting(true);
    try {
      const resp = await settingsApi.preflightRestore(file, uploadPassword);
      setUploadPreflight(resp);
    } catch (err) {
      if (
        err instanceof ApiError &&
        (err.code === 'restore_password_required' || err.code === 'restore_password_invalid')
      ) {
        setUploadNeedsPassword(true);
        focusUploadPassword();
        // The inline warning already explains the next step; a global error
        // dialog would only repeat it (and in the backend language).
        return;
      }
      notifyError(t('settingsPage.backupPreflightFailed'), err);
    } finally {
      setUploadPreflighting(false);
    }
  }

  async function recheckUploadPreflight() {
    if (!uploadFileRef.current) return;
    setUploadPreflighting(true);
    try {
      const uploadId = uploadPreflightRef.current?.uploadId || '';
      const file = uploadFileRef.current;
      const resp = uploadId
        ? await settingsApi.preflightRestoreByUploadId(uploadId, uploadPassword)
        : await settingsApi.preflightRestore(file, uploadPassword);
      setUploadPreflight(resp);
      setUploadNeedsPassword(false);
    } catch (err) {
      if (
        err instanceof ApiError &&
        (err.code === 'restore_password_required' || err.code === 'restore_password_invalid')
      ) {
        setUploadNeedsPassword(true);
        focusUploadPassword();
        return;
      }
      notifyError(t('settingsPage.backupPreflightFailed'), err);
    } finally {
      setUploadPreflighting(false);
    }
  }

  function focusUploadPassword() {
    window.requestAnimationFrame(() => {
      const input = document.getElementById('backup-upload-password');
      if (input instanceof HTMLInputElement) {
        input.focus();
        input.select();
      }
    });
  }

    async function confirmUploadRestore() {
      const file = uploadFileRef.current;
      const uploadId = uploadPreflightRef.current?.uploadId || '';
      if (!uploadPreflightRef.current || !uploadConfirm || (!file && !uploadId)) return;
      setUploadConfirming(true);
      try {
        const resp = uploadId
          ? await settingsApi.confirmRestoreByUploadId(uploadId, uploadPassword, true)
          : await settingsApi.confirmRestore(file as File, uploadPassword, true);
        setUploadConfirmDialogOpen(false);
        handleSystemRestoreStarted(Boolean(resp.restartSupported));
      } catch (err) {
        notifyError(resolveApiErrorMessage(err, t('settingsPage.backupRestoreFailed')), err);
      } finally {
        setUploadConfirming(false);
      }
    }

    async function openRevealBackupPassword() {
      setBackupPasswordOpen(true);
      setBackupPasswordLoading(true);
      setBackupPasswordError('');
      setBackupPasswordItems([]);
      try {
        const secret = await settingsApi.backupPassword();
        if (secret.configured && secret.password) {
          setBackupPasswordItems([
            {
              key: 'backupPassword',
              label: t('settingsPage.backupEncryptionPassword'),
              value: secret.password,
              filename: 'backup-password.txt',
            },
          ]);
        }
      } catch (err) {
        setBackupPasswordError(err instanceof Error ? err.message : t('common.loadFailed'));
      } finally {
        setBackupPasswordLoading(false);
      }
    }

    const backupSettingsRef = useRef(backupSettings);
    backupSettingsRef.current = backupSettings;
    const uploadFileRef = useRef<File | null>(null);
    const uploadPreflightRef = useRef<RestorePreflightResponse | null>(null);
    uploadPreflightRef.current = uploadPreflight;

    const cancel = () => policyAutoSave.cancel();
    const dispose = () => policyAutoSave.dispose();
    const reload = (source?: RuntimeBackupSettings) => {
      policyAutoSave.cancel();
      syncFromProps(source ?? backupSettingsRef.current);
      void loadBackups();
    };

    useImperativeHandle(ref, () => ({
      cancel,
      dispose,
      reload,
      status: policyAutoSave.status,
    }));

    useEffect(() => {
      void loadBackups();
      return () => {
        runTimersRef.current.forEach((timer) => clearTimeout(timer));
        runTimersRef.current = [];
        clearRestoreProbeTimer();
        policyAutoSave.dispose();
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    function handleFileInputChange(file: File | null) {
      uploadFileRef.current = file;
      if (!file) return;
      void handleUploadRestoreFile(file);
    }

    return (
      <div className="settings-stack backup-section">
        {!passwordConfigured ? (
          <InfoBar tone="warning" title={t('settingsPage.backupPasswordMissingTitle')}>
            {t('settingsPage.backupPasswordMissingHint')}
          </InfoBar>
        ) : null}

        {restoreRestarting || restorePendingManual ? (
          <InfoBar
            tone="warning"
            title={restoreRestarting ? t('settingsPage.restartingHint') : t('settingsPage.pendingHint')}
          />
        ) : null}

        {canExportBackups ? (
          <SettingsSection
            title={t('settingsPage.backupRepoTitle')}
            description={t('settingsPage.backupRepoDescription', {
              size: formatBytes(totalBytes),
              count: records.length,
            })}
            actions={
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<RefreshCw size={14} aria-hidden="true" />}
                  loading={loadingRecords}
                  onClick={() => void loadBackups()}
                >
                  {t('common.refresh')}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  icon={<DatabaseBackup size={14} aria-hidden="true" />}
                  disabled={!passwordConfigured}
                  loading={runningSystem}
                  onClick={() => void runSystemBackupNow()}
                >
                  {t('settingsPage.backupRunSystemNow')}
                </Button>
                <Menu
                  align="end"
                  ariaLabel={t('settingsPage.backupMoreActions')}
                  trigger={
                    <IconButton
                      size="sm"
                      variant="ghost"
                      label={t('settingsPage.backupMoreActions')}
                      icon={<MoreHorizontal size={16} aria-hidden="true" />}
                    />
                  }
                  items={[
                    {
                      label: t('settingsPage.backupRunAppsNow'),
                      icon: <DatabaseBackup size={14} aria-hidden="true" />,
                      disabled: !passwordConfigured || !form.appsEnabled || runningApps,
                      onSelect: () => void runAppsBackupNow(),
                    },
                  ]}
                />
              </>
            }
          >
            <div className="backup-filter">
              <SegmentedControl
                size="sm"
                value={kindFilter}
                onChange={(value) => setKindFilter(value as 'all' | 'system' | 'application')}
                ariaLabel={t('settingsPage.backupKindFilter')}
                options={[
                  { value: 'all', label: t('common.all') },
                  { value: 'system', label: t('settingsPage.backupKindSystem') },
                  { value: 'application', label: t('settingsPage.backupKindApplication') },
                ]}
              />
            </div>

            {recordsError && !records.length ? (
              <div className="backup-inline-pad">
                <EmptyState
                  icon={<DatabaseBackup size={22} aria-hidden="true" />}
                  title={t('common.loadFailed')}
                  description={recordsError}
                  action={
                    <Button size="sm" loading={loadingRecords} onClick={() => void loadBackups()}>
                      {t('common.retry')}
                    </Button>
                  }
                />
              </div>
            ) : loadingRecords && !records.length ? (
              <div className="backup-records" aria-busy="true">
                {[0, 1, 2].map((item) => (
                  <div key={item} className="backup-record backup-record--skeleton">
                    <div className="backup-record__main">
                      <Skeleton width={224} height={15} />
                      <Skeleton width={288} height={13} />
                    </div>
                    <div className="backup-record__actions">
                      <Skeleton width={32} height={32} radius={8} />
                    </div>
                  </div>
                ))}
              </div>
            ) : filteredRecords.length === 0 ? (
              <div className="backup-inline-pad">
                <EmptyState
                  icon={<DatabaseBackup size={22} aria-hidden="true" />}
                  title={t('settingsPage.backupRepoEmptyTitle')}
                  description={t('settingsPage.backupRepoEmptyDescription')}
                />
              </div>
            ) : (
              <>
                {recordsError ? (
                  <div className="backup-inline-pad">
                    <InfoBar tone="warning">
                      <div className="backup-inline-actions">
                        <span>{recordsError}</span>
                        <Button size="sm" variant="secondary" loading={loadingRecords} onClick={() => void loadBackups()}>
                          {t('common.retry')}
                        </Button>
                      </div>
                    </InfoBar>
                  </div>
                ) : null}
                <div className="backup-records">
                  {filteredRecords.map((item) => {
                    const displayName =
                      item.kind === 'application'
                        ? item.applicationName || item.applicationId || item.filename
                        : item.filename;
                    const recordBusy = busyRecordId === item.id || deletingId === item.id;
                    const recordActions: MenuItem[] = [
                      {
                        label: t('common.download'),
                        icon: <Download size={14} aria-hidden="true" />,
                        disabled: recordBusy,
                        onSelect: () => void downloadRecord(item),
                      },
                      ...(canRestoreBackups
                        ? [
                            {
                              label: t('settingsPage.restoreAction'),
                              icon: <RotateCcw size={14} aria-hidden="true" />,
                              disabled: recordBusy,
                              onSelect: () => openRestoreRecordDialog(item),
                            },
                          ]
                        : []),
                      {
                        label: t('common.delete'),
                        icon: <Trash2 size={14} aria-hidden="true" />,
                        danger: true,
                        separatorBefore: true,
                        disabled: recordBusy,
                        onSelect: () => setDeleteTarget(item),
                      },
                    ];
                    return (
                      <div key={item.id} className="backup-record">
                        <div className="backup-record__main">
                          <div className="backup-record__title-row">
                            <Badge tone={item.kind === 'system' ? 'info' : 'neutral'}>
                              {item.kind === 'system'
                                ? t('settingsPage.backupKindSystem')
                                : t('settingsPage.backupKindApplication')}
                            </Badge>
                            <strong className="backup-record__title" title={displayName}>
                              {displayName}
                            </strong>
                            <Badge tone="neutral">
                              {item.trigger === 'scheduled'
                                ? t('settingsPage.backupTriggerScheduled')
                                : t('settingsPage.backupTriggerManual')}
                            </Badge>
                          </div>
                          <div className="backup-record__meta">
                            <span>{formatDateTime(item.createdAt)}</span>
                            <span>{formatBytes(item.sizeBytes)}</span>
                            {item.kind === 'application' && item.serverName ? <span>{item.serverName}</span> : null}
                            <span className="backup-record__path">{item.relativePath}</span>
                          </div>
                        </div>
                        <div className="backup-record__actions">
                          <Menu
                            align="end"
                            ariaLabel={t('settingsPage.backupRecordActions', { name: displayName })}
                            trigger={
                              <IconButton
                                size="sm"
                                variant="ghost"
                                label={t('settingsPage.backupRecordActions', { name: displayName })}
                                icon={<MoreHorizontal size={16} aria-hidden="true" />}
                                loading={busyRecordId === item.id}
                                disabled={deletingId === item.id}
                              />
                            }
                            items={recordActions}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </SettingsSection>
        ) : null}

        {canRestoreBackups ? (
          <SettingsSection
            title={t('settingsPage.restore')}
            description={t('settingsPage.restoreUploadDescription')}
            footer={
              <Button
                className="backup-upload__confirm"
                variant="danger"
                icon={<CloudUpload size={14} aria-hidden="true" />}
                disabled={!uploadPreflight || !uploadConfirm}
                loading={uploadConfirming}
                onClick={() => setUploadConfirmDialogOpen(true)}
              >
                {t('settingsPage.confirmRestore')}
              </Button>
            }
          >
            <SettingsCard
              htmlFor="backup-upload-password"
              title={t('settingsPage.backupPassword')}
              control={
                <div className="backup-upload__password">
                  <Input
                    id="backup-upload-password"
                    aria-label={t('settingsPage.backupPassword')}
                    className="backup-upload__password-input"
                    type="password"
                    autoComplete="off"
                    value={uploadPassword}
                    onChange={(event) => setUploadPassword(event.target.value)}
                  />
                  {uploadFileRef.current && (uploadNeedsPassword || !uploadPreflight) ? (
                    <Button
                      variant="secondary"
                      loading={uploadPreflighting}
                      onClick={() => void recheckUploadPreflight()}
                    >
                      {t('settingsPage.recheckRestoreFile')}
                    </Button>
                  ) : null}
                </div>
              }
            />
            <SettingsCard
              stacked
              invalid={uploadNeedsPassword}
              control={
                <div className="backup-upload">
                  <input
                    ref={fileInputRef}
                    id="backup-restore-file"
                    type="file"
                    className="backup-upload__input"
                    accept=".panel-backup,application/octet-stream"
                    aria-label={t('settingsPage.selectRestoreFile')}
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0] ?? null;
                      event.currentTarget.value = '';
                      handleFileInputChange(file);
                    }}
                  />
                  <div className="backup-upload__row">
                    <Button
                      variant="secondary"
                      icon={<CloudUpload size={14} aria-hidden="true" />}
                      loading={uploadPreflighting}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      {uploadFileRef.current ? uploadFileRef.current.name : t('settingsPage.selectRestoreFile')}
                    </Button>
                    {uploadFileRef.current ? (
                      <span className="settings-caption backup-upload__filename">
                        {formatBytes(uploadFileRef.current.size)}
                      </span>
                    ) : null}
                  </div>
                  {uploadNeedsPassword ? (
                    <InfoBar tone="warning">{t('settingsPage.backupPasswordRequired')}</InfoBar>
                  ) : null}
                  {uploadPreflight ? (
                    <InfoBar tone="info">
                      {t('settingsPage.restoreManifest', {
                        version: uploadPreflight.manifest.panelVersion,
                        count: uploadPreflight.manifest.files.length,
                      })}
                    </InfoBar>
                  ) : null}
                </div>
              }
            />
            <SettingsCard>
              <Checkbox
                checked={uploadConfirm}
                onChange={(event) => setUploadConfirm(event.target.checked)}
                label={t('settingsPage.confirmRestoreOverwrite')}
              />
            </SettingsCard>
          </SettingsSection>
        ) : null}

        {canManageSettings ? (
          <SettingsSection
            title={t('settingsPage.backupPolicyTitle')}
            description={t('settingsPage.backupPolicyDescription')}
            actions={<AutoSaveStatus status={policyAutoSave.status} labels={labels} onRetry={() => void policyAutoSave.flush()} />}
          >
            <SettingsCard
              stacked
              title={t('settingsPage.backupEncryptionPassword')}
              description={t('settingsPage.backupEncryptionPasswordHint')}
              invalid={passwordTooShort}
              control={
                <div className="backup-password-row">
                  <Badge tone={passwordConfigured ? 'success' : 'warning'}>
                    {passwordConfigured ? t('settingsPage.configured') : t('settingsPage.notConfigured')}
                  </Badge>
                  {passwordConfigured && canRevealSecret ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<Eye size={14} aria-hidden="true" />}
                      onClick={() => void openRevealBackupPassword()}
                    >
                      {t('secrets.reveal')}
                    </Button>
                  ) : null}
                  <Input
                    aria-label={t('settingsPage.backupEncryptionPassword')}
                    invalid={passwordTooShort}
                    className="backup-password-row__input"
                    type="password"
                    autoComplete="new-password"
                    value={form.passwordInput}
                    onChange={(event) => applyForm({ ...formRef.current, passwordInput: event.target.value })}
                    placeholder={
                      passwordConfigured
                        ? t('settingsPage.backupPasswordReplacePlaceholder')
                        : t('settingsPage.backupPasswordPlaceholder')
                    }
                  />
                  <Button
                    variant="primary"
                    loading={savingPassword}
                    disabled={!form.passwordInput.trim() || passwordTooShort}
                    onClick={() => void savePassword()}
                  >
                    {t('settingsPage.savePassword')}
                  </Button>
                </div>
              }
              hint={
                passwordTooShort ? (
                  <FieldError>{t('settingsPage.backupPasswordTooShort')}</FieldError>
                ) : null
              }
            />

            <SettingsCard
              title={t('settingsPage.backupSystemScheduled')}
              description={t('settingsPage.backupSystemScheduledHint')}
              control={
                <Switch
                  checked={form.systemEnabled}
                  aria-label={t('settingsPage.backupSystemScheduled')}
                  onChange={(value) => updatePolicyField('systemEnabled', value)}
                />
              }
            />

            <SettingsCard
              title={t('settingsPage.backupAppsEnabled')}
              description={t('settingsPage.backupAppsEnabledHint')}
              control={
                <Switch
                  checked={form.appsEnabled}
                  aria-label={t('settingsPage.backupAppsEnabled')}
                  onChange={(value) => updatePolicyField('appsEnabled', value)}
                />
              }
            />

            <SettingsCard
              htmlFor="settings-backup-schedule-time"
              title={t('settingsPage.backupScheduleTime')}
              description={t('settingsPage.backupScheduleTimeHint')}
              invalid={Boolean(fieldErrors.scheduleTimeLocal)}
              control={
                <div className="backup-time-control">
                  <Input
                    id="settings-backup-schedule-time"
                    type="time"
                    className="backup-time-input"
                    value={form.scheduleTimeLocal}
                    invalid={Boolean(fieldErrors.scheduleTimeLocal)}
                    aria-label={t('settingsPage.backupScheduleTime')}
                    aria-describedby={
                      fieldErrors.scheduleTimeLocal ? 'settings-backup-schedule-time-error' : undefined
                    }
                    onChange={(event) => updatePolicyField('scheduleTimeLocal', event.target.value)}
                  />
                  <span className="settings-caption">
                    {t('settingsPage.backupScheduleTimezone', { tz: browserTimeZoneLabel() })}
                  </span>
                </div>
              }
              hint={
                fieldErrors.scheduleTimeLocal ? (
                  <FieldError id="settings-backup-schedule-time-error">
                    {t(fieldErrors.scheduleTimeLocal)}
                  </FieldError>
                ) : null
              }
            />

            <SettingsCard
              htmlFor="settings-backup-retention"
              title={t('settingsPage.backupRetentionCount')}
              description={t('settingsPage.backupRetentionCountHint')}
              invalid={Boolean(fieldErrors.retentionCount)}
              control={
                <Input
                  id="settings-backup-retention"
                  type="number"
                  inputMode="numeric"
                  className="settings-input backup-retention-input"
                  min={1}
                  max={365}
                  step={1}
                  value={form.retentionCount}
                  invalid={Boolean(fieldErrors.retentionCount)}
                  aria-label={t('settingsPage.backupRetentionCount')}
                  aria-describedby={
                    fieldErrors.retentionCount ? 'settings-backup-retention-error' : undefined
                  }
                  onChange={(event) => updatePolicyField('retentionCount', event.target.value)}
                />
              }
              hint={
                fieldErrors.retentionCount ? (
                  <FieldError id="settings-backup-retention-error">
                    {t(fieldErrors.retentionCount)}
                  </FieldError>
                ) : null
              }
            />

            <SettingsCard
              title={t('settingsPage.backupIncludeMetrics')}
              description={t('settingsPage.backupIncludeMetricsHint')}
              control={
                <Switch
                  checked={form.includeMetrics}
                  aria-label={t('settingsPage.backupIncludeMetrics')}
                  onChange={(value) => updatePolicyField('includeMetrics', value)}
                />
              }
            />

            <SettingsCard
              title={t('settingsPage.backupIncludeLogs')}
              description={t('settingsPage.backupIncludeLogsHint')}
              control={
                <Switch
                  checked={form.includeLogs}
                  aria-label={t('settingsPage.backupIncludeLogs')}
                  onChange={(value) => updatePolicyField('includeLogs', value)}
                />
              }
            />

            {backupSettings?.lastRunAt ? (
              <SettingsCard>
                <span className="settings-caption">
                  {t('settingsPage.backupLastRun', {
                    time: formatDateTime(backupSettings.lastRunAt),
                    status: backupSettings.lastRunStatus || '-',
                  })}
                  {backupSettings.lastRunSummary ? ` · ${backupSettings.lastRunSummary}` : ''}
                </span>
              </SettingsCard>
            ) : null}
          </SettingsSection>
        ) : null}


        <ConfirmDialog
          open={Boolean(deleteTarget)}
          title={t('settingsPage.backupDeleteTitle')}
          description={t('settingsPage.backupDeleteDescription', { name: deleteTarget?.filename || '' })}
          confirmLabel={t('common.delete')}
          cancelLabel={t('common.cancel')}
          tone="danger"
          loading={Boolean(deleteTarget) && deletingId === deleteTarget?.id}
          onOpenChange={(open) => {
            if (!open) setDeleteTarget(null);
          }}
          onConfirm={() => void confirmDeleteRecord()}
        />

        <AcknowledgeDialog
          open={Boolean(restoreRecordTarget)}
          title={
            restoreRecordTarget?.kind === 'application'
              ? t('settingsPage.backupAppRestoreTitle')
              : t('settingsPage.confirmRestore')
          }
          impact={
            restoreRecordTarget?.kind === 'application'
              ? t('settingsPage.backupAppRestoreDescription', { name: restoreRecordTarget?.applicationName || '' })
              : t('settingsPage.backupSystemRestoreDescription')
          }
          confirmLabel={t('settingsPage.restoreAction')}
          cancelLabel={t('common.cancel')}
          requireCheckbox
          checkboxLabel={t('settingsPage.confirmRestoreOverwrite')}
          tone="danger"
          loading={restoringRecord}
          onOpenChange={(open) => {
            if (!open) setRestoreRecordTarget(null);
          }}
          onConfirm={() => void executeRestoreRecord()}
        >
          <FormField label={t('settingsPage.backupPassword')}>
            <Input
              value={restoreRecordPassword}
              onChange={(event) => setRestoreRecordPassword(event.target.value)}
              type="password"
              autoComplete="off"
              placeholder={t('settingsPage.backupRestorePasswordOptionalPlaceholder')}
            />
          </FormField>
        </AcknowledgeDialog>

        <AcknowledgeDialog
          open={uploadConfirmDialogOpen}
          title={t('settingsPage.confirmRestore')}
          impact={t('settingsPage.backupSystemRestoreDescription')}
          confirmLabel={t('settingsPage.confirmRestore')}
          cancelLabel={t('common.cancel')}
          requireCheckbox
          checkboxLabel={t('settingsPage.confirmRestoreOverwrite')}
          tone="danger"
          loading={uploadConfirming}
          onOpenChange={setUploadConfirmDialogOpen}
          onConfirm={() => void confirmUploadRestore()}
        />

        <SecretRevealDialog
          open={backupPasswordOpen}
          title={t('settingsPage.backupEncryptionPassword')}
          loading={backupPasswordLoading}
          error={backupPasswordError}
          items={backupPasswordItems}
          closeLabel={t('common.close')}
          showLabel={t('secrets.show')}
          hideLabel={t('secrets.hide')}
          copyLabel={t('common.copy')}
          copiedLabel={t('common.copied')}
          downloadLabel={t('common.download')}
          emptyLabel={t('secrets.empty')}
          onOpenChange={setBackupPasswordOpen}
        />
      </div>
    );
  },
);

export { BackupSettingsSection };
export default BackupSettingsSection;
