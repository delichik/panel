import { useCallback, useEffect, useRef, useState } from 'react';
import { Plus, RefreshCw, Shield, ShieldAlert, ShieldCheck, Trash2 } from '@/icons';
import { securityApi } from '@/api/security';
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  FormField,
  IconButton,
  InfoBar,
  Input,
  PropertyList,
  Skeleton,
  Table,
  TableEmptyRow,
  useToast,
} from '@/components/ui';
import { useI18n } from '@/i18n';
import type { ServerDto } from '@/types/servers';
import type { UfwRule, UfwState } from '@/types/security';
import { ufwTone, validateUfwRule } from './securityModel';
import { errorText } from './tabUtils';

export interface FirewallTabProps {
  server: ServerDto;
}

function firewallStatusKey(state: UfwState | null): string {
  if (!state) return 'serversPage.firewall.status.unknown';
  if (!state.supported) return 'serversPage.firewall.status.unsupported';
  if (!state.installed) return 'serversPage.firewall.status.notInstalled';
  if (!state.active) return 'serversPage.firewall.status.inactive';
  return 'serversPage.firewall.status.active';
}

function firewallActionLabel(t: (key: string) => string, action: string | undefined) {
  const normalized = (action || '').trim().toUpperCase();
  const keys: Record<string, string> = {
    'ALLOW IN': 'serversPage.firewall.action.allowIn',
    'DENY IN': 'serversPage.firewall.action.denyIn',
    'REJECT IN': 'serversPage.firewall.action.denyIn',
    'ALLOW OUT': 'serversPage.firewall.action.allowOut',
    'DENY OUT': 'serversPage.firewall.action.denyOut',
    'REJECT OUT': 'serversPage.firewall.action.denyOut',
    ALLOW: 'serversPage.firewall.action.allow',
    DENY: 'serversPage.firewall.action.deny',
  };
  return (keys[normalized] && t(keys[normalized])) || action || '—';
}

function firewallEndpointLabel(t: (key: string) => string, value: string | undefined) {
  const normalized = (value || '').trim();
  return normalized === 'Anywhere' ? t('serversPage.firewall.anywhere') : normalized;
}

function firewallPolicyLabel(t: (key: string) => string, policy: string | undefined) {
  const normalized = (policy || '').trim().toLowerCase();
  if (normalized === 'deny incoming, allow outgoing') return t('serversPage.firewall.policy.denyInAllowOut');
  if (normalized === 'allow incoming, allow outgoing') return t('serversPage.firewall.policy.allowInAllowOut');
  return policy || t('securityPage.noDefaultPolicy');
}

