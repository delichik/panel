import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDown, ArrowUp, Plus, Trash2 } from '@/icons';
import type {
  HttpHeader,
  HttpRouteOptions,
  PanelFileDefinition,
  ReverseProxyPath,
  ReverseProxyRule,
  ReverseProxySecurityPolicy,
  TemplateVariableDefinition,
} from '@/types/applications';
import {
  Badge,
  Button,
  CodeEditor,
  Dialog,
  FormField,
  InfoBar,
  Input,
  Select,
  Switch,
  Textarea,
} from '@/components/ui';
import { inferCodeEditorLanguage } from '@/components/ui/codeEditorLanguage';
import { useI18n } from '@/i18n';
import { ProxySecurityOverrideFields, cleanSecurityPolicy } from '@/pages/facilities/ProxySecurityOverrideFields';
import type { RouteSummary } from '@/types/facilityApps';
import { GatewayAuthSection } from './GatewayAuthSection';
import {
  cloneProxyPath,
  defaultRouteOptions,
  makeProxyPath,
  makeProxyRule,
  normalizeGatewayAuthVer,
  validateCustomDirectives,
  type KeyValueRow,
  type MountRow,
  type PortRow,
} from './model';

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

/** Insert text at the current selection/cursor of a text input, then restore cursor after it. */
export function insertAtSelection(
  input: HTMLInputElement | HTMLTextAreaElement | null,
  value: string,
  text: string,
): { next: string; caret: number } {
  const start = input?.selectionStart ?? value.length;
  const end = input?.selectionEnd ?? value.length;
  const next = value.slice(0, start) + text + value.slice(end);
  return { next, caret: start + text.length };
}

function kindOptions() {
  return [
    { value: 'tcp', label: 'TCP' },
    { value: 'udp', label: 'UDP' },
  ];
}

