import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertCircle, Plus, ShieldCheck, XCircle } from '@/icons';
import {
  Badge,
  Button,
  ConfirmDialog,
  Dialog,
  FormField,
  InfoBar,
  Input,
  PropertyList,
  SearchInput,
  Select,
  Textarea,
  useToast,
} from '@/components/ui';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { credentialsApi } from '@/api/credentials';
import { serversApi } from '@/api/servers';
import { useI18n } from '@/i18n';
import type { CredentialDto, CredentialInput } from '@/types/credentials';
import type {
  ServerDto,
  ServerProbeInput,
  ServerProbeResult,
  ServerProxyMode,
  ServerSaveInput,
} from '@/types/servers';
import {
  architectureLabel,
  connectionHost,
  connectionSignature,
  hasBlockingPairIssues,
  mergeServerCandidates,
  parsePairs,
  proxySavePayload,
  stringifyPairs,
  validateProbeInput,
  validateServerInput,
} from './model';
import {
  emptyCredentialInput,
  secretPayload,
  validateCredentialInput,
} from './credentialForm';

export interface ServerFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Full server detail when editing; null when creating. */
  editing: ServerDto | null;
  /** Servers currently loaded on the list page (candidate fallback for tunnel targets). */
  pageServers: ServerDto[];
  credentials: CredentialDto[];
  credentialsLoading?: boolean;
  credentialsError?: string | null;
  onRetryCredentials?: () => void;
  onCredentialCreated: (credential: CredentialDto) => void;
  onSaved: (server: ServerDto, mode: 'create' | 'edit') => void;
}

type FormErrorKey =
  | 'name'
  | 'ipv4'
  | 'ipv6'
  | 'port'
  | 'credentialId'
  | 'dockerHost'
  | 'tunnelServerId'
  | 'socks5Address'
  | 'socks5Username'
  | 'variables';

const FIELD_IDS: Record<FormErrorKey, string> = {
  name: 'server-name',
  ipv4: 'server-ipv4',
  ipv6: 'server-ipv6',
  port: 'server-port',
  credentialId: 'server-credential',
  dockerHost: 'server-docker-host',
  tunnelServerId: 'server-tunnel',
  socks5Address: 'server-socks5-address',
  socks5Username: 'server-socks5-username',
  variables: 'server-variables',
};

/** Order used both for the error summary and for focusing the first invalid field. */
const SUMMARY_ORDER: FormErrorKey[] = [
  'name',
  'ipv4',
  'ipv6',
  'port',
  'credentialId',
  'tunnelServerId',
  'socks5Address',
  'socks5Username',
  'dockerHost',
  'variables',
];

