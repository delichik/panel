import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  EmptyState,
  FormField,
  InfoBar,
  Input,
  Select,
  Switch,
  Table,
  useToast,
} from '@/components/ui';
import { Ban, Eye, EyeOff, Plus, RefreshCw, Save, Shield, Trash2 } from '@/icons';
import { reverseProxyFacilityApi } from '@/api/facilityApps';
import { useI18n } from '@/i18n';
import type { ThreatCategory, ThreatRuleMode } from '@/types/applications';
import { useReportDirty } from './unsavedGuard';
import type {
  FacilitySettings,
  FacilitySettingsSaveInput,
  ProxyIpBan,
  ProxySecurityEvent,
  ProxySecurityEventsResponse,
  ProxyThreatDetectionSettings,
  ProxyThreatRuleConfig,
  ReverseProxyConfig,
} from '@/types/facilityApps';
import { formatDateTime } from '@/utils/datetime';
import { errorText, LoadError, SectionCard } from './shared';

const THREAT_CATEGORIES: ThreatCategory[] = [
  'path_scan',
  'auth_bruteforce',
  'rate_limit',
  'forbidden_probe',
  'error_flood',
];

function defaultRules(): ProxyThreatRuleConfig[] {
  return [
    { category: 'path_scan', mode: 'observe', threshold: 3, windowSeconds: 300, banDurationSeconds: 3600 },
    { category: 'auth_bruteforce', mode: 'observe', threshold: 10, windowSeconds: 300, banDurationSeconds: 3600 },
    { category: 'rate_limit', mode: 'observe', threshold: 5, windowSeconds: 300, banDurationSeconds: 1800 },
    { category: 'forbidden_probe', mode: 'observe', threshold: 15, windowSeconds: 300, banDurationSeconds: 3600 },
    { category: 'error_flood', mode: 'observe', threshold: 30, windowSeconds: 300, banDurationSeconds: 1800 },
  ];
}

function threatFromSettings(settings?: FacilitySettings): ProxyThreatDetectionSettings {
  const src = settings?.threatDetection;
  const byCat = new Map<string, ProxyThreatRuleConfig>();
  for (const def of defaultRules()) byCat.set(def.category, def);
  for (const rule of src?.rules ?? []) {
    if (byCat.has(rule.category)) byCat.set(rule.category, { ...rule });
  }
  return {
    enabled: src?.enabled ?? true,
    skipPrivateIps: src?.skipPrivateIps ?? false,
    retentionDays: src?.retentionDays ?? 7,
    rules: THREAT_CATEGORIES.map((cat) => byCat.get(cat)!),
  };
}

function categoryTone(category: string): 'danger' | 'warning' | 'info' | 'neutral' {
  switch (category) {
    case 'path_scan':
    case 'auth_bruteforce':
      return 'danger';
    case 'rate_limit':
    case 'forbidden_probe':
      return 'warning';
    case 'error_flood':
      return 'info';
    default:
      return 'neutral';
  }
}