/** Network & security → Firewall tab (UI-SRV-019): UFW state, allow rules, guarded delete. */
export function FirewallTab({ server }: FirewallTabProps) {
  const { t } = useI18n();
  const toast = useToast();
  const [state, setState] = useState<UfwState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [portInput, setPortInput] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<UfwRule | null>(null);
  const [deleting, setDeleting] = useState(false);
  const tokenRef = useRef(0);

  const load = useCallback(async (silent: boolean) => {
    const token = ++tokenRef.current;
    if (!silent) setLoading(true);
    try {
      const next = await securityApi.ufwState(server.id);
      if (token !== tokenRef.current) return;
      setState(next);
      setError(null);
    } catch (cause) {
      if (token !== tokenRef.current) return;
      setError(errorText(cause, t('securityPage.loadPanelFailed')));
    } finally {
      if (token === tokenRef.current) setLoading(false);
    }
  }, [server.id, t]);

  useEffect(() => {
    setState(null);
    setError(null);
    setPortInput('');
    setFormError(null);
    setDeleteTarget(null);
    void load(false);
    return () => { tokenRef.current += 1; };
  }, [load]);

  const canEdit = Boolean(state?.supported && state?.installed);
  const rules = state?.rules ?? [];

  const addRule = async () => {
    if (adding || !state) return;
    const port = Number(portInput.trim());
    const errors = validateUfwRule({ port, protocol: 'tcp', from: 'any' });
    if (errors.port || !/^\d+$/.test(portInput.trim())) {
      setFormError(t('securityPage.validationPort'));
      return;
    }
    setFormError(null);
    setAdding(true);
    try {
      const next = await securityApi.addUfwRule(server.id, { port, protocol: 'tcp', from: 'any' });
      if (next && typeof next === 'object' && 'supported' in next) setState(next);
      setPortInput('');
      toast.success(t('securityPage.ruleAdded'));
      await load(true);
    } catch (cause) {
      toast.error(errorText(cause, t('common.operationFailed')), t('securityPage.addRule'));
    } finally {
      setAdding(false);
    }
  };

  const deleteRule = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      const next = await securityApi.deleteUfwRule(server.id, deleteTarget.number);
      if (next && typeof next === 'object' && 'supported' in next) setState(next);
      toast.success(t('securityPage.ruleDeleted'));
      setDeleteTarget(null);
      await load(true);
    } catch (cause) {
      toast.error(errorText(cause, t('common.operationFailed')), t('securityPage.deleteRule'));
    } finally {
      setDeleting(false);
    }
  };

  const facts = state
    ? [
        { label: t('serversPage.firewall.supported'), value: state.supported ? t('common.yes') : t('serversPage.firewall.notSupported') },
        { label: t('securityPage.installed'), value: state.installed ? t('common.yes') : t('serversPage.firewall.notInstalled') },
        { label: t('securityPage.active'), value: state.active ? t('securityPage.enabled') : t('securityPage.disabled') },
        { label: t('serversPage.firewall.defaultPolicy'), value: firewallPolicyLabel(t, state.defaultPolicy) },
      ]
    : [];

  return (
    <div className="srv-tab srv-tab--scroll srv-firewall" data-testid="server-firewall-tab">
      <div className="srv-tab__scroll">
        <section className="srv-detail-section" aria-label={t('securityPage.ufw')}>
          <header className="srv-detail-section__head">
            <h3 className="srv-detail-section__title">
              <Shield size={15} aria-hidden="true" />
              {t('securityPage.ufw')}
              <Badge tone={ufwTone(state)} icon={state?.active ? <ShieldCheck size={12} /> : <ShieldAlert size={12} />}>
                {t(firewallStatusKey(state))}
              </Badge>
            </h3>
            <div className="srv-tab__actions">
              <Button
                variant="secondary"
                size="sm"
                icon={<RefreshCw size={14} />}
                loading={loading}
                onClick={() => { void load(Boolean(state)); }}
              >
                {t('common.refresh')}
              </Button>
            </div>
          </header>

          <InfoBar tone="info">{t('securityPage.managedAutomatically')}</InfoBar>
          {error ? (
            <InfoBar tone={state ? 'warning' : 'danger'} title={t('securityPage.loadPanelFailed')}>
              <div className="srv-inline-error">
                <span>{error}</span>
                <Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} loading={loading} onClick={() => { void load(Boolean(state)); }}>
                  {t('common.retry')}
                </Button>
              </div>
            </InfoBar>
          ) : null}

          {loading && !state ? (
            <div className="srv-firewall-facts"><Skeleton width="70%" height={16} /><Skeleton width="50%" height={16} /></div>
          ) : state ? (
            <PropertyList items={facts} columns={2} />
          ) : null}

          <div className="srv-firewall-add">
            <FormField label={t('securityPage.port')} hint={t('securityPage.addRuleDescription')} error={formError || undefined} required>
              <Input
                value={portInput}
                onChange={(event) => { setPortInput(event.target.value); if (formError) setFormError(null); }}
                inputMode="numeric"
                placeholder="22"
                invalid={Boolean(formError)}
                disabled={adding || !canEdit}
                autoComplete="off"
                className="srv-firewall-add__input"
              />
            </FormField>
            <Button
              variant="primary"
              size="md"
              icon={<Plus size={15} />}
              loading={adding}
              disabled={!canEdit || adding || !portInput.trim()}
              onClick={() => { void addRule(); }}
            >
              {t('securityPage.addRule')}
            </Button>
          </div>
        </section>

        <section className="srv-detail-section" aria-label={t('securityPage.ufw')}>
          <Table wrapped stickyHeader density="sm" className="srv-table" aria-label={t('securityPage.ufw')}>
            <thead>
              <tr>
                <th scope="col">{t('securityPage.ruleNumber')}</th>
                <th scope="col">{t('securityPage.to')}</th>
                <th scope="col">{t('securityPage.action')}</th>
                <th scope="col">{t('securityPage.from')}</th>
                <th scope="col" className="srv-col-actions">{t('common.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {loading && !state ? (
                Array.from({ length: 3 }).map((_, index) => (
                  <tr key={`skeleton-${index}`}>
                    {Array.from({ length: 5 }).map((__, cell) => (
                      <td key={cell}><Skeleton width={cell === 4 ? 32 : '70%'} height={14} /></td>
                    ))}
                  </tr>
                ))
              ) : rules.length === 0 ? (
                <TableEmptyRow colSpan={5}>
                  <EmptyState compact icon={<Shield size={22} />} title={t('securityPage.noRules')} description={t('securityPage.noRulesHint')} />
                </TableEmptyRow>
              ) : (
                rules.map((rule) => {
                  const allow = String(rule.action).toUpperCase().startsWith('ALLOW');
                  return (
                    <tr key={rule.number}>
                      <td className="u-tabular">{rule.number}</td>
                      <td className="u-mono u-break" title={rule.to}>{firewallEndpointLabel(t, rule.to)}</td>
                      <td>
                        <Badge tone={allow ? 'success' : 'warning'} title={rule.action || undefined}>
                          {firewallActionLabel(t, rule.action)}
                        </Badge>
                      </td>
                      <td className="u-mono u-break" title={rule.from}>{firewallEndpointLabel(t, rule.from)}</td>
                      <td className="srv-col-actions">
                        <div className="srv-row-actions">
                          <IconButton
                            label={t('securityPage.deleteRule')}
                            icon={<Trash2 size={15} />}
                            variant="ghost"
                            size="sm"
                            disabled={!canEdit || deleting}
                            onClick={() => setDeleteTarget(rule)}
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </Table>
        </section>
      </div>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => { if (!open && !deleting) setDeleteTarget(null); }}
        title={t('securityPage.deleteRule')}
        description={t('securityPage.confirmDescription')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={deleting}
        onConfirm={deleteRule}
      >
        {deleteTarget ? (
          <p className="srv-confirm-impact">
            <span className="u-mono">{deleteTarget.to}</span>
            {' · '}
            {deleteTarget.action}
            {' · '}
            <span className="u-mono">{deleteTarget.from}</span>
          </p>
        ) : null}
        <p className="srv-confirm-impact">{t('securityPage.confirmImpact')}</p>
      </ConfirmDialog>
    </div>
  );
}

export default FirewallTab;