function messageOf(cause: unknown, fallback: string) {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

function parsePort(raw: string) {
  const trimmed = raw.trim();
  if (!trimmed) return Number.NaN;
  return Number(trimmed);
}

interface ServerDraftSnapshot {
  name: string;
  ipv4: string;
  ipv6: string;
  port: string;
  sshUsername: string;
  credentialId: string;
  dockerHost: string;
  variables: string;
  notes: string;
  proxyMode: ServerProxyMode;
  tunnelServerId: string;
  socks5Address: string;
  socks5Username: string;
  socks5Password: string;
}

function draftSignature(draft: ServerDraftSnapshot) {
  return JSON.stringify(draft);
}

function initialDraftFrom(editing: ServerDto | null): ServerDraftSnapshot {
  return {
    name: editing?.name ?? '',
    ipv4: editing?.ipv4 ?? '',
    ipv6: editing?.ipv6 ?? '',
    port: String(editing?.port ?? 22),
    sshUsername: editing?.sshUsername ?? '',
    credentialId: editing?.credentialId ?? '',
    dockerHost: editing?.dockerHost ?? 'unix:///var/run/docker.sock',
    variables: stringifyPairs(editing?.variables),
    notes: editing?.notes ?? '',
    proxyMode: editing?.proxyMode ?? 'direct',
    tunnelServerId: editing?.tunnelServerId ?? '',
    socks5Address: editing?.socks5Address ?? '',
    socks5Username: editing?.socks5Username ?? '',
    socks5Password: '',
  };
}

export function ServerFormDialog({
  open,
  onOpenChange,
  editing,
  pageServers,
  credentials,
  credentialsLoading = false,
  credentialsError = null,
  onRetryCredentials,
  onCredentialCreated,
  onSaved,
}: ServerFormDialogProps) {
  const { t } = useI18n();
  const toast = useToast();
  const navigate = useNavigate();

  // Basic connection fields.
  const [name, setName] = useState('');
  const [ipv4, setIpv4] = useState('');
  const [ipv6, setIpv6] = useState('');
  const [portInput, setPortInput] = useState('22');
  const [sshUsername, setSshUsername] = useState('');
  const [credentialId, setCredentialId] = useState('');
  const [dockerHost, setDockerHost] = useState('unix:///var/run/docker.sock');
  const [variablesText, setVariablesText] = useState('');
  const [notes, setNotes] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);

  // Proxy draft.
  const [proxyMode, setProxyMode] = useState<ServerProxyMode>('direct');
  const [tunnelServerId, setTunnelServerId] = useState('');
  const [socks5Address, setSocks5Address] = useState('');
  const [socks5Username, setSocks5Username] = useState('');
  const [socks5Password, setSocks5Password] = useState('');

  // Submit/probe state.
  const [errors, setErrors] = useState<Partial<Record<FormErrorKey, string>>>({});
  const [topError, setTopError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<ServerProbeResult | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [probeSignature, setProbeSignature] = useState('');

  // Tunnel target search state.
  const [allServers, setAllServers] = useState<ServerDto[]>([]);
  const [candidatesLoading, setCandidatesLoading] = useState(false);
  const [candidatesError, setCandidatesError] = useState(false);
  const [tunnelQuery, setTunnelQuery] = useState('');
  const [remoteServers, setRemoteServers] = useState<ServerDto[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const debouncedTunnelQuery = useDebouncedValue(tunnelQuery.trim(), 250);

  // Inline quick credential creation.
  const [credOpen, setCredOpen] = useState(false);
  const [credInput, setCredInput] = useState<CredentialInput>(() => emptyCredentialInput());
  const [credErrors, setCredErrors] = useState<Partial<Record<keyof CredentialInput, string>>>({});
  const [credSaving, setCredSaving] = useState(false);
  const [credTopError, setCredTopError] = useState<string | null>(null);
  const [baseline, setBaseline] = useState('');
  const [discardOpen, setDiscardOpen] = useState(false);
  const [leaveHref, setLeaveHref] = useState<string | null>(null);

  // Reset the whole draft whenever the dialog opens or switches target.
  useEffect(() => {
    if (!open) return;
    const initial = initialDraftFrom(editing);
    // Seed the default SSH credential before taking the baseline so an
    // untouched create form stays clean (and closes without a discard prompt).
    const defaultCredentialId = editing
      ? ''
      : credentials.find((item) => !item.usages?.length || item.usages.includes('ssh'))?.id ?? '';
    const seeded = defaultCredentialId ? { ...initial, credentialId: defaultCredentialId } : initial;
    setName(initial.name);
    setIpv4(initial.ipv4);
    setIpv6(initial.ipv6);
    setPortInput(initial.port);
    setSshUsername(initial.sshUsername);
    setCredentialId(seeded.credentialId);
    setDockerHost(initial.dockerHost);
    setVariablesText(initial.variables);
    setNotes(initial.notes);
    setAdvancedOpen(Boolean(editing));
    setProxyMode(initial.proxyMode);
    setTunnelServerId(initial.tunnelServerId);
    setSocks5Address(initial.socks5Address);
    setSocks5Username(initial.socks5Username);
    setSocks5Password(initial.socks5Password);
    setErrors({});
    setTopError(null);
    setProbeResult(null);
    setProbeError(null);
    setProbeSignature('');
    setTunnelQuery('');
    setRemoteServers([]);
    setSearchError(false);
    setSearching(false);
    setCredOpen(false);
    setCredInput(emptyCredentialInput());
    setCredErrors({});
    setCredTopError(null);
    setCredSaving(false);
    setBaseline(draftSignature(seeded));
    setDiscardOpen(false);
    setLeaveHref(null);
  }, [open, editing]);

  // Load all tunnel candidates when the form opens; page servers remain the fallback.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setAllServers([]);
    setCandidatesError(false);
    setCandidatesLoading(true);
    serversApi
      .list()
      .then((list) => {
        if (!cancelled) setAllServers(list);
      })
      .catch(() => {
        if (!cancelled) setCandidatesError(true);
      })
      .finally(() => {
        if (!cancelled) setCandidatesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Debounced remote search for tunnel targets (only while the tunnel mode is visible).
  useEffect(() => {
    if (!open || proxyMode !== 'ssh_tunnel') {
      setSearching(false);
      setSearchError(false);
      setRemoteServers([]);
      return;
    }
    const query = debouncedTunnelQuery;
    if (!query) {
      setSearching(false);
      setSearchError(false);
      setRemoteServers([]);
      return;
    }
    let cancelled = false;
    setSearching(true);
    setSearchError(false);
    serversApi
      .listPage({ page: 1, pageSize: 50, q: query })
      .then((page) => {
        if (!cancelled) setRemoteServers(page.items);
      })
      .catch(() => {
        if (!cancelled) {
          setRemoteServers([]);
          setSearchError(true);
        }
      })
      .finally(() => {
        if (!cancelled) setSearching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, proxyMode, debouncedTunnelQuery]);

  const pairs = useMemo(() => parsePairs(variablesText), [variablesText]);
  const blockingIssue = useMemo(
    () => pairs.issues.find((issue) => issue.kind !== 'duplicate_key') ?? null,
    [pairs.issues],
  );
  const duplicateIssues = useMemo(
    () => pairs.issues.filter((issue) => issue.kind === 'duplicate_key'),
    [pairs.issues],
  );

  const derivedHost = connectionHost({ ipv4, ipv6 });
  const port = parsePort(portInput);

  const probeDraft = useMemo<ServerProbeInput>(() => {
    const payload = proxySavePayload({ proxyMode, tunnelServerId, socks5Address, socks5Username, socks5Password });
    return {
      ipv4: ipv4.trim(),
      ipv6: ipv6.trim(),
      port,
      sshUsername: sshUsername.trim(),
      credentialId,
      ...payload,
      ...(editing ? { serverId: editing.id } : {}),
    };
  }, [editing, ipv4, ipv6, port, sshUsername, credentialId, proxyMode, tunnelServerId, socks5Address, socks5Username, socks5Password]);

  const probeStale = Boolean(probeResult) && probeSignature !== connectionSignature(probeDraft);

  const mergedCandidates = useMemo(
    () => mergeServerCandidates(pageServers, [...allServers, ...remoteServers], editing?.id),
    [pageServers, allServers, remoteServers, editing],
  );

  const selectedTunnel = useMemo(() => {
    if (!tunnelServerId) return null;
    const found = [...mergedCandidates, ...remoteServers, ...allServers, ...pageServers, ...(editing ? [editing] : [])].find(
      (item) => item.id === tunnelServerId,
    );
    return found ?? null;
  }, [tunnelServerId, mergedCandidates, remoteServers, allServers, pageServers, editing]);

  const filteredCandidates = useMemo(() => {
    const query = tunnelQuery.trim().toLowerCase();
    if (!query) return mergedCandidates;
    return mergedCandidates.filter((item) =>
      [item.name, item.host, item.ipv4, item.ipv6].some((value) => (value ?? '').toLowerCase().includes(query)),
    );
  }, [mergedCandidates, tunnelQuery]);

  const tunnelOptions = useMemo(() => {
    const options = filteredCandidates.map((item) => ({
      value: item.id,
      label: `${item.name} · ${item.host || item.ipv4 || item.ipv6 || ''}`,
    }));
    if (tunnelServerId && !options.some((option) => option.value === tunnelServerId)) {
      const label = selectedTunnel
        ? `${selectedTunnel.name} · ${selectedTunnel.host || selectedTunnel.ipv4 || selectedTunnel.ipv6 || ''}`
        : `${t('serversPage.proxy.tunnelUnknown')} · ${tunnelServerId}`;
      options.unshift({ value: tunnelServerId, label });
    }
    return options;
  }, [filteredCandidates, tunnelServerId, selectedTunnel, t]);

  const credentialOptions = useMemo(() => {
    // Server SSH only accepts credentials with the ssh usage (UI-CRED-002/003).
    const sshCredentials = credentials.filter((item) => !item.usages?.length || item.usages.includes('ssh'));
    const options = sshCredentials.map((item) => ({ value: item.id, label: `${item.name} / ${item.username}` }));
    if (credentialId && !options.some((option) => option.value === credentialId)) {
      const current = credentials.find((item) => item.id === credentialId);
      options.unshift({ value: credentialId, label: current ? `${current.name} / ${current.username}` : credentialId });
    }
    return options;
  }, [credentials, credentialId]);

  const proxyModeOptions = useMemo(
    () => [
      { value: 'direct', label: t('serversPage.proxy.modeDirect') },
      { value: 'ssh_tunnel', label: t('serversPage.proxy.modeSshTunnel') },
      { value: 'socks5', label: t('serversPage.proxy.modeSocks5') },
    ],
    [t],
  );

  const clearError = (key: FormErrorKey) => {
    setErrors((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  };

  const focusField = (key: FormErrorKey) => {
    if (key === 'dockerHost' || key === 'variables') setAdvancedOpen(true);
    if (key === 'tunnelServerId') {
      requestAnimationFrame(() => {
        const el = document.getElementById(FIELD_IDS.tunnelServerId) ?? document.getElementById('server-tunnel-search');
        if (el instanceof HTMLElement) {
          el.focus();
          el.scrollIntoView({ block: 'nearest' });
        }
      });
      return;
    }
    requestAnimationFrame(() => {
      const el = document.getElementById(FIELD_IDS[key]);
      if (el instanceof HTMLElement) {
        el.focus();
        el.scrollIntoView({ block: 'nearest' });
      }
    });
  };

  const currentDraft: ServerDraftSnapshot = {
    name,
    ipv4,
    ipv6,
    port: portInput,
    sshUsername,
    credentialId,
    dockerHost,
    variables: variablesText,
    notes,
    proxyMode,
    tunnelServerId,
    socks5Address,
    socks5Username,
    socks5Password,
  };
  const quickCredDirty = credOpen && JSON.stringify(credInput) !== JSON.stringify(emptyCredentialInput());
  const dirty = open && baseline !== '' && (draftSignature(currentDraft) !== baseline || quickCredDirty);
  // Default to the first available credential once the list arrives for a new
  // server. Auto-selection is not a user edit: while the draft is still clean,
  // extend the baseline so the form keeps closing without a discard prompt.
  useEffect(() => {
    if (!open || editing || credentialId) return;
    const first = credentials.find((item) => !item.usages?.length || item.usages.includes('ssh'));
    if (!first) return;
    setCredentialId(first.id);
    setBaseline((currentBaseline) => {
      if (!currentBaseline) return currentBaseline;
      if (draftSignature(currentDraft) !== currentBaseline) return currentBaseline;
      return draftSignature({ ...currentDraft, credentialId: first.id });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing, credentialId, credentials]);
  const credentialNotSsh = Boolean(
    editing
    && credentialId
    && !credentialsLoading
    && !credentialsError
    && credentials.length > 0
    && !credentials.some((item) => item.id === credentialId && (!item.usages?.length || item.usages.includes('ssh'))),
  );

  const closeNow = () => {
    setDiscardOpen(false);
    setLeaveHref(null);
    onOpenChange(false);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      onOpenChange(true);
      return;
    }
    if (saving) return;
    if (dirty) {
      setLeaveHref(null);
      setDiscardOpen(true);
      return;
    }
    closeNow();
  };

  const confirmDiscard = () => {
    const href = leaveHref;
    closeNow();
    if (href) navigate(href);
  };

  // UI-SHELL-038: warn before unload while there are unsaved local edits.
  useEffect(() => {
    if (!open || !dirty) return undefined;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [open, dirty]);

  // Intercept in-app link navigation while dirty so the prompt is shown.
  useEffect(() => {
    if (!open || !dirty) return undefined;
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
  }, [open, dirty]);

  const handleProbe = async () => {
    if (probing || saving) return;
    setProbeError(null);
    const draft = probeDraft;
    const nextErrors: Partial<Record<FormErrorKey, string>> = { ...validateProbeInput(draft) };
    if (Object.keys(nextErrors).length > 0) {
      setErrors((current) => ({ ...current, ...nextErrors }));
      const firstKey = SUMMARY_ORDER.find((key) => nextErrors[key]);
      if (firstKey) focusField(firstKey);
      return;
    }
    setProbing(true);
    try {
      const result = await serversApi.probe(draft);
      setProbeResult(result);
      setProbeSignature(connectionSignature(draft));
    } catch (cause) {
      setProbeResult(null);
      setProbeSignature('');
      setProbeError(messageOf(cause, t('serversPage.probeFailed')));
    } finally {
      setProbing(false);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    setTopError(null);

    const input: ServerSaveInput = {
      name: name.trim(),
      ipv4: ipv4.trim(),
      ipv6: ipv6.trim(),
      port,
      sshUsername: sshUsername.trim(),
      credentialId,
      dockerHost: dockerHost.trim(),
      variables: pairs.pairs,
      notes,
      ...proxySavePayload({ proxyMode, tunnelServerId, socks5Address, socks5Username, socks5Password }),
    };

    const nextErrors: Partial<Record<FormErrorKey, string>> = {
      ...validateServerInput(input, { selfId: editing?.id }),
    };
    if (blockingIssue) {
      nextErrors.variables =
        blockingIssue.kind === 'missing_separator'
          ? t('serversPage.variablesErrorMissingSeparator', { line: blockingIssue.line })
          : t('serversPage.variablesErrorEmptyKey', { line: blockingIssue.line });
    }
    if (hasBlockingPairIssues(pairs.issues) && !nextErrors.variables) {
      nextErrors.variables = t('serversPage.variablesErrorEmptyKey', { line: blockingIssue?.line ?? 1 });
    }

    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      const firstKey = SUMMARY_ORDER.find((key) => nextErrors[key]);
      if (firstKey) focusField(firstKey);
      return;
    }

    setSaving(true);
    try {
      const saved = editing ? await serversApi.update(editing.id, input) : await serversApi.create(input);
      onSaved(saved, editing ? 'edit' : 'create');
    } catch (cause) {
      setTopError(messageOf(cause, t('serversPage.saveFailed')));
    } finally {
      setSaving(false);
    }
  };

  const resetQuickCredential = () => {
    setCredOpen(false);
    setCredInput(emptyCredentialInput());
    setCredErrors({});
    setCredTopError(null);
  };

  const handleCreateCredential = async () => {
    if (credSaving) return;
    setCredTopError(null);
    const nextErrors = validateCredentialInput(credInput, false);
    setCredErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      const first = (['name', 'username', 'password', 'privateKey'] as const).find((key) => nextErrors[key]);
      if (first) {
        requestAnimationFrame(() => {
          const el = document.getElementById(`quick-cred-${first}`);
          if (el instanceof HTMLElement) el.focus();
        });
      }
      return;
    }
    setCredSaving(true);
    try {
      const created = await credentialsApi.create(secretPayload(credInput, false));
      onCredentialCreated(created);
      setCredentialId(created.id);
      clearError('credentialId');
      resetQuickCredential();
      toast.success(t('credentialsPage.created'));
    } catch (cause) {
      setCredTopError(messageOf(cause, t('credentialsPage.saveFailed')));
    } finally {
      setCredSaving(false);
    }
  };

  const summaryItems = SUMMARY_ORDER.filter((key) => Boolean(errors[key])).map((key) => ({
    key,
    message: t(errors[key] as string),
  }));
  const hasSummary = summaryItems.length > 0;
  const title = editing ? t('serversPage.editServer') : t('serversPage.createServer');

  const footer = (
    <>
      <Button variant="secondary" onClick={() => handleOpenChange(false)} disabled={saving}>
        {t('common.cancel')}
      </Button>
      <Button variant="primary" type="submit" form="server-form" loading={saving}>
        {editing ? t('common.save') : t('common.create')}
      </Button>
    </>
  );

  return (
    <>
      <Dialog
      open={open}
      onOpenChange={handleOpenChange}
      title={title}
      description={editing ? t('serversPage.editServerDescription') : t('serversPage.formDescription')}
      size="lg" className="srv-form-dialog"
      footer={footer}
      closeLabel={t('common.close')}
    >
      <form id="server-form" className="srv-form" onSubmit={handleSubmit} noValidate>
        {topError && (
          <InfoBar tone="danger" title={t('serversPage.saveFailed')}>
            {topError}
          </InfoBar>
        )}
        {!editing && (
          <InfoBar tone="info" title={t('serversPage.networkAccessNotice')}>
            {t('serversPage.firewallTakeoverNotice')}
          </InfoBar>
        )}

        <section className="srv-form__section" aria-labelledby="srv-section-connection">
          <h3 className="srv-form__section-title" id="srv-section-connection">
            {t('serversPage.sectionConnection')}
          </h3>
          <div className="form-stack">
            <FormField label={t('serversPage.name')} htmlFor="server-name" required error={errors.name ? t(errors.name) : undefined}>
              <Input
                id="server-name"
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  clearError('name');
                }}
                invalid={Boolean(errors.name)}
                autoComplete="off"
              />
            </FormField>

            <div className="srv-form__pair">
              <FormField label={t('serversPage.ipv4')} htmlFor="server-ipv4" error={errors.ipv4 ? t(errors.ipv4) : undefined}>
                <Input
                  id="server-ipv4"
                  value={ipv4}
                  onChange={(event) => {
                    setIpv4(event.target.value);
                    clearError('ipv4');
                  }}
                  invalid={Boolean(errors.ipv4)}
                  placeholder="203.0.113.10"
                  autoComplete="off"
                  spellCheck={false}
                />
              </FormField>
              <FormField label={t('serversPage.port')} htmlFor="server-port" required error={errors.port ? t(errors.port) : undefined}>
                <Input
                  id="server-port"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={65535}
                  value={portInput}
                  onChange={(event) => {
                    setPortInput(event.target.value);
                    clearError('port');
                  }}
                  invalid={Boolean(errors.port)}
                />
              </FormField>
            </div>

            <FormField label={t('serversPage.ipv6')} htmlFor="server-ipv6" error={errors.ipv6 ? t(errors.ipv6) : undefined}>
              <Input
                id="server-ipv6"
                value={ipv6}
                onChange={(event) => {
                  setIpv6(event.target.value);
                  clearError('ipv6');
                }}
                invalid={Boolean(errors.ipv6)}
                placeholder="2001:db8::10"
                autoComplete="off"
                spellCheck={false}
              />
            </FormField>

            <FormField
              label={t('serversPage.host')}
              htmlFor="server-host"
              hint={t('serversPage.addressHint')}
            >
              <Input id="server-host" value={derivedHost || '—'} readOnly className="u-mono" tabIndex={-1} />
            </FormField>

            <div className="srv-form__cred-hint">
              <FormField
                label={t('serversPage.credential')}
                htmlFor="server-credential"
                required
                error={errors.credentialId ? t(errors.credentialId) : undefined}
                hint={credentialsLoading ? t('common.loading') : undefined}
              >
                <Select
                  id="server-credential"
                  value={credentialId}
                  onChange={(event) => {
                    setCredentialId(event.target.value);
                    clearError('credentialId');
                  }}
                  options={credentialOptions}
                  placeholder={t('serversPage.selectCredential')}
                  disabled={credentialsLoading || credentialOptions.length === 0}
                  invalid={Boolean(errors.credentialId)}
                  aria-label={t('serversPage.credential')}
                />
              </FormField>

              {credentialNotSsh && (
                <InfoBar tone="warning">{t('serversPage.credentialNotSsh')}</InfoBar>
              )}

              {credentialsError && (
                <InfoBar tone="danger" title={t('serversPage.credentialsLoadFailed')}>
                  <div className="row row--wrap">
                    <span>{credentialsError}</span>
                    {onRetryCredentials && (
                      <Button variant="secondary" size="sm" onClick={onRetryCredentials}>
                        {t('common.retry')}
                      </Button>
                    )}
                  </div>
                </InfoBar>
              )}

              {!credentialsLoading && !credentialsError && credentials.length === 0 && (
                <div className="srv-cred-missing">
                  <div>
                    <p className="srv-cred-missing__title">{t('serversPage.credentialMissingTitle')}</p>
                    <p className="srv-cred-missing__hint">{t('serversPage.credentialMissingHint')}</p>
                  </div>
                </div>
              )}

              {!credOpen && (
                <div className="srv-cred-actions">
                  <Button variant="ghost" size="sm" icon={<Plus size={14} aria-hidden />} onClick={() => setCredOpen(true)}>
                    {t('credentialsPage.addCredential')}
                  </Button>
                </div>
              )}

              {credOpen && (
                <div className="srv-form__quick-cred" role="group" aria-label={t('credentialsPage.createCredential')}>
                  <div className="srv-form__quick-cred-head">
                    <span className="srv-form__quick-cred-title">{t('credentialsPage.createCredential')}</span>
                    <Button variant="ghost" size="sm" onClick={resetQuickCredential} disabled={credSaving}>
                      {t('common.cancel')}
                    </Button>
                  </div>
                  {credTopError && (
                    <InfoBar tone="danger" title={t('credentialsPage.saveFailed')}>
                      {credTopError}
                    </InfoBar>
                  )}
                  <div className="srv-form__pair srv-form__pair--equal">
                    <FormField label={t('credentialsPage.name')} htmlFor="quick-cred-name" required error={credErrors.name ? t(credErrors.name) : undefined}>
                      <Input
                        id="quick-cred-name"
                        value={credInput.name}
                        onChange={(event) => {
                          setCredInput((current) => ({ ...current, name: event.target.value }));
                          setCredErrors((current) => ({ ...current, name: undefined }));
                        }}
                        invalid={Boolean(credErrors.name)}
                        autoComplete="off"
                      />
                    </FormField>
                    <FormField label={t('credentialsPage.type')} htmlFor="quick-cred-type">
                      <Select
                        id="quick-cred-type"
                        value={credInput.type}
                        onChange={(event) => {
                          const type = event.target.value as CredentialInput['type'];
                          setCredInput((current) => ({ ...current, type }));
                          setCredErrors((current) => ({ ...current, password: undefined, privateKey: undefined }));
                        }}
                        options={[
                          { value: 'password', label: t('credentialsPage.typePassword') },
                          { value: 'private_key', label: t('credentialsPage.typePrivateKey') },
                        ]}
                        aria-label={t('credentialsPage.type')}
                      />
                    </FormField>
                  </div>
                  <div className="srv-form__pair srv-form__pair--equal">
                    <FormField label={t('credentialsPage.username')} htmlFor="quick-cred-username" required error={credErrors.username ? t(credErrors.username) : undefined}>
                      <Input
                        id="quick-cred-username"
                        value={credInput.username}
                        onChange={(event) => {
                          setCredInput((current) => ({ ...current, username: event.target.value }));
                          setCredErrors((current) => ({ ...current, username: undefined }));
                        }}
                        invalid={Boolean(credErrors.username)}
                        autoComplete="off"
                      />
                    </FormField>
                    {credInput.type === 'password' ? (
                      <FormField label={t('credentialsPage.password')} htmlFor="quick-cred-password" required error={credErrors.password ? t(credErrors.password) : undefined}>
                        <Input
                          id="quick-cred-password"
                          type="password"
                          value={credInput.password ?? ''}
                          onChange={(event) => {
                            setCredInput((current) => ({ ...current, password: event.target.value }));
                            setCredErrors((current) => ({ ...current, password: undefined }));
                          }}
                          invalid={Boolean(credErrors.password)}
                          autoComplete="new-password"
                        />
                      </FormField>
                    ) : (
                      <FormField label={t('credentialsPage.passphrase')} htmlFor="quick-cred-passphrase">
                        <Input
                          id="quick-cred-passphrase"
                          type="password"
                          value={credInput.passphrase ?? ''}
                          onChange={(event) => setCredInput((current) => ({ ...current, passphrase: event.target.value }))}
                          autoComplete="new-password"
                        />
                      </FormField>
                    )}
                  </div>
                  {credInput.type === 'private_key' && (
                    <FormField label={t('credentialsPage.privateKey')} htmlFor="quick-cred-privateKey" required error={credErrors.privateKey ? t(credErrors.privateKey) : undefined}>
                      <Textarea
                        id="quick-cred-privateKey"
                        rows={4}
                        value={credInput.privateKey ?? ''}
                        onChange={(event) => {
                          setCredInput((current) => ({ ...current, privateKey: event.target.value }));
                          setCredErrors((current) => ({ ...current, privateKey: undefined }));
                        }}
                        placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                        spellCheck={false}
                      />
                    </FormField>
                  )}
                  <div className="form-actions">
                    <Button variant="secondary" size="sm" onClick={resetQuickCredential} disabled={credSaving}>
                      {t('common.cancel')}
                    </Button>
                    <Button variant="primary" size="sm" onClick={handleCreateCredential} loading={credSaving}>
                      {t('credentialsPage.createCredential')}
                    </Button>
                  </div>
                </div>
              )}
            </div>

            <FormField label={t('serversPage.sshUsername')} htmlFor="server-ssh-username" hint={t('serversPage.sshUsernameHint')}>
              <Input
                id="server-ssh-username"
                value={sshUsername}
                onChange={(event) => setSshUsername(event.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </FormField>

            <div className="srv-form__probe">
              <div className="srv-form__probe-row">
                <Button
                  variant="secondary"
                  icon={<ShieldCheck size={14} aria-hidden />}
                  onClick={handleProbe}
                  loading={probing}
                  disabled={saving}
                  type="button"
                >
                  {probeResult ? t('serversPage.probeAgain') : t('serversPage.probe')}
                </Button>
                <span className="srv-form__hint">{t('serversPage.probeHint')}</span>
              </div>
              {probeError && (
                <InfoBar tone="danger" title={t('serversPage.probeFailed')}>
                  {probeError}
                </InfoBar>
              )}
              {probeResult && (
                <div className={probeStale ? 'srv-form__probe-result srv-form__probe-result--stale' : 'srv-form__probe-result'} aria-live="polite" data-stale={probeStale ? 'true' : 'false'}>
                  <InfoBar
                    tone={probeResult.reachable ? 'success' : 'danger'}
                    title={probeResult.reachable ? t('serversPage.probeReachable') : t('serversPage.probeUnreachable')}
                  >
                    {probeResult.reachable ? (
                      <PropertyList
                        columns={2}
                        items={[
                          { label: t('serversPage.probeOs'), value: probeResult.os?.prettyName || '—' },
                          { label: t('serversPage.probeArch'), value: architectureLabel(probeResult.architecture) || '—', mono: true },
                          {
                            label: t('serversPage.probePrivilege'),
                            value: `${probeResult.privileged ? t('serversPage.probeRoot') : t('serversPage.probeSudo')} · ${probeResult.privilegeMode || '—'}`,
                          },
                        ]}
                      />
                    ) : (
                      probeResult.error || t('serversPage.probeUnreachable')
                    )}
                  </InfoBar>
                  {probeStale && (
                    <div className="srv-form__probe-row">
                      <Badge tone="warning" icon={<XCircle size={12} aria-hidden />}>
                        {t('serversPage.probeStale')}
                      </Badge>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>

        <section className="srv-form__section" aria-labelledby="srv-section-proxy">
          <h3 className="srv-form__section-title" id="srv-section-proxy">
            {t('serversPage.proxy.title')}
          </h3>
          <div className="form-stack">
            <FormField label={t('serversPage.proxy.mode')} htmlFor="server-proxy-mode">
              <Select
                id="server-proxy-mode"
                value={proxyMode}
                onChange={(event) => setProxyMode(event.target.value as ServerProxyMode)}
                options={proxyModeOptions}
                aria-label={t('serversPage.proxy.mode')}
              />
            </FormField>

            {proxyMode === 'direct' && <p className="form-note">{t('serversPage.proxy.directHint')}</p>}

            {proxyMode === 'ssh_tunnel' && (
              <div className="srv-form__tunnel">
                <FormField
                  label={t('serversPage.proxy.tunnelServer')}
                  htmlFor="server-tunnel"
                  required
                  hint={t('serversPage.proxy.tunnelHint')}
                  error={errors.tunnelServerId ? t(errors.tunnelServerId) : undefined}
                >
                  <div className="srv-tunnel__control">
                    <SearchInput
                      value={tunnelQuery}
                      onChange={setTunnelQuery}
                      placeholder={t('serversPage.proxy.searchTunnelPlaceholder')}
                      ariaLabel={t('serversPage.proxy.searchTunnelPlaceholder')}
                      className="srv-tunnel__search"
                    />
                    <Select
                      id="server-tunnel"
                      value={tunnelServerId}
                      onChange={(event) => {
                        setTunnelServerId(event.target.value);
                        clearError('tunnelServerId');
                      }}
                      options={tunnelOptions}
                      placeholder={t('serversPage.proxy.selectTunnelServer')}
                      disabled={candidatesLoading && tunnelOptions.length === 0}
                      invalid={Boolean(errors.tunnelServerId)}
                      aria-label={t('serversPage.proxy.tunnelServer')}
                    />
                  </div>
                </FormField>
                <div className="srv-tunnel__notes" role="status" aria-live="polite">
                  {candidatesLoading && <p className="form-note">{t('serversPage.proxy.candidatesLoading')}</p>}
                  {searching && <p className="form-note">{t('serversPage.proxy.candidatesLoading')}</p>}
                  {candidatesError && !searchError && (
                    <InfoBar tone="warning">{t('serversPage.proxy.candidatesLoadFailed')}</InfoBar>
                  )}
                  {searchError && (
                    <InfoBar tone="warning">{t('serversPage.proxy.searchTunnelFailed')}</InfoBar>
                  )}
                  {!candidatesLoading && !searching && !searchError && !candidatesError && tunnelOptions.length === 0 && (
                    <p className="form-note">{t('serversPage.proxy.noTunnelCandidates')}</p>
                  )}
                  {!candidatesLoading && !searching && !searchError && tunnelQuery.trim() && filteredCandidates.length === 0 && (
                    <p className="form-note">{t('serversPage.proxy.searchTunnelEmpty')}</p>
                  )}
                </div>
              </div>
            )}

            {proxyMode === 'socks5' && (
              <div className="form-stack">
                <FormField
                  label={t('serversPage.proxy.socks5Address')}
                  htmlFor="server-socks5-address"
                  required
                  error={errors.socks5Address ? t(errors.socks5Address) : undefined}
                >
                  <Input
                    id="server-socks5-address"
                    value={socks5Address}
                    onChange={(event) => {
                      setSocks5Address(event.target.value);
                      clearError('socks5Address');
                    }}
                    invalid={Boolean(errors.socks5Address)}
                    placeholder={t('serversPage.proxy.socks5AddressPlaceholder')}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </FormField>
                <div className="srv-form__pair srv-form__pair--equal">
                  <FormField
                    label={t('serversPage.proxy.socks5Username')}
                    htmlFor="server-socks5-username"
                    error={errors.socks5Username ? t(errors.socks5Username) : undefined}
                  >
                    <Input
                      id="server-socks5-username"
                      value={socks5Username}
                      onChange={(event) => {
                        setSocks5Username(event.target.value);
                        clearError('socks5Username');
                      }}
                      invalid={Boolean(errors.socks5Username)}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </FormField>
                  <FormField
                    label={t('serversPage.proxy.socks5Password')}
                    htmlFor="server-socks5-password"
                    hint={t('serversPage.proxy.socks5AuthHint')}
                  >
                    <Input
                      id="server-socks5-password"
                      type="password"
                      value={socks5Password}
                      onChange={(event) => setSocks5Password(event.target.value)}
                      placeholder={editing?.socks5PasswordSet ? t('serversPage.proxy.socks5PasswordKeep') : undefined}
                      autoComplete="new-password"
                    />
                  </FormField>
                </div>
              </div>
            )}
          </div>
        </section>

        <section className="srv-form__section srv-form__section--advanced">
          <button
            type="button"
            className="ui-btn ui-btn--ghost ui-btn--sm srv-form__advanced-toggle"
            aria-expanded={advancedOpen}
            aria-controls="srv-advanced-fields"
            onClick={() => setAdvancedOpen((value) => !value)}
          >
            <span>{t('serversPage.sectionAdvanced')}</span>
            <span className="srv-advanced-toggle__icon" aria-hidden>
              {advancedOpen ? '−' : '+'}
            </span>
          </button>
          {advancedOpen && (
            <div className="srv-form__advanced" id="srv-advanced-fields">
              <FormField
                label={t('serversPage.dockerHost')}
                htmlFor="server-docker-host"
                required
                hint={t('serversPage.dockerHostHint')}
                error={errors.dockerHost ? t(errors.dockerHost) : undefined}
              >
                <Input
                  id="server-docker-host"
                  value={dockerHost}
                  onChange={(event) => {
                    setDockerHost(event.target.value);
                    clearError('dockerHost');
                  }}
                  invalid={Boolean(errors.dockerHost)}
                  autoComplete="off"
                  spellCheck={false}
                />
              </FormField>

              <FormField
                label={t('serversPage.variables')}
                htmlFor="server-variables"
                hint={t('serversPage.pairsHint')}
                error={errors.variables}
              >
                <Textarea
                  id="server-variables"
                  rows={4}
                  value={variablesText}
                  onChange={(event) => {
                    setVariablesText(event.target.value);
                    clearError('variables');
                  }}
                  placeholder={'HTTP_PROXY=http://proxy.internal:3128'}
                  spellCheck={false}
                  aria-invalid={Boolean(errors.variables) || undefined}
                />
              </FormField>
              {(pairs.issues.length > 0 || errors.variables) && (
                <ul className="srv-form__variable-issues" aria-live="polite">
                  {pairs.issues.map((issue) => (
                    <li
                      key={`${issue.line}-${issue.kind}`}
                      className={issue.kind === 'duplicate_key' ? 'srv-form__variable-issue--warning' : 'srv-form__variable-issue--error'}
                    >
                      {issue.kind === 'missing_separator'
                        ? t('serversPage.variablesErrorMissingSeparator', { line: issue.line })
                        : issue.kind === 'empty_key'
                          ? t('serversPage.variablesErrorEmptyKey', { line: issue.line })
                          : t('serversPage.variablesWarningDuplicateKey', { line: issue.line, key: issue.key ?? '' })}
                    </li>
                  ))}
                  {errors.variables && !blockingIssue && <li className="srv-form__variable-issue--error">{errors.variables}</li>}
                </ul>
              )}

              <FormField label={t('serversPage.notes')} htmlFor="server-notes">
                <Textarea id="server-notes" rows={3} value={notes} onChange={(event) => setNotes(event.target.value)} />
              </FormField>
            </div>
          )}
        </section>

        {hasSummary && (
          <div className="srv-form__summary" role="alert">
            <div className="srv-form__summary-title">
              <AlertCircle size={14} aria-hidden />
              {t('serversPage.validationSummary')}
            </div>
            <ul className="srv-form__summary-list">
              {summaryItems.map((item) => (
                <li key={item.key}>
                  <button type="button" className="srv-form__summary-link" onClick={() => focusField(item.key)}>
                    {item.message}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </form>
      </Dialog>
      <ConfirmDialog
        open={discardOpen}
        onOpenChange={(nextOpen) => {
          if (nextOpen) return;
          setDiscardOpen(false);
          setLeaveHref(null);
        }}
        title={t('serversPage.unsavedChangesTitle')}
        description={t('serversPage.unsavedChangesDescription')}
        confirmLabel={t('serversPage.discardChanges')}
        cancelLabel={t('serversPage.keepEditing')}
        tone="danger"
        onConfirm={confirmDiscard}
      />
    </>
  );
}

export default ServerFormDialog;