export function ReverseProxySecurityTab({
  config,
  canManage,
  onReload,
}: {
  config: ReverseProxyConfig;
  canManage: boolean;
  onReload: () => Promise<void>;
}) {
  const { t } = useI18n();
  const toast = useToast();

  const [category, setCategory] = useState('');
  const [includeIgnored, setIncludeIgnored] = useState(false);
  const [eventsData, setEventsData] = useState<ProxySecurityEventsResponse | null>(null);
  const [bans, setBans] = useState<ProxyIpBan[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [busyId, setBusyId] = useState('');

  const [banModalOpen, setBanModalOpen] = useState(false);
  const [banIp, setBanIp] = useState('');
  const [banDuration, setBanDuration] = useState('3600');
  const [banNote, setBanNote] = useState('');
  const [banError, setBanError] = useState('');
  const [banSubmitting, setBanSubmitting] = useState(false);

  const [unbanTarget, setUnbanTarget] = useState<ProxyIpBan | null>(null);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);

  const [rulesDraft, setRulesDraft] = useState<ProxyThreatDetectionSettings>(() => threatFromSettings(config.settings));
  const [rulesSavedSig, setRulesSavedSig] = useState(() => JSON.stringify(threatFromSettings(config.settings)));
  const [rulesSaving, setRulesSaving] = useState(false);
  const [rulesError, setRulesError] = useState('');
  const rulesDraftRef = useRef(rulesDraft);
  rulesDraftRef.current = rulesDraft;
  const rulesSavedSigRef = useRef(rulesSavedSig);
  rulesSavedSigRef.current = rulesSavedSig;

  useEffect(() => {
    const next = threatFromSettings(config.settings);
    const sig = JSON.stringify(next);
    // Keep an unsaved rules draft when the page refreshes (FAC F-01).
    if (JSON.stringify(rulesDraftRef.current) === rulesSavedSigRef.current) setRulesDraft(next);
    setRulesSavedSig(sig);
  }, [config.settings]);

  const rulesDirty = JSON.stringify(rulesDraft) !== rulesSavedSig;
  useReportDirty(rulesDirty);

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [evRes, banRes] = await Promise.all([
        reverseProxyFacilityApi.listSecurityEvents({
          category: category || undefined,
          includeIgnored,
          limit: 200,
        }),
        reverseProxyFacilityApi.listSecurityBans(),
      ]);
      setEventsData(evRes);
      setBans(banRes.items ?? []);
    } catch (err) {
      setLoadError(errorText(err, t));
    } finally {
      setLoading(false);
    }
  }, [category, includeIgnored, t]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function quickBan(event: ProxySecurityEvent, durationSeconds: number) {
    if (!canManage || busyId) return;
    setBusyId(event.id);
    try {
      await reverseProxyFacilityApi.createSecurityBan({
        ipCidr: event.clientIp,
        durationSeconds,
        category: event.category,
        domain: event.domain,
      });
      toast.success(t('proxySecurity.bans.created'));
      await loadData();
    } catch (err) {
      toast.error(errorText(err, t));
    } finally {
      setBusyId('');
    }
  }

  async function toggleIgnore(event: ProxySecurityEvent) {
    if (!canManage || busyId) return;
    setBusyId(event.id);
    try {
      await reverseProxyFacilityApi.setSecurityEventIgnored(event.id, !event.ignored);
      toast.success(event.ignored ? t('proxySecurity.events.restoredSaved') : t('proxySecurity.events.ignoredSaved'));
      await loadData();
    } catch (err) {
      toast.error(errorText(err, t));
    } finally {
      setBusyId('');
    }
  }

  async function confirmClearEvents() {
    if (!canManage) return;
    setClearConfirmOpen(false);
    try {
      await reverseProxyFacilityApi.clearSecurityEvents(category || undefined);
      toast.success(t('proxySecurity.events.cleared'));
      await loadData();
    } catch (err) {
      toast.error(errorText(err, t));
    }
  }

  async function submitManualBan() {
    if (!canManage || banSubmitting) return;
    const ip = banIp.trim();
    if (!ip) {
      setBanError(t('proxySecurity.bans.ipPlaceholder'));
      return;
    }
    setBanSubmitting(true);
    setBanError('');
    try {
      await reverseProxyFacilityApi.createSecurityBan({
        ipCidr: ip,
        durationSeconds: Number(banDuration) || 0,
        note: banNote.trim(),
      });
      toast.success(t('proxySecurity.bans.created'));
      setBanModalOpen(false);
      setBanIp('');
      setBanNote('');
      await loadData();
    } catch (err) {
      setBanError(errorText(err, t));
    } finally {
      setBanSubmitting(false);
    }
  }

  async function confirmUnban() {
    if (!unbanTarget || !canManage) return;
    const target = unbanTarget;
    setUnbanTarget(null);
    try {
      await reverseProxyFacilityApi.deleteSecurityBan(target.id);
      toast.success(t('proxySecurity.bans.removed'));
      await loadData();
    } catch (err) {
      toast.error(errorText(err, t));
    }
  }

  function updateRule(cat: ThreatCategory, patch: Partial<ProxyThreatRuleConfig>) {
    setRulesDraft((prev) => ({
      ...prev,
      rules: prev.rules.map((rule) => (rule.category === cat ? { ...rule, ...patch } : rule)),
    }));
    setRulesError('');
  }

  async function saveRules() {
    if (!canManage || rulesSaving) return;
    if (rulesDraft.retentionDays < 1 || rulesDraft.retentionDays > 90) {
      setRulesError(t('proxySecurity.rules.invalidNumber'));
      return;
    }
    for (const rule of rulesDraft.rules) {
      if (
        rule.threshold < 1 ||
        rule.threshold > 10000 ||
        rule.windowSeconds < 10 ||
        rule.windowSeconds > 86400 ||
        rule.banDurationSeconds < 60 ||
        rule.banDurationSeconds > 30 * 86400
      ) {
        setRulesError(t('proxySecurity.rules.invalidNumber'));
        return;
      }
    }
    const base = config.settings;
    const payload: FacilitySettingsSaveInput = {
      ...(typeof base?.version === 'number' ? { version: base.version } : {}),
      httpPortMode: base?.httpPortMode === 'redirect' ? 'redirect' : 'serve',
      hsts: {
        enabled: base?.hsts?.enabled === true,
        maxAgeSeconds: base?.hsts?.maxAgeSeconds ?? 31536000,
        includeSubDomains: base?.hsts?.includeSubDomains === true,
        preload: base?.hsts?.preload === true,
      },
      imageAutoUpdateEnabled: base?.imageAutoUpdateEnabled !== false,
      imageUpdateIntervalSeconds: base?.imageUpdateIntervalSeconds ?? 0,
      serviceTokenOfflineGraceSeconds: base?.serviceTokenOfflineGraceSeconds ?? 0,
      customHttpDirectives: base?.customHttpDirectives ?? [],
      serverTokens: base?.serverTokens === 'on' ? 'on' : 'off',
      clientMaxBodySize: (base?.clientMaxBodySize ?? '50m').trim() || '50m',
      tlsMinVersion: base?.tlsMinVersion === '1.3' ? '1.3' : '1.2',
      securityHeaders: base?.securityHeaders,
      rateLimit: base?.rateLimit,
      realIp: base?.realIp,
      ipAccess: base?.ipAccess,
      threatDetection: rulesDraft,
    };
    setRulesSaving(true);
    setRulesError('');
    try {
      await reverseProxyFacilityApi.saveSettings(payload);
      setRulesSavedSig(JSON.stringify(rulesDraft));
      toast.success(t('proxySecurity.rules.saved'));
      await onReload();
    } catch (err) {
      setRulesError(errorText(err, t));
    } finally {
      setRulesSaving(false);
    }
  }

  const summary = eventsData?.summary;
  const events = eventsData?.events ?? [];

  return (
    <div className="fac-stack">
      <div className="fac-form-grid fac-form-grid--two">
        <div className="fac-rp-card">
          <div className="fac-rp-card__head">
            <strong>{t('proxySecurity.stats.activeBans')}</strong>
            <Badge tone={summary?.activeBans ? 'danger' : 'neutral'}>{summary?.activeBans ?? 0}</Badge>
          </div>
          <p className="fac-muted">
            {t('proxySecurity.stats.autoManual', {
              auto: summary?.autoBans ?? 0,
              manual: summary?.manualBans ?? 0,
            })}
          </p>
        </div>
        <div className="fac-rp-card">
          <div className="fac-rp-card__head">
            <strong>{t('proxySecurity.stats.suspiciousIps')}</strong>
            <Badge tone={summary?.suspiciousIps ? 'warning' : 'neutral'}>{summary?.suspiciousIps ?? 0}</Badge>
          </div>
          <p className="fac-muted">
            {t('proxySecurity.stats.totalHits')}: {summary?.totalHits ?? 0} · {t('proxySecurity.stats.observeHint')}
          </p>
        </div>
      </div>

      {loadError ? <LoadError message={loadError} onRetry={() => void loadData()} /> : null}

      <SectionCard
        title={t('proxySecurity.events.title')}
        description={t('proxySecurity.events.hint')}
        actions={
          <div className="fac-actions">
            <Select
              value={category}
              onChange={(event) => setCategory(event.target.value)}
              options={[
                { value: '', label: t('proxySecurity.categories.all') },
                ...THREAT_CATEGORIES.map((cat) => ({
                  value: cat,
                  label: t(`proxySecurity.categories.${cat}`),
                })),
              ]}
            />
            <Checkbox
              checked={includeIgnored}
              onChange={(event) => setIncludeIgnored(event.target.checked)}
              label={t('proxySecurity.events.showIgnored')}
            />
            <Button size="sm" variant="ghost" icon={<RefreshCw size={14} aria-hidden="true" />} loading={loading} onClick={() => void loadData()}>
              {t('common.refresh')}
            </Button>
            {canManage ? (
              <Button size="sm" variant="secondary" icon={<Trash2 size={14} aria-hidden="true" />} disabled={!events.length} onClick={() => setClearConfirmOpen(true)}>
                {t('proxySecurity.events.clear')}
              </Button>
            ) : null}
          </div>
        }
      >
        {events.length === 0 && !loading ? (
          <EmptyState icon={<Shield size={24} aria-hidden="true" />} title={t('proxySecurity.events.empty')} />
        ) : (
          <Table>
            <thead>
              <tr>
                <th scope="col">{t('proxySecurity.events.colIp')}</th>
                <th scope="col">{t('proxySecurity.events.colCategory')}</th>
                <th scope="col">{t('proxySecurity.events.colTarget')}</th>
                <th scope="col">{t('proxySecurity.events.colHits')}</th>
                <th scope="col">{t('proxySecurity.events.colStatus')}</th>
                <th scope="col">{t('proxySecurity.events.colLastSeen')}</th>
                <th scope="col">{t('proxySecurity.events.colActions')}</th>
              </tr>
            </thead>
            <tbody>
              {events.map((ev) => (
                <tr key={ev.id}>
                  <td>
                    <code className="fac-rp-code">{ev.clientIp}</code>
                    {ev.serverName ? <div className="fac-muted">{ev.serverName}</div> : null}
                  </td>
                  <td>
                    <Badge tone={categoryTone(ev.category)}>{t(`proxySecurity.categories.${ev.category}`)}</Badge>
                  </td>
                  <td>
                    <div>{ev.domain || '—'}</div>
                    {ev.samplePath ? <code className="fac-rp-code">{ev.samplePath}</code> : null}
                  </td>
                  <td>
                    <strong>{ev.hitCount}</strong>
                    <div className="fac-muted">HTTP {ev.lastStatus}</div>
                  </td>
                  <td>
                    <div className="fac-rp-inline">
                      {ev.banned ? <Badge tone="danger">{t('proxySecurity.events.banned')}</Badge> : null}
                      {ev.ignored ? <Badge tone="neutral">{t('proxySecurity.events.ignored')}</Badge> : null}
                      {!ev.banned && !ev.ignored && ev.thresholdReached ? (
                        <Badge tone="warning">{t('proxySecurity.events.thresholdReached')}</Badge>
                      ) : null}
                    </div>
                  </td>
                  <td>{formatDateTime(ev.lastSeenAt)}</td>
                  <td>
                    {canManage ? (
                      <div className="fac-actions">
                        {!ev.banned ? (
                          <>
                            <Button size="sm" variant="secondary" disabled={busyId === ev.id} onClick={() => void quickBan(ev, 3600)}>
                              {t('proxySecurity.events.ban1h')}
                            </Button>
                            <Button size="sm" variant="secondary" disabled={busyId === ev.id} onClick={() => void quickBan(ev, 86400)}>
                              {t('proxySecurity.events.ban24h')}
                            </Button>
                          </>
                        ) : null}
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={ev.ignored ? <Eye size={14} aria-hidden="true" /> : <EyeOff size={14} aria-hidden="true" />}
                          disabled={busyId === ev.id}
                          onClick={() => void toggleIgnore(ev)}
                        >
                          {ev.ignored ? t('proxySecurity.events.unignore') : t('proxySecurity.events.ignore')}
                        </Button>
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </SectionCard>

      <SectionCard
        title={t('proxySecurity.bans.title')}
        description={t('proxySecurity.bans.hint')}
        actions={
          canManage ? (
            <Button size="sm" variant="primary" icon={<Plus size={14} aria-hidden="true" />} onClick={() => setBanModalOpen(true)}>
              {t('proxySecurity.bans.add')}
            </Button>
          ) : null
        }
      >
        {bans.length === 0 ? (
          <EmptyState icon={<Ban size={24} aria-hidden="true" />} title={t('proxySecurity.bans.empty')} />
        ) : (
          <Table>
            <thead>
              <tr>
                <th scope="col">{t('proxySecurity.bans.colIp')}</th>
                <th scope="col">{t('proxySecurity.bans.colSource')}</th>
                <th scope="col">{t('proxySecurity.bans.colCategory')}</th>
                <th scope="col">{t('proxySecurity.bans.colExpires')}</th>
                <th scope="col">{t('proxySecurity.bans.colNote')}</th>
                <th scope="col">{t('proxySecurity.events.colActions')}</th>
              </tr>
            </thead>
            <tbody>
              {bans.map((ban) => (
                <tr key={ban.id}>
                  <td>
                    <code className="fac-rp-code">{ban.ipCidr}</code>
                  </td>
                  <td>
                    <Badge tone={ban.source === 'auto' ? 'warning' : 'danger'}>
                      {ban.source === 'auto' ? t('proxySecurity.bans.sourceAuto') : t('proxySecurity.bans.sourceManual')}
                    </Badge>
                  </td>
                  <td>{ban.category ? t(`proxySecurity.categories.${ban.category}`) : '—'}</td>
                  <td>{ban.expiresAt ? formatDateTime(ban.expiresAt) : t('proxySecurity.bans.permanent')}</td>
                  <td>{ban.note || ban.domain || '—'}</td>
                  <td>
                    {canManage ? (
                      <Button size="sm" variant="secondary" onClick={() => setUnbanTarget(ban)}>
                        {t('proxySecurity.bans.unban')}
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </SectionCard>

      <SectionCard
        title={t('proxySecurity.rules.title')}
        description={t('proxySecurity.rules.hint')}
        actions={
          canManage ? (
            <Button size="sm" variant="primary" icon={<Save size={14} aria-hidden="true" />} loading={rulesSaving} disabled={!rulesDirty} onClick={() => void saveRules()}>
              {t('common.save')}
            </Button>
          ) : null
        }
      >
        <div className="fac-stack">
          {rulesError ? <InfoBar tone="danger">{rulesError}</InfoBar> : null}
          <div className="fac-form-grid fac-form-grid--two">
            <Switch
              checked={rulesDraft.enabled}
              disabled={!canManage || rulesSaving}
              label={t('proxySecurity.rules.enabled')}
              description={t('proxySecurity.rules.enabledHint')}
              onChange={(checked) => setRulesDraft((prev) => ({ ...prev, enabled: checked }))}
            />
            <Switch
              checked={rulesDraft.skipPrivateIps}
              disabled={!canManage || rulesSaving || !rulesDraft.enabled}
              label={t('proxySecurity.rules.skipPrivate')}
              description={t('proxySecurity.rules.skipPrivateHint')}
              onChange={(checked) => setRulesDraft((prev) => ({ ...prev, skipPrivateIps: checked }))}
            />
            <FormField label={t('proxySecurity.rules.retentionDays')}>
              <Input
                type="number"
                min={1}
                max={90}
                disabled={!canManage || rulesSaving}
                value={String(rulesDraft.retentionDays)}
                onChange={(event) => setRulesDraft((prev) => ({ ...prev, retentionDays: Number(event.target.value) || 7 }))}
              />
            </FormField>
          </div>

          <Table>
            <thead>
              <tr>
                <th scope="col">{t('proxySecurity.rules.colCategory')}</th>
                <th scope="col">{t('proxySecurity.rules.colMode')}</th>
                <th scope="col">{t('proxySecurity.rules.colThreshold')}</th>
                <th scope="col">{t('proxySecurity.rules.colWindow')}</th>
                <th scope="col">{t('proxySecurity.rules.colBanDuration')}</th>
              </tr>
            </thead>
            <tbody>
              {rulesDraft.rules.map((rule) => (
                <tr key={rule.category}>
                  <td>
                    <div className="fac-stack">
                      <Badge tone={categoryTone(rule.category)}>{t(`proxySecurity.categories.${rule.category}`)}</Badge>
                      <span className="fac-muted">{t(`proxySecurity.categoryHints.${rule.category}`)}</span>
                    </div>
                  </td>
                  <td>
                    <Select
                      value={rule.mode}
                      disabled={!canManage || rulesSaving || !rulesDraft.enabled}
                      onChange={(event) => updateRule(rule.category, { mode: event.target.value as ThreatRuleMode })}
                      options={[
                        { value: 'off', label: t('proxySecurity.modes.off') },
                        { value: 'observe', label: t('proxySecurity.modes.observe') },
                        { value: 'auto_ban', label: t('proxySecurity.modes.auto_ban') },
                      ]}
                    />
                  </td>
                  <td>
                    <Input
                      type="number"
                      min={1}
                      max={10000}
                      disabled={!canManage || rulesSaving || !rulesDraft.enabled || rule.mode === 'off'}
                      value={String(rule.threshold)}
                      onChange={(event) => updateRule(rule.category, { threshold: Number(event.target.value) || 1 })}
                    />
                  </td>
                  <td>
                    <Input
                      type="number"
                      min={10}
                      max={86400}
                      disabled={!canManage || rulesSaving || !rulesDraft.enabled || rule.mode === 'off'}
                      value={String(rule.windowSeconds)}
                      onChange={(event) => updateRule(rule.category, { windowSeconds: Number(event.target.value) || 60 })}
                    />
                  </td>
                  <td>
                    <Input
                      type="number"
                      min={60}
                      max={2592000}
                      disabled={!canManage || rulesSaving || !rulesDraft.enabled || rule.mode !== 'auto_ban'}
                      value={String(rule.banDurationSeconds)}
                      onChange={(event) => updateRule(rule.category, { banDurationSeconds: Number(event.target.value) || 3600 })}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      </SectionCard>

      <Dialog
        open={banModalOpen}
        onOpenChange={(open) => {
          if (!banSubmitting) setBanModalOpen(open);
        }}
        title={t('proxySecurity.bans.modalTitle')}
        footer={
          <div className="fac-actions">
            <Button variant="ghost" disabled={banSubmitting} onClick={() => setBanModalOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" loading={banSubmitting} onClick={() => void submitManualBan()}>
              {t('proxySecurity.bans.add')}
            </Button>
          </div>
        }
      >
        <div className="fac-stack">
          {banError ? <InfoBar tone="danger">{banError}</InfoBar> : null}
          <FormField label={t('proxySecurity.bans.ipLabel')} required>
            <Input
              value={banIp}
              placeholder={t('proxySecurity.bans.ipPlaceholder')}
              onChange={(event) => setBanIp(event.target.value)}
            />
          </FormField>
          <FormField label={t('proxySecurity.bans.durationLabel')}>
            <Select
              value={banDuration}
              onChange={(event) => setBanDuration(event.target.value)}
              options={[
                { value: '3600', label: t('proxySecurity.bans.duration1h') },
                { value: '86400', label: t('proxySecurity.bans.duration24h') },
                { value: '604800', label: t('proxySecurity.bans.duration7d') },
                { value: '0', label: t('proxySecurity.bans.durationPermanent') },
              ]}
            />
          </FormField>
          <FormField label={t('proxySecurity.bans.noteLabel')}>
            <Input
              value={banNote}
              placeholder={t('proxySecurity.bans.notePlaceholder')}
              onChange={(event) => setBanNote(event.target.value)}
            />
          </FormField>
        </div>
      </Dialog>

      <ConfirmDialog
        open={unbanTarget !== null}
        onOpenChange={(open) => {
          if (!open) setUnbanTarget(null);
        }}
        title={t('proxySecurity.bans.unbanConfirmTitle', { ip: unbanTarget?.ipCidr ?? '' })}
        description={t('proxySecurity.bans.unbanConfirmBody')}
        confirmLabel={t('proxySecurity.bans.unban')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => void confirmUnban()}
      />

      <ConfirmDialog
        open={clearConfirmOpen}
        onOpenChange={setClearConfirmOpen}
        title={t('proxySecurity.events.clearConfirmTitle')}
        description={t('proxySecurity.events.clearConfirmBody')}
        confirmLabel={t('proxySecurity.events.clear')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        onConfirm={() => void confirmClearEvents()}
      />
    </div>
  );
}