const DOMAIN_PATTERN = /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
const PATH_PATTERN = /^\/(?!.*[\s;{}#"\\']).*$/;
const HEADER_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

export function normalizeDomain(value: string): string {
  return value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
}

interface DialogBaseProps {
  open: boolean;
  onClose: () => void;
}

/* ------------------------------------------------------------------ */
/* Env row dialog (UI-APP-015)                                         */
/* ------------------------------------------------------------------ */

export interface EnvRowDialogProps extends DialogBaseProps {
  row: KeyValueRow | null;
  variables: TemplateVariableDefinition[];
  catalogLoading: boolean;
  catalogError: string;
  onSave: (row: KeyValueRow) => void;
}

export function EnvRowDialog({ open, onClose, row, variables, catalogLoading, catalogError, onSave }: EnvRowDialogProps) {
  const { t } = useI18n();
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  const [errors, setErrors] = useState<{ key?: string; value?: string }>({});
  const [insertKey, setInsertKey] = useState('');
  const valueRef = useRef<HTMLInputElement | null>(null);
  const keyId = useId();
  const valueId = useId();

  useEffect(() => {
    if (!open) return;
    setKey(row?.key ?? '');
    setValue(row?.value ?? '');
    setErrors({});
    setInsertKey('');
  }, [open, row]);

  const insertOptions = useMemo(() => variables.map((variable) => {
    const prefix = variable.resourceName || variable.resourceId || variable.category || '';
    return {
      value: variable.templateExpression,
      label: `${prefix ? `${prefix} · ` : ''}${variable.key} — ${variable.templateExpression}`,
    };
  }), [variables]);

  function insert(variableValue: string) {
    setInsertKey('');
    if (!variableValue) return;
    const el = valueRef.current;
    const { next, caret } = insertAtSelection(el, value, variableValue);
    setValue(next);
    setErrors((prev) => ({ ...prev, value: undefined }));
    window.requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      try { el.setSelectionRange(caret, caret); } catch { /* noop */ }
    });
  }

  function submit() {
    const trimmedKey = key.trim();
    const nextErrors: { key?: string; value?: string } = {};
    if (!trimmedKey) nextErrors.key = t('appsUi.validation.envKey');
    else if (/\s/.test(trimmedKey)) nextErrors.key = t('appsUi.validation.envKey');
    if (Object.keys(nextErrors).length) {
      setErrors(nextErrors);
      return;
    }
    onSave(row ? { ...row, key: trimmedKey, value } : { id: `env-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, key: trimmedKey, value });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => { if (!next) onClose(); }}
      title={row ? t('appsUi.env.editTitle') : t('appsUi.env.addTitle')}
      description={t('appsUi.env.dialogHint')}
      size="md"
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>{t('v3.common.cancel')}</Button>
          <Button variant="primary" onClick={submit}>{t('v3.common.save')}</Button>
        </>
      )}
    >
      <div className="apps-form-grid">
        <FormField label={t('appsUi.env.key')} htmlFor={keyId} required error={errors.key}>
          <Input id={keyId} value={key} invalid={Boolean(errors.key)} placeholder="APP_ENV" onChange={(event) => { setKey(event.target.value); setErrors((prev) => ({ ...prev, key: undefined })); }} />
        </FormField>
        <FormField label={t('appsUi.env.value')} htmlFor={valueId} required error={errors.value}>
          <Input
            id={valueId}
            ref={valueRef}
            value={value}
            invalid={Boolean(errors.value)}
            placeholder={t('appsUi.env.valuePlaceholder')}
            autoComplete="off"
            onChange={(event) => { setValue(event.target.value); setErrors((prev) => ({ ...prev, value: undefined })); }}
          />
        </FormField>
        <FormField
          label={t('appsUi.env.insertVariable')}
          hint={catalogError
            ? t('appsUi.env.insertUnavailableHint')
            : catalogLoading
              ? t('v3.common.loading')
              : insertOptions.length
                ? t('appsUi.env.insertHint')
                : t('appsUi.env.noInsertableVariables')}
        >
          <Select
            value={insertKey}
            options={insertOptions}
            placeholder={t('appsUi.env.insertPlaceholder')}
            disabled={catalogLoading || Boolean(catalogError) || !insertOptions.length}
            onChange={(event) => insert(event.target.value)}
          />
        </FormField>
      </div>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ */
/* Port row dialog (UI-APP-015)                                        */
/* ------------------------------------------------------------------ */

export interface PortRowDialogProps extends DialogBaseProps {
  row: PortRow | null;
  defaultLabel: string;
  onSave: (row: PortRow) => void;
}

export function PortRowDialog({ open, onClose, row, defaultLabel, onSave }: PortRowDialogProps) {
  const { t } = useI18n();
  const [label, setLabel] = useState('');
  const [to, setTo] = useState('');
  const [staticPort, setStaticPort] = useState('');
  const [protocol, setProtocol] = useState<'tcp' | 'udp'>('tcp');
  const [openFirewall, setOpenFirewall] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const idBase = useId();

  useEffect(() => {
    if (!open) return;
    setLabel(row?.label ?? defaultLabel);
    setTo(row?.to ?? '');
    setStaticPort(row?.staticPort ?? '');
    setProtocol(row?.protocol === 'udp' ? 'udp' : 'tcp');
    setOpenFirewall(Boolean(row?.openFirewall));
    setErrors({});
  }, [open, row, defaultLabel]);

  function validPort(value: string): boolean {
    if (!/^\d+$/.test(value)) return false;
    const num = Number(value);
    return num >= 1 && num <= 65535;
  }

  function submit() {
    const next: Record<string, string> = {};
    if (!label.trim()) next.label = t('appsUi.validation.portLabel');
    if (!validPort(to.trim())) next.to = t('appsUi.validation.portTo');
    if (staticPort.trim() && !validPort(staticPort.trim())) next.staticPort = t('appsUi.validation.portStatic');
    if (openFirewall && !staticPort.trim()) next.staticPort = t('appsUi.validation.portStaticRequired');
    setErrors(next);
    if (Object.keys(next).length) return;
    onSave({
      ...(row ?? ({ id: '' } as PortRow)),
      label: label.trim(),
      to: to.trim(),
      staticPort: staticPort.trim(),
      protocol,
      openFirewall,
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => { if (!next) onClose(); }}
      title={row ? t('appsUi.port.editTitle') : t('appsUi.port.addTitle')}
      size="md"
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>{t('v3.common.cancel')}</Button>
          <Button variant="primary" onClick={submit}>{t('v3.common.save')}</Button>
        </>
      )}
    >
      <div className="apps-form-grid apps-form-grid--two">
        <FormField label={t('appsUi.port.label')} htmlFor={`${idBase}-label`} required error={errors.label}>
          <Input id={`${idBase}-label`} value={label} invalid={Boolean(errors.label)} onChange={(event) => setLabel(event.target.value)} />
        </FormField>
        <FormField label={t('appsUi.port.protocol')} htmlFor={`${idBase}-protocol`}>
          <Select id={`${idBase}-protocol`} value={protocol} options={kindOptions()} onChange={(event) => setProtocol(event.target.value === 'udp' ? 'udp' : 'tcp')} />
        </FormField>
        <FormField label={t('appsUi.port.containerPort')} htmlFor={`${idBase}-to`} required hint={t('appsUi.port.containerPortHint')} error={errors.to}>
          <Input id={`${idBase}-to`} value={to} inputMode="numeric" invalid={Boolean(errors.to)} placeholder="80" onChange={(event) => setTo(event.target.value)} />
        </FormField>
        <FormField label={t('appsUi.port.hostPort')} htmlFor={`${idBase}-static`} hint={t('appsUi.port.hostPortHint')} error={errors.staticPort}>
          <Input id={`${idBase}-static`} value={staticPort} inputMode="numeric" invalid={Boolean(errors.staticPort)} placeholder={t('appsUi.port.hostPortPlaceholder')} onChange={(event) => setStaticPort(event.target.value)} />
        </FormField>
      </div>
      <div className="apps-dialog-switch">
        <Switch
          checked={openFirewall}
          onChange={setOpenFirewall}
          label={t('appsUi.port.openFirewall')}
          description={t('appsUi.port.openFirewallHint')}
        />
      </div>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ */
/* Mount dialog (UI-APP-016)                                           */
/* ------------------------------------------------------------------ */

export interface MountDialogProps extends DialogBaseProps {
  row: MountRow | null;
  fileNames: string[];
  panelFiles: PanelFileDefinition[];
  catalogFailed: boolean;
  storageServers: string[];
  storageConfigured: boolean;
  onSave: (row: MountRow) => void;
}

const MOUNT_TYPES = ['persistent', 'volume', 'host', 'file', 'panel_file', 'storage_share'] as const;

export function MountDialog({ open, onClose, row, fileNames, panelFiles, catalogFailed, storageServers, storageConfigured, onSave }: MountDialogProps) {
  const { t } = useI18n();
  const [type, setType] = useState<string>('persistent');
  const [source, setSource] = useState('');
  const [target, setTarget] = useState('');
  const [mode, setMode] = useState('');
  const [readOnly, setReadOnly] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const idBase = useId();

  useEffect(() => {
    if (!open) return;
    const initial = row ?? { id: '', type: 'persistent', source: '', target: '', readOnly: false, mode: '' };
    setType(initial.type || 'persistent');
    setSource(initial.source ?? '');
    setTarget(initial.target ?? '');
    setMode(initial.mode ?? '');
    setReadOnly(Boolean(initial.readOnly));
    setErrors({});
  }, [open, row]);

  const typeOptions = MOUNT_TYPES.map((value) => ({ value, label: t(`appsUi.mount.type.${value}`) }));
  const storageOptions = useMemo(() => {
    if (!storageConfigured) return [];
    return [
      { value: 'storage-share', label: t('appsUi.mount.storageAuto') },
      ...storageServers.map((serverId) => ({ value: `storage-share:${serverId}`, label: `storage-share:${serverId}` })),
    ];
  }, [storageConfigured, storageServers, t]);

  const fileOptions = useMemo(() => {
    const options = fileNames.map((name) => ({ value: name, label: name }));
    if (source && !fileNames.includes(source)) options.push({ value: source, label: `${source} · ${t('appsUi.mount.fileMissing')}` });
    return options;
  }, [fileNames, source, t]);

  const panelOptions = useMemo(() => {
    const options = panelFiles.map((file) => ({ value: file.source, label: `${file.name} (${file.resourceType})` }));
    if (source && !panelFiles.some((file) => file.source === source)) options.push({ value: source, label: `${source} · ${t('appsUi.mount.panelFileMissing')}` });
    return options;
  }, [panelFiles, source, t]);

  // Changing the mount type resets the source (each source domain differs).
  function changeType(nextType: string) {
    setType(nextType);
    setSource('');
    setErrors({});
    if (nextType === 'file' || nextType === 'panel_file') setReadOnly(true);
  }

  const sourceKind: 'text' | 'select' | null =
    type === 'file' || type === 'panel_file' || type === 'storage_share' ? 'select' : 'text';

  function submit() {
    const next: Record<string, string> = {};
    const trimmedSource = source.trim();
    const trimmedTarget = target.trim();
    const trimmedMode = mode.trim();
    if (!trimmedTarget) next.target = t('applicationsPage.validationMounts');
    else if (!trimmedTarget.startsWith('/') || trimmedTarget === '/' || /[\r\n\x00]/.test(trimmedTarget)) next.target = t('appsUi.validation.mountTarget');
    if (type === 'file') {
      if (!trimmedSource) next.source = t('appsUi.validation.mountFileRequired');
      else if (!fileNames.includes(trimmedSource)) next.source = t('appsUi.mount.fileMissing');
    } else if (type === 'panel_file') {
      if (!trimmedSource) next.source = t('appsUi.validation.mountSourceRequired');
      else if (!catalogFailed && !panelFiles.some((file) => file.source === trimmedSource)) next.source = t('appsUi.mount.panelFileMissing');
    } else if (type === 'storage_share') {
      if (!storageConfigured || !storageOptions.some((option) => option.value === trimmedSource)) next.source = t('appsUi.validation.mountStorageRequired');
    } else if (type === 'host') {
      if (!trimmedSource) next.source = t('appsUi.validation.mountSourceRequired');
      else if (!trimmedSource.startsWith('/') || /[\r\n\x00]/.test(trimmedSource)) next.source = t('appsUi.validation.mountHostPath');
    } else if (type === 'volume') {
      if (!trimmedSource) next.source = t('appsUi.validation.mountSourceRequired');
      else if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(trimmedSource)) next.source = t('appsUi.validation.mountVolumeName');
    } else if (type === 'persistent') {
      if (!trimmedSource) next.source = t('appsUi.validation.mountSourceRequired');
      else if (trimmedSource.startsWith('/') || trimmedSource.includes('..') || /[\r\n\x00]/.test(trimmedSource)) next.source = t('appsUi.validation.mountPersistentSource');
    }
    if (trimmedMode) {
      if (!['file', 'persistent'].includes(type)) next.mode = t('appsUi.validation.mountModeNotAllowed');
      else if (!/^[0-7]{3,4}$/.test(trimmedMode)) next.mode = t('appsUi.validation.mountMode');
    }
    setErrors(next);
    if (Object.keys(next).length) return;
    onSave({
      ...(row ?? ({ id: '' } as MountRow)),
      type,
      source: trimmedSource,
      target: trimmedTarget,
      readOnly: type === 'file' || type === 'panel_file' ? true : readOnly,
      mode: trimmedMode,
    });
  }

  const sourceLabel = t(`appsUi.mount.source.${type}` as const);
  const targetLabel = t('appsUi.mount.target');
  const hintByType = t(`appsUi.mount.sourceHint.${type}` as const);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => { if (!next) onClose(); }}
      title={row ? t('appsUi.mount.editTitle') : t('appsUi.mount.addTitle')}
      size="md"
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>{t('v3.common.cancel')}</Button>
          <Button variant="primary" onClick={submit}>{t('v3.common.save')}</Button>
        </>
      )}
    >
      <div className="apps-form-grid">
        <FormField label={t('appsUi.mount.type.label')} htmlFor={`${idBase}-type`}>
          <Select id={`${idBase}-type`} value={type} options={typeOptions} onChange={(event) => changeType(event.target.value)} />
        </FormField>
        <FormField label={sourceLabel} htmlFor={`${idBase}-source`} required hint={hintByType} error={errors.source}>
          {sourceKind === 'select' && type === 'file' ? (
            <Select
              id={`${idBase}-source`}
              value={source}
              options={fileOptions}
              placeholder={t('appsUi.mount.selectFile')}
              invalid={Boolean(errors.source)}
              onChange={(event) => setSource(event.target.value)}
              disabled={!fileOptions.length}
            />
          ) : sourceKind === 'select' && type === 'panel_file' ? (
            <Select
              id={`${idBase}-source`}
              value={source}
              options={panelOptions}
              placeholder={t('appsUi.mount.selectPanelFile')}
              invalid={Boolean(errors.source)}
              onChange={(event) => setSource(event.target.value)}
              disabled={!panelOptions.length}
            />
          ) : sourceKind === 'select' && type === 'storage_share' ? (
            <Select
              id={`${idBase}-source`}
              value={source}
              options={storageOptions}
              placeholder={t('appsUi.mount.selectStorageShare')}
              invalid={Boolean(errors.source)}
              onChange={(event) => setSource(event.target.value)}
              disabled={!storageConfigured || !storageOptions.length}
            />
          ) : (
            <Input
              id={`${idBase}-source`}
              value={source}
              invalid={Boolean(errors.source)}
              placeholder={t(`appsUi.mount.sourcePlaceholder.${type}` as const)}
              onChange={(event) => setSource(event.target.value)}
            />
          )}
        </FormField>
        {type === 'file' && !fileNames.length ? <p className="apps-muted-text">{t('appsUi.mount.noAppFilesHint')}</p> : null}
        {type === 'panel_file' && !panelFiles.length ? <p className="apps-muted-text">{catalogFailed ? t('appsUi.mount.panelCatalogUnavailable') : t('appsUi.mount.noPanelFilesHint')}</p> : null}
        {type === 'storage_share' && !storageConfigured ? (
          <p className="apps-muted-text">
            {t('appsUi.mount.storageNotConfigured')}{' '}
            <Link className="apps-link" to="/applications/facility-apps">{t('appsUi.mount.storageConfigLink')}</Link>
          </p>
        ) : null}
        <FormField label={targetLabel} htmlFor={`${idBase}-target`} required error={errors.target}>
          <Input id={`${idBase}-target`} value={target} invalid={Boolean(errors.target)} placeholder="/data" onChange={(event) => setTarget(event.target.value)} />
        </FormField>
        <FormField
          label={t('appsUi.mount.mode')}
          htmlFor={`${idBase}-mode`}
          hint={['file', 'persistent'].includes(type) ? t('appsUi.mount.modeHint') : t('appsUi.mount.modeNotAllowedHint')}
          error={errors.mode}
        >
          <Input
            id={`${idBase}-mode`}
            value={mode}
            disabled={!['file', 'persistent'].includes(type)}
            invalid={Boolean(errors.mode)}
            placeholder="0644"
            onChange={(event) => setMode(event.target.value)}
          />
        </FormField>
      </div>
      <div className="apps-dialog-switch">
        <Switch
          checked={type === 'file' || type === 'panel_file' ? true : readOnly}
          onChange={setReadOnly}
          disabled={type === 'file' || type === 'panel_file'}
          label={t('appsUi.mount.readOnly')}
          description={t('appsUi.mount.readOnlyHint')}
        />
      </div>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ */
/* Proxy path options dialog (UI-APP-019)                              */
/* ------------------------------------------------------------------ */

function HeaderRowsEditor({
  label,
  rows,
  onChange,
  addLabel,
  namePlaceholder,
  valuePlaceholder,
  removeLabel,
}: {
  label: string;
  rows: HttpHeader[];
  onChange: (rows: HttpHeader[]) => void;
  addLabel: string;
  namePlaceholder: string;
  valuePlaceholder: string;
  removeLabel: string;
}) {
  const { t } = useI18n();
  return (
    <fieldset className="apps-headers-editor">
      <legend>{label}</legend>
      {rows.length ? rows.map((header, index) => (
        <div className="apps-header-row" key={index}>
          <Input
            value={header.name}
            aria-label={`${namePlaceholder} ${index + 1}`}
            placeholder={namePlaceholder}
            onChange={(event) => onChange(rows.map((item, i) => (i === index ? { ...item, name: event.target.value } : item)))}
          />
          <Input
            value={header.value}
            aria-label={`${valuePlaceholder} ${index + 1}`}
            placeholder={valuePlaceholder}
            onChange={(event) => onChange(rows.map((item, i) => (i === index ? { ...item, value: event.target.value } : item)))}
          />
          <Button
            size="sm"
            variant="ghost"
            icon={<Trash2 size={14} />}
            aria-label={`${removeLabel} ${index + 1}`}
            title={removeLabel}
            onClick={() => onChange(rows.filter((_, i) => i !== index))}
          />
        </div>
      )) : <p className="apps-muted-text">{t('appsUi.proxy.noHeaders')}</p>}
      <Button size="sm" variant="ghost" icon={<Plus size={14} />} onClick={() => onChange([...rows, { name: '', value: '' }])}>
        {addLabel}
      </Button>
    </fieldset>
  );
}

export interface ProxyPathDialogProps extends DialogBaseProps {
  path: ReverseProxyPath | null;
  existingPaths: string[];
  onSave: (path: ReverseProxyPath) => void;
}

export function ProxyPathDialog({ open, onClose, path, existingPaths, onSave }: ProxyPathDialogProps) {
  const { t } = useI18n();
  const [pathValue, setPathValue] = useState('/');
  const [gzipMode, setGzipMode] = useState('inherit');
  const [clientMaxBodySizeMb, setClientMaxBodySizeMb] = useState('');
  const [connectTimeoutSeconds, setConnectTimeoutSeconds] = useState('');
  const [readTimeoutSeconds, setReadTimeoutSeconds] = useState('');
  const [sendTimeoutSeconds, setSendTimeoutSeconds] = useState('');
  const [bufferingMode, setBufferingMode] = useState('inherit');
  const [webSocketMode, setWebSocketMode] = useState('off');
  const [requestHeaders, setRequestHeaders] = useState<HttpHeader[]>([]);
  const [responseHeaders, setResponseHeaders] = useState<HttpHeader[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const idBase = useId();

  useEffect(() => {
    if (!open) return;
    const working = path ? cloneProxyPath(path) : makeProxyPath();
    const options = { ...defaultRouteOptions(), ...(working.options ?? {}) };
    setPathValue(working.path ?? '/');
    setGzipMode(options.gzipMode || 'inherit');
    setClientMaxBodySizeMb(options.clientMaxBodySizeMb ? String(options.clientMaxBodySizeMb) : '');
    setConnectTimeoutSeconds(options.connectTimeoutSeconds ? String(options.connectTimeoutSeconds) : '');
    setReadTimeoutSeconds(options.readTimeoutSeconds ? String(options.readTimeoutSeconds) : '');
    setSendTimeoutSeconds(options.sendTimeoutSeconds ? String(options.sendTimeoutSeconds) : '');
    setBufferingMode(options.bufferingMode || 'inherit');
    setWebSocketMode(options.webSocketMode || 'off');
    setRequestHeaders((options.requestHeaders ?? []).map((header) => ({ ...header })));
    setResponseHeaders((options.responseHeaders ?? []).map((header) => ({ ...header })));
    setErrors({});
  }, [open, path]);

  function validateNumber(value: string, key: string, errorsMap: Record<string, string>, integer = false): number | undefined {
    if (!value.trim()) return undefined;
    if (!/^\d+$/.test(value.trim())) {
      errorsMap[key] = t('appsUi.validation.nonNegativeInteger');
      return undefined;
    }
    const num = Number(value.trim());
    if (!Number.isFinite(num) || num < 0 || (integer && !Number.isInteger(num))) {
      errorsMap[key] = t('appsUi.validation.nonNegativeInteger');
      return undefined;
    }
    return num;
  }

  function cleanHeaders(rows: HttpHeader[], key: string, errorsMap: Record<string, string>): HttpHeader[] {
    const result: HttpHeader[] = [];
    let valid = true;
    for (const header of rows) {
      const name = header.name.trim();
      const value = header.value.trim();
      if (!name && !value) continue;
      if (!name || !HEADER_NAME_PATTERN.test(name) || /[\r\n]/.test(value)) {
        errorsMap[key] = t('appsUi.validation.headerInvalid');
        valid = false;
        continue;
      }
      result.push({ name, value });
    }
    return valid ? result : result;
  }

  function submit() {
    const next: Record<string, string> = {};
    const trimmedPath = pathValue.trim();
    if (!trimmedPath || !PATH_PATTERN.test(trimmedPath)) next.path = t('appsUi.validation.proxyPath');
    else if (existingPaths.includes(trimmedPath)) next.path = t('appsUi.validation.proxyPathDuplicate');
    const bodySize = validateNumber(clientMaxBodySizeMb, 'clientMaxBodySizeMb', next, true);
    const connectTimeout = validateNumber(connectTimeoutSeconds, 'connectTimeoutSeconds', next, true);
    const readTimeout = validateNumber(readTimeoutSeconds, 'readTimeoutSeconds', next, true);
    const sendTimeout = validateNumber(sendTimeoutSeconds, 'sendTimeoutSeconds', next, true);
    if (bodySize !== undefined && bodySize > 10240) next.clientMaxBodySizeMb = t('appsUi.validation.outOfRange');
    if (connectTimeout !== undefined && connectTimeout > 3600) next.connectTimeoutSeconds = t('appsUi.validation.outOfRange');
    if (readTimeout !== undefined && readTimeout > 3600) next.readTimeoutSeconds = t('appsUi.validation.outOfRange');
    if (sendTimeout !== undefined && sendTimeout > 3600) next.sendTimeoutSeconds = t('appsUi.validation.outOfRange');
    const reqHeaders = cleanHeaders(requestHeaders, 'requestHeaders', next);
    const resHeaders = cleanHeaders(responseHeaders, 'responseHeaders', next);
    setErrors(next);
    if (Object.keys(next).length) return;
    const options: HttpRouteOptions = {
      gzipMode: gzipMode === 'inherit' ? undefined : gzipMode,
      clientMaxBodySizeMb: bodySize || undefined,
      connectTimeoutSeconds: connectTimeout || undefined,
      readTimeoutSeconds: readTimeout || undefined,
      sendTimeoutSeconds: sendTimeout || undefined,
      bufferingMode: bufferingMode === 'inherit' ? undefined : bufferingMode,
      webSocketMode: webSocketMode || 'off',
      requestHeaders: reqHeaders.length ? reqHeaders : undefined,
      responseHeaders: resHeaders.length ? resHeaders : undefined,
    };
    onSave({ path: trimmedPath, options });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => { if (!next) onClose(); }}
      title={path ? t('appsUi.proxyPath.editTitle') : t('appsUi.proxyPath.addTitle')}
      description={t('appsUi.proxyPath.dialogHint')}
      size="md"
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>{t('v3.common.cancel')}</Button>
          <Button variant="primary" onClick={submit}>{t('v3.common.save')}</Button>
        </>
      )}
    >
      <div className="apps-form-grid">
        <FormField label={t('appsUi.proxyPath.path')} htmlFor={`${idBase}-path`} required error={errors.path}>
          <Input id={`${idBase}-path`} value={pathValue} invalid={Boolean(errors.path)} placeholder="/" onChange={(event) => setPathValue(event.target.value)} />
        </FormField>
        <div className="apps-form-grid apps-form-grid--two">
          <FormField label={t('appsUi.proxyPath.gzipMode')} htmlFor={`${idBase}-gzip`}>
            <Select id={`${idBase}-gzip`} value={gzipMode} options={[
              { value: 'inherit', label: t('appsUi.common.inherit') },
              { value: 'on', label: t('appsUi.common.on') },
              { value: 'off', label: t('appsUi.common.off') },
            ]} onChange={(event) => setGzipMode(event.target.value)} />
          </FormField>
          <FormField label={t('appsUi.proxyPath.bufferingMode')} htmlFor={`${idBase}-buffering`}>
            <Select id={`${idBase}-buffering`} value={bufferingMode} options={[
              { value: 'inherit', label: t('appsUi.common.inherit') },
              { value: 'on', label: t('appsUi.common.on') },
              { value: 'off', label: t('appsUi.common.off') },
            ]} onChange={(event) => setBufferingMode(event.target.value)} />
          </FormField>
          <FormField label={t('appsUi.proxyPath.webSocketMode')} htmlFor={`${idBase}-ws`} hint={t('appsUi.proxyPath.webSocketHint')}>
            <Select id={`${idBase}-ws`} value={webSocketMode} options={[
              { value: 'auto', label: 'auto' },
              { value: 'on', label: 'on' },
              { value: 'off', label: 'off' },
            ]} onChange={(event) => setWebSocketMode(event.target.value)} />
          </FormField>
          <FormField label={t('appsUi.proxyPath.clientMaxBodySizeMb')} htmlFor={`${idBase}-body`} hint={t('appsUi.proxyPath.zeroHint')} error={errors.clientMaxBodySizeMb}>
            <Input id={`${idBase}-body`} value={clientMaxBodySizeMb} inputMode="numeric" invalid={Boolean(errors.clientMaxBodySizeMb)} placeholder={t('appsUi.common.inherit')} onChange={(event) => setClientMaxBodySizeMb(event.target.value)} />
          </FormField>
          <FormField label={t('appsUi.proxyPath.connectTimeoutSeconds')} htmlFor={`${idBase}-connect`} hint={t('appsUi.proxyPath.zeroHint')} error={errors.connectTimeoutSeconds}>
            <Input id={`${idBase}-connect`} value={connectTimeoutSeconds} inputMode="numeric" invalid={Boolean(errors.connectTimeoutSeconds)} onChange={(event) => setConnectTimeoutSeconds(event.target.value)} />
          </FormField>
          <FormField label={t('appsUi.proxyPath.readTimeoutSeconds')} htmlFor={`${idBase}-read`} hint={t('appsUi.proxyPath.zeroHint')} error={errors.readTimeoutSeconds}>
            <Input id={`${idBase}-read`} value={readTimeoutSeconds} inputMode="numeric" invalid={Boolean(errors.readTimeoutSeconds)} onChange={(event) => setReadTimeoutSeconds(event.target.value)} />
          </FormField>
          <FormField label={t('appsUi.proxyPath.sendTimeoutSeconds')} htmlFor={`${idBase}-send`} hint={t('appsUi.proxyPath.zeroHint')} error={errors.sendTimeoutSeconds}>
            <Input id={`${idBase}-send`} value={sendTimeoutSeconds} inputMode="numeric" invalid={Boolean(errors.sendTimeoutSeconds)} onChange={(event) => setSendTimeoutSeconds(event.target.value)} />
          </FormField>
        </div>
        <HeaderRowsEditor
          label={t('appsUi.proxyPath.requestHeaders')}
          rows={requestHeaders}
          onChange={setRequestHeaders}
          addLabel={t('appsUi.proxy.addHeader')}
          namePlaceholder={t('appsUi.proxy.headerName')}
          valuePlaceholder={t('appsUi.proxy.headerValue')}
          removeLabel={t('v3.common.delete')}
        />
        {errors.requestHeaders ? <p className="apps-field-error" role="alert">{errors.requestHeaders}</p> : null}
        <HeaderRowsEditor
          label={t('appsUi.proxyPath.responseHeaders')}
          rows={responseHeaders}
          onChange={setResponseHeaders}
          addLabel={t('appsUi.proxy.addHeader')}
          namePlaceholder={t('appsUi.proxy.headerName')}
          valuePlaceholder={t('appsUi.proxy.headerValue')}
          removeLabel={t('v3.common.delete')}
        />
        {errors.responseHeaders ? <p className="apps-field-error" role="alert">{errors.responseHeaders}</p> : null}
      </div>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ */
/* Proxy rule dialog (UI-APP-017/018)                                  */
/* ------------------------------------------------------------------ */

export interface ProxyRuleDialogProps extends DialogBaseProps {
  rule: ReverseProxyRule | null;
  serverOptions: { id: string; name: string }[];
  originCandidates: string[];
  gatewayServerIds: string[];
  gatewayError: string;
  /** Domains of rules already saved on this application; used to gate forced invalidation. */
  persistedDomains?: string[];
  /** Route summaries for certificate/HTTPS detection (`effectiveHttps`). */
  routeSummaries?: RouteSummary[];
  onSave: (rule: ReverseProxyRule) => void;
}

export function ProxyRuleDialog({ open, onClose, rule, serverOptions, originCandidates, gatewayServerIds, gatewayError, persistedDomains, routeSummaries, onSave }: ProxyRuleDialogProps) {
  const { t } = useI18n();
  const serverName = (id: string) => serverOptions.find((server) => server.id === id)?.name || id;
  const [domain, setDomain] = useState('');
  const [targetPort, setTargetPort] = useState('');
  const [httpsEnabled, setHttpsEnabled] = useState(true);
  const [http2Enabled, setHttp2Enabled] = useState(true);
  const [http3Enabled, setHttp3Enabled] = useState(false);
  const [httpPortMode, setHttpPortMode] = useState<'' | 'serve' | 'redirect'>('');
  const [hstsMode, setHstsMode] = useState<'inherit' | 'on' | 'off'>('inherit');
  const [clientMaxBodySize, setClientMaxBodySize] = useState('');
  const [customDirectives, setCustomDirectives] = useState('');
  const [security, setSecurity] = useState<ReverseProxySecurityPolicy | undefined>(undefined);
  const [authEnabled, setAuthEnabled] = useState(false);
  const [authVer, setAuthVer] = useState(1);
  const [authStrictOffline, setAuthStrictOffline] = useState(false);
  const [anyEnabled, setAnyEnabled] = useState(false);
  const [strategy, setStrategy] = useState('round_robin');
  const [relayMode, setRelayMode] = useState<'all' | 'specified'>('all');
  const [relayServerIds, setRelayServerIds] = useState<string[]>([]);
  const [originPriority, setOriginPriority] = useState<string[]>([]);
  const [originNoServe, setOriginNoServe] = useState(false);
  const [paths, setPaths] = useState<ReverseProxyPath[]>([]);
  const [pathDialogOpen, setPathDialogOpen] = useState(false);
  const [pathEditingIndex, setPathEditingIndex] = useState<number | null>(null);
  const [pathDraft, setPathDraft] = useState<ReverseProxyPath | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const idBase = useId();

  useEffect(() => {
    if (!open) return;
    const working: ReverseProxyRule = rule
      ? {
        ...rule,
        anyAccess: { ...(rule.anyAccess ?? { enabled: false }) },
        paths: (rule.paths ?? []).map((item) => cloneProxyPath(item)),
        customServerDirectives: [...(rule.customServerDirectives ?? [])],
        security: rule.security ? (JSON.parse(JSON.stringify(rule.security)) as ReverseProxySecurityPolicy) : undefined,
      }
      : makeProxyRule();
    setDomain(working.domain ?? '');
    setTargetPort(working.targetPort ? String(working.targetPort) : '');
    setHttpsEnabled(working.httpsEnabled !== false);
    setHttp2Enabled(working.http2Enabled !== false);
    setHttp3Enabled(working.http3Enabled === true);
    setHttpPortMode(working.httpPortMode || '');
    setHstsMode(working.hstsEnabled === true ? 'on' : working.hstsEnabled === false ? 'off' : 'inherit');
    setClientMaxBodySize(working.clientMaxBodySize ?? '');
    setCustomDirectives((working.customServerDirectives ?? []).join('\n'));
    setSecurity(working.security);
    setAuthEnabled(working.authEnabled === true);
    setAuthVer(normalizeGatewayAuthVer(working.authVer));
    setAuthStrictOffline(working.authStrictOffline === true);
    const anyAccess = working.anyAccess ?? { enabled: false };
    setAnyEnabled(Boolean(anyAccess.enabled));
    setStrategy(anyAccess.strategy || 'round_robin');
    setRelayMode(anyAccess.relayServerIds?.length ? 'specified' : 'all');
    setRelayServerIds([...(anyAccess.relayServerIds ?? [])]);
    setOriginPriority([...(anyAccess.originPriority ?? [])]);
    setOriginNoServe(Boolean(anyAccess.originNoServe));
    setPaths((working.paths ?? []).map((item) => cloneProxyPath(item)));
    setErrors({});
    setPathDialogOpen(false);
    setPathEditingIndex(null);
    setPathDraft(null);
  }, [open, rule]);

  const relayCandidates = useMemo(
    () => gatewayServerIds.filter((id) => gatewayServerIds.includes(id) && !originCandidates.includes(id)),
    [gatewayServerIds, originCandidates],
  );
  const priorityCandidates = originCandidates;
  const normalizedRuleDomain = normalizeDomain(domain);
  const persistedSet = useMemo(() => new Set((persistedDomains ?? []).map((value) => normalizeDomain(value))), [persistedDomains]);
  const savedDomain =
    normalizedRuleDomain && persistedSet.has(normalizedRuleDomain) ? normalizedRuleDomain : undefined;
  const routeSummary = (routeSummaries ?? []).find(
    (item) => normalizeDomain(item.domain ?? '') === normalizedRuleDomain,
  );
  const effectiveHttps = httpsEnabled && routeSummary?.effectiveHttps !== false;

  function addPriority(id: string) {
    if (!id || originPriority.includes(id)) return;
    setOriginPriority([...originPriority, id]);
  }

  function movePriority(index: number, delta: number) {
    const target = index + delta;
    if (target < 0 || target >= originPriority.length) return;
    const next = [...originPriority];
    [next[index], next[target]] = [next[target], next[index]];
    setOriginPriority(next);
  }

  function openPathDialog(index: number | null) {
    setPathEditingIndex(index);
    setPathDraft(index === null ? makeProxyPath() : cloneProxyPath(paths[index]));
    setPathDialogOpen(true);
  }

  function savePath(next: ReverseProxyPath) {
    setPaths((prev) => {
      if (pathEditingIndex === null) return [...prev, cloneProxyPath(next)];
      return prev.map((item, i) => (i === pathEditingIndex ? cloneProxyPath(next) : item));
    });
    setPathDialogOpen(false);
    setPathEditingIndex(null);
    setErrors((prev) => ({ ...prev, paths: '' }));
  }

  function submit() {
    const next: Record<string, string> = {};
    const normalized = normalizeDomain(domain);
    if (!normalized || !DOMAIN_PATTERN.test(normalized)) next.domain = t('appsUi.validation.domain');
    const portNum = Number(targetPort);
    if (!/^\d+$/.test(targetPort.trim()) || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535) next.targetPort = t('appsUi.validation.targetPort');
    if (!paths.length) next.paths = t('appsUi.validation.pathsRequired');
    if (clientMaxBodySize.trim() && !/^[1-9]\d*[kmgKMG]?$/.test(clientMaxBodySize.trim())) next.clientMaxBodySize = t('appsUi.validation.clientMaxBodySize');
    const directiveResult = validateCustomDirectives(customDirectives.split(/\r?\n/).map((line) => line.trim()).filter(Boolean), 'server');
    if (directiveResult.errors.length) {
      const firstError = directiveResult.errors[0];
      next.customDirectives = t(firstError.key, { line: firstError.line, maxLines: 32, maxBytes: 4096 });
    }
    if (authEnabled && !effectiveHttps) next.gatewayAuth = t('gatewayAuth.httpsRequired');
    if (anyEnabled && strategy === 'primary_backup') {
      const validPriority = originPriority.filter((id) => priorityCandidates.includes(id));
      if (!validPriority.length) next.originPriority = t('appsUi.validation.originPriorityRequired');
    }
    if (anyEnabled && relayMode === 'specified' && !relayServerIds.filter((id) => relayCandidates.includes(id)).length) {
      next.relayServerIds = t('appsUi.validation.relayRequired');
    }
    setErrors(next);
    if (Object.keys(next).length) return;

    const cleanedRelay = anyEnabled && relayMode === 'specified'
      ? relayServerIds.filter((id) => relayCandidates.includes(id))
      : [];
    const cleanedPriority = anyEnabled && strategy === 'primary_backup'
      ? originPriority.filter((id) => priorityCandidates.includes(id))
      : [];
    const anyAccess: ReverseProxyRule['anyAccess'] = {
      enabled: anyEnabled,
      strategy: anyEnabled ? strategy : undefined,
      primaryOriginServerId: anyEnabled && strategy === 'primary_backup' ? cleanedPriority[0] ?? '' : '',
      ...(cleanedRelay.length ? { relayServerIds: cleanedRelay } : {}),
      ...(cleanedPriority.length ? { originPriority: cleanedPriority } : {}),
      ...(anyEnabled && strategy === 'primary_backup' ? { originNoServe } : {}),
    };
    const normalizedDirectives = directiveResult.normalized;
    const nextRule: ReverseProxyRule = {
      ...(rule ?? {}),
      domain: normalized,
      targetPort: portNum,
      originServerIds: [],
      anyAccess,
      paths: paths.map((item) => cloneProxyPath(item)),
      httpsEnabled: httpsEnabled,
      http2Enabled: http2Enabled,
      http3Enabled: http3Enabled,
      httpPortMode,
      hstsEnabled: hstsMode === 'inherit' ? undefined : hstsMode === 'on',
      clientMaxBodySize: clientMaxBodySize.trim(),
      customServerDirectives: normalizedDirectives,
      security: cleanSecurityPolicy(security),
      authEnabled,
      authVer,
      authStrictOffline,
    };
    onSave(nextRule);
  }

  const strategies = [
    { value: 'round_robin', label: t('appsUi.proxy.strategy.round_robin') },
    { value: 'ip_hash', label: t('appsUi.proxy.strategy.ip_hash') },
    { value: 'primary_backup', label: t('appsUi.proxy.strategy.primary_backup') },
  ];

  return (
    <>
      <Dialog
        open={open && !pathDialogOpen}
        onOpenChange={(next) => { if (!next) onClose(); }}
        title={rule ? t('appsUi.proxy.editTitle') : t('appsUi.proxy.addTitle')}
        description={t('appsUi.proxy.dialogHint')}
        size="lg"
        footer={(
          <>
            <Button variant="secondary" onClick={onClose}>{t('v3.common.cancel')}</Button>
            <Button variant="primary" onClick={submit}>{t('v3.common.save')}</Button>
          </>
        )}
      >
        <div className="apps-form-grid">
          <div className="apps-form-grid apps-form-grid--two">
            <FormField label={t('appsUi.proxy.domain')} htmlFor={`${idBase}-domain`} required hint={t('appsUi.proxy.domainHint')} error={errors.domain}>
              <Input id={`${idBase}-domain`} value={domain} invalid={Boolean(errors.domain)} placeholder="app.example.com" onChange={(event) => setDomain(event.target.value)} />
            </FormField>
            <FormField label={t('appsUi.proxy.targetPort')} htmlFor={`${idBase}-port`} required error={errors.targetPort}>
              <Input id={`${idBase}-port`} value={targetPort} inputMode="numeric" invalid={Boolean(errors.targetPort)} placeholder="80" onChange={(event) => setTargetPort(event.target.value)} />
            </FormField>
          </div>

          <div className="apps-form-grid apps-form-grid--three">
            <FormField label={t('appsUi.proxy.httpsEnabled')}>
              <Switch
                checked={httpsEnabled}
                onChange={(checked) => {
                  setHttpsEnabled(checked);
                  if (!checked) setAuthEnabled(false);
                }}
                label={t('appsUi.proxy.httpsEnabled')}
              />
            </FormField>
            <FormField label="HTTP/2">
              <Switch checked={http2Enabled} onChange={setHttp2Enabled} label="HTTP/2" />
            </FormField>
            <FormField label="HTTP/3">
              <Switch checked={http3Enabled} onChange={setHttp3Enabled} label="HTTP/3" />
            </FormField>
          </div>

          <fieldset className="apps-fieldset">
            <legend>{t('gatewayAuth.sectionTitle')}</legend>
            <p className="apps-muted-text">{t('gatewayAuth.sectionHint')}</p>
            <GatewayAuthSection
              value={{ authEnabled, authVer, authStrictOffline }}
              onChange={(patch) => {
                if (patch.authEnabled !== undefined) setAuthEnabled(patch.authEnabled);
                if (patch.authStrictOffline !== undefined) setAuthStrictOffline(patch.authStrictOffline);
              }}
              effectiveHttps={effectiveHttps}
              savedDomain={savedDomain}
              error={errors.gatewayAuth}
              onInvalidated={(updated) => setAuthVer(normalizeGatewayAuthVer(updated.domain.authVer))}
            />
          </fieldset>

          <div className="apps-form-grid apps-form-grid--two">
            <FormField label={t('appsUi.proxy.httpPortMode')} htmlFor={`${idBase}-httpmode`} hint={t('appsUi.proxy.httpPortModeHint')}>
              <Select id={`${idBase}-httpmode`} value={httpPortMode} options={[
                { value: '', label: t('appsUi.common.inherit') },
                { value: 'serve', label: t('appsUi.proxy.httpPortMode.serve') },
                { value: 'redirect', label: t('appsUi.proxy.httpPortMode.redirect') },
              ]} onChange={(event) => setHttpPortMode(event.target.value as '' | 'serve' | 'redirect')} />
            </FormField>
            <FormField label={t('appsUi.proxy.hstsMode')} htmlFor={`${idBase}-hsts`} hint={t('appsUi.proxy.hstsHint')}>
              <Select id={`${idBase}-hsts`} value={hstsMode} options={[
                { value: 'inherit', label: t('appsUi.common.inherit') },
                { value: 'on', label: t('appsUi.common.on') },
                { value: 'off', label: t('appsUi.common.off') },
              ]} onChange={(event) => setHstsMode(event.target.value as 'inherit' | 'on' | 'off')} />
            </FormField>
            <FormField label={t('appsUi.proxy.clientMaxBodySize')} htmlFor={`${idBase}-bodysize`} hint={t('appsUi.proxy.clientMaxBodySizeHint')} error={errors.clientMaxBodySize}>
              <Input id={`${idBase}-bodysize`} value={clientMaxBodySize} invalid={Boolean(errors.clientMaxBodySize)} placeholder={t('appsUi.common.inherit')} onChange={(event) => setClientMaxBodySize(event.target.value)} />
            </FormField>
          </div>

          <fieldset className="apps-fieldset">
            <legend>{t('proxySecurity.override.title')}</legend>
            <ProxySecurityOverrideFields value={security} onChange={setSecurity} />
          </fieldset>

          <FormField label={t('appsUi.proxy.paths')} required error={errors.paths}>
            <div className="apps-paths-editor">
              {paths.length ? paths.map((item, index) => (
                <div className="apps-paths-editor__row" key={`${item.path}-${index}`}>
                  <code className="apps-path-item__path">{item.path}</code>
                  <span className="apps-muted-text apps-ellipsis">
                    {[
                      item.options?.gzipMode ? `gzip:${item.options.gzipMode}` : '',
                      item.options?.webSocketMode ? `ws:${item.options.webSocketMode}` : '',
                      item.options?.connectTimeoutSeconds ? `connect:${item.options.connectTimeoutSeconds}s` : '',
                    ].filter(Boolean).join(' · ') || t('appsUi.proxy.defaultOptions')}
                  </span>
                  <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} aria-label={`${t('v3.common.delete')} ${item.path}`} title={t('v3.common.delete')} onClick={() => setPaths((prev) => prev.filter((_, i) => i !== index))} />
                  <Button size="sm" variant="secondary" onClick={() => openPathDialog(index)}>{t('v3.common.edit')}</Button>
                </div>
              )) : <p className="apps-muted-text">{t('appsUi.proxy.noPaths')}</p>}
              <Button size="sm" variant="secondary" icon={<Plus size={14} />} onClick={() => openPathDialog(null)}>{t('appsUi.proxy.addPath')}</Button>
            </div>
          </FormField>

          <fieldset className="apps-fieldset">
            <legend>{t('appsUi.proxy.origins')}</legend>
            <div className="apps-origin-list">
              {originCandidates.length ? originCandidates.map((id) => (
                <Badge key={id} tone="neutral">{serverName(id)}</Badge>
              )) : <span className="apps-muted-text">{t('appsUi.proxy.originsHint')}</span>}
            </div>
            <p className="apps-muted-text">{t('appsUi.proxy.originsReadonlyHint')}</p>
          </fieldset>

          <fieldset className="apps-fieldset">
            <legend>{t('applicationsPage.anyAccess')}</legend>
            <Switch checked={anyEnabled} onChange={setAnyEnabled} label={t('appsUi.proxy.anyEnabled')} description={t('appsUi.proxy.anyEnabledHint')} />
            {anyEnabled ? (
              <div className="apps-form-grid">
                <FormField label={t('appsUi.proxy.strategy')} htmlFor={`${idBase}-strategy`}>
                  <Select id={`${idBase}-strategy`} value={strategy} options={strategies} onChange={(event) => setStrategy(event.target.value)} />
                </FormField>
                <FormField label={t('appsUi.proxy.relay')} error={errors.relayServerIds}>
                  {gatewayError ? (
                    <p className="apps-muted-text">{t('appsUi.proxy.gatewayUnavailable')}</p>
                  ) : (
                    <>
                      <Select
                        value={relayMode}
                        options={[
                          { value: 'all', label: t('appsUi.proxy.relayAll') },
                          { value: 'specified', label: t('appsUi.proxy.relaySpecified') },
                        ]}
                        onChange={(event) => setRelayMode(event.target.value === 'specified' ? 'specified' : 'all')}
                      />
                      {relayMode === 'specified' ? (
                        relayCandidates.length ? (
                          <div className="apps-checkbox-list">
                            {relayCandidates.map((id) => (
                              <label key={id} className="apps-checkbox-row">
                                <input
                                  type="checkbox"
                                  checked={relayServerIds.includes(id)}
                                  onChange={(event) => setRelayServerIds((prev) => (event.target.checked ? [...prev, id] : prev.filter((item) => item !== id)))}
                                />
                                <span>{serverName(id)}</span>
                              </label>
                            ))}
                          </div>
                        ) : <p className="apps-muted-text">{t('appsUi.proxy.noRelayCandidates')}</p>
                      ) : null}
                    </>
                  )}
                </FormField>
                {strategy === 'primary_backup' ? (
                  <FormField label={t('appsUi.proxy.originPriority')} required hint={t('appsUi.proxy.originPriorityHint')} error={errors.originPriority}>
                    <div className="apps-priority-list">
                      {originPriority.length ? originPriority.map((id, index) => (
                        <div className="apps-priority-item" key={id}>
                          <span className="apps-priority-item__index">{index + 1}</span>
                          <span className="apps-priority-item__name">{serverName(id)}</span>
                          <Button size="sm" variant="ghost" icon={<ArrowUp size={14} />} aria-label={`${t('appsUi.proxy.moveUp')} ${serverName(id)}`} disabled={index === 0} onClick={() => movePriority(index, -1)} />
                          <Button size="sm" variant="ghost" icon={<ArrowDown size={14} />} aria-label={`${t('appsUi.proxy.moveDown')} ${serverName(id)}`} disabled={index === originPriority.length - 1} onClick={() => movePriority(index, 1)} />
                          <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} aria-label={`${t('v3.common.delete')} ${serverName(id)}`} onClick={() => setOriginPriority((prev) => prev.filter((item) => item !== id))} />
                        </div>
                      )) : <p className="apps-muted-text">{t('appsUi.proxy.noOriginPriority')}</p>}
                      <Select
                        value=""
                        placeholder={t('appsUi.proxy.addOriginPriority')}
                        options={priorityCandidates.filter((id) => !originPriority.includes(id)).map((id) => ({ value: id, label: serverName(id) }))}
                        disabled={priorityCandidates.every((id) => originPriority.includes(id))}
                        onChange={(event) => addPriority(event.target.value)}
                      />
                    </div>
                  </FormField>
                ) : null}
                {strategy === 'primary_backup' ? (
                  <Switch checked={originNoServe} onChange={setOriginNoServe} label={t('appsUi.proxy.originNoServe')} description={t('appsUi.proxy.originNoServeHint')} />
                ) : null}
              </div>
            ) : null}
          </fieldset>

          <FormField label={t('appsUi.proxy.customDirectives')} htmlFor={`${idBase}-directives`} hint={t('appsUi.proxy.customDirectivesHint')} error={errors.customDirectives}>
            <Textarea id={`${idBase}-directives`} value={customDirectives} rows={4} invalid={Boolean(errors.customDirectives)} placeholder={t('appsUi.proxy.customDirectivesPlaceholder')} onChange={(event) => setCustomDirectives(event.target.value)} />
          </FormField>
        </div>
      </Dialog>

      <ProxyPathDialog
        open={pathDialogOpen}
        path={pathDraft}
        existingPaths={paths.filter((_, index) => index !== pathEditingIndex).map((item) => item.path)}
        onClose={() => { setPathDialogOpen(false); setPathEditingIndex(null); setPathDraft(null); }}
        onSave={savePath}
      />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Asset dialogs (UI-APP-020)                                          */
/* ------------------------------------------------------------------ */

export interface TextAssetDialogProps extends DialogBaseProps {
  fileName: string | null;
  initialContent: string;
  initialName?: string;
  existingNames: string[];
  onSave: (name: string, content: string) => void;
}

export function TextAssetDialog({ open, onClose, fileName, initialContent, initialName, existingNames, onSave }: TextAssetDialogProps) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [content, setContent] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const idBase = useId();

  useEffect(() => {
    if (!open) return;
    setName(initialName ?? '');
    setContent(initialContent ?? '');
    setErrors({});
  }, [open, initialName, initialContent]);

  function submit() {
    const next: Record<string, string> = {};
    const trimmed = name.trim();
    if (!trimmed || /[\\/]/.test(trimmed) || trimmed.includes('..') || /[\x00-\x1f\x7f]/.test(trimmed)) next.name = t('appsUi.validation.fileName');
    else if (trimmed !== fileName && existingNames.includes(trimmed)) next.name = t('appsUi.validation.fileNameDuplicate');
    setErrors(next);
    if (Object.keys(next).length) return;
    onSave(trimmed, content);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => { if (!next) onClose(); }}
      title={fileName ? t('appsUi.asset.editTitle') : t('appsUi.asset.newTextTitle')}
      description={t('appsUi.asset.pendingHint')}
      size="lg"
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>{t('v3.common.cancel')}</Button>
          <Button variant="primary" onClick={submit}>{t('v3.common.save')}</Button>
        </>
      )}
    >
      <div className="apps-form-grid">
        <FormField label={t('appsUi.asset.name')} htmlFor={`${idBase}-name`} required hint={t('appsUi.asset.nameHint')} error={errors.name}>
          <Input id={`${idBase}-name`} value={name} invalid={Boolean(errors.name)} disabled={Boolean(fileName)} placeholder="config.yaml" onChange={(event) => setName(event.target.value)} />
        </FormField>
        <FormField label={t('appsUi.asset.content')} htmlFor={`${idBase}-content`}>
          <CodeEditor
            value={content}
            onChange={setContent}
            language={inferCodeEditorLanguage(fileName || name || 'config.txt')}
            height={320}
            ariaLabel={t('appsUi.asset.content')}
          />
        </FormField>
      </div>
    </Dialog>
  );
}

export interface UploadAssetDialogProps extends DialogBaseProps {
  replaceName: string | null;
  replaceKind?: 'binary' | 'archive';
  existingNames: string[];
  onSave: (name: string, file: File, kind: 'binary' | 'archive') => void;
}

export function UploadAssetDialog({ open, onClose, replaceName, replaceKind, existingNames, onSave }: UploadAssetDialogProps) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'binary' | 'archive'>('binary');
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const idBase = useId();

  useEffect(() => {
    if (!open) return;
    setName(replaceName ?? '');
    setKind(replaceKind ?? 'binary');
    setFile(null);
    setErrors({});
  }, [open, replaceName, replaceKind]);

  function submit() {
    const next: Record<string, string> = {};
    const trimmed = name.trim();
    if (!trimmed || /[\\/]/.test(trimmed) || trimmed.includes('..') || /[\x00-\x1f\x7f]/.test(trimmed)) next.name = t('appsUi.validation.fileName');
    else if (trimmed !== replaceName && existingNames.includes(trimmed)) next.name = t('appsUi.validation.fileNameDuplicate');
    if (!file) next.file = t('appsUi.validation.fileRequired');
    setErrors(next);
    if (Object.keys(next).length) return;
    if (file) onSave(trimmed, file, replaceName ? (replaceKind ?? kind) : kind);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => { if (!next) onClose(); }}
      title={replaceName ? t('appsUi.asset.replaceTitle') : t('appsUi.asset.uploadTitle')}
      description={t('appsUi.asset.pendingHint')}
      size="md"
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>{t('v3.common.cancel')}</Button>
          <Button variant="primary" onClick={submit}>{t('v3.common.save')}</Button>
        </>
      )}
    >
      <div className="apps-form-grid">
        <FormField label={t('appsUi.asset.name')} htmlFor={`${idBase}-uname`} required hint={replaceName ? t('appsUi.asset.replaceNameHint') : t('appsUi.asset.nameHint')} error={errors.name}>
          <Input id={`${idBase}-uname`} value={name} invalid={Boolean(errors.name)} disabled={Boolean(replaceName)} placeholder="bundle.zip" onChange={(event) => setName(event.target.value)} />
        </FormField>
        {!replaceName ? (
          <FormField label={t('appsUi.asset.kind')} htmlFor={`${idBase}-ukind`}>
            <Select id={`${idBase}-ukind`} value={kind} options={[
              { value: 'binary', label: t('appsUi.asset.kindBinary') },
              { value: 'archive', label: t('appsUi.asset.kindArchive') },
            ]} onChange={(event) => setKind(event.target.value === 'archive' ? 'archive' : 'binary')} />
          </FormField>
        ) : null}
        <FormField label={t('appsUi.asset.file')} htmlFor={`${idBase}-ufile`} required error={errors.file} hint={kind === 'archive' ? t('appsUi.asset.archiveHint') : t('appsUi.asset.binaryHint')}>
          <input
            id={`${idBase}-ufile`}
            type="file"
            className="apps-file-input"
            onChange={(event) => { setFile(event.target.files?.[0] ?? null); setErrors((prev) => ({ ...prev, file: '' })); }}
          />
        </FormField>
        <InfoBar tone="info">{t('appsUi.asset.replaceKeepsName')}</InfoBar>
      </div>
    </Dialog>
  );
}
