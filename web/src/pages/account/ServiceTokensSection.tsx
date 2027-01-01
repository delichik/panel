import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Plus, RefreshCw, Trash2 } from '@/icons';
import {
  gatewayServiceTokensApi,
  type ServiceToken,
  type ServiceTokenCreated,
  type ServiceTokenEntry,
} from '@/api/access';
import {
  Badge,
  Button,
  ConfirmDialog,
  CopyButton,
  Dialog,
  EmptyState,
  FormField,
  InfoBar,
  Input,
  RadioGroup,
  Select,
  Spinner,
  Table,
  TableEmptyRow,
  useErrorDialog,
  useToast,
} from '@/components/ui';
import { SettingsSection } from '@/pages/settings/SettingsPrimitives';
import { useI18n } from '@/i18n';
import { formatDateTime } from '@/utils/datetime';

type TokenType = 'long-term' | 'temporary';

const NOTE_MAX = 200;
const MIN_TTL_MINUTES = 1;
const MAX_TTL_MINUTES = 30 * 24 * 60;

export default function ServiceTokensSection() {
  const { t } = useI18n();
  const notifyError = useErrorDialog();
  const toast = useToast();
  const [items, setItems] = useState<ServiceToken[]>([]);
  const [entries, setEntries] = useState<ServiceTokenEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [note, setNote] = useState('');
  const [domain, setDomain] = useState('');
  const [tokenType, setTokenType] = useState<TokenType>('long-term');
  const [ttlMinutes, setTtlMinutes] = useState('1440');
  const [created, setCreated] = useState<ServiceTokenCreated | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ServiceToken | null>(null);
  const [revoking, setRevoking] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const result = await gatewayServiceTokensApi.list();
      if (!mounted.current) return;
      setItems(Array.isArray(result?.items) ? result.items : []);
      const entryResult = await gatewayServiceTokensApi.entries();
      if (!mounted.current) return;
      setEntries(Array.isArray(entryResult?.items) ? entryResult.items : []);
    } catch (err) {
      if (!mounted.current) return;
      setLoadError(err instanceof Error && err.message ? err.message : t('account.serviceTokens.loadFailed'));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [t]);

  useEffect(() => { void load(); }, [load]);

  const entryOptions = useMemo(
    () => entries.map((entry) => ({
      value: entry.domain,
      label: entry.label && entry.label !== entry.domain ? `${entry.label} · ${entry.domain}` : entry.domain,
    })),
    [entries],
  );

  function openCreate() {
    setNote('');
    setDomain(entryOptions[0]?.value ?? '');
    setTokenType('long-term');
    setTtlMinutes('1440');
    setCreated(null);
    setCreateOpen(true);
  }

  async function create(event?: FormEvent) {
    event?.preventDefault();
    if (creating || !domain) return;
    const minutes = Number(ttlMinutes);
    if (tokenType === 'temporary' && (!Number.isInteger(minutes) || minutes < MIN_TTL_MINUTES || minutes > MAX_TTL_MINUTES)) {
      notifyError(t('account.serviceTokens.expiresMinutesInvalid'));
      return;
    }
    setCreating(true);
    try {
      const result = await gatewayServiceTokensApi.create({
        note: note.trim(),
        domain,
        longTerm: tokenType === 'long-term',
        ...(tokenType === 'temporary' ? { expiresInSeconds: minutes * 60 } : {}),
      });
      if (!mounted.current) return;
      setCreated(result);
      setCreateOpen(true);
      setItems((prev) => [result, ...prev]);
    } catch (err) {
      notifyError(t('account.serviceTokens.createFailed'), err);
    } finally {
      if (mounted.current) setCreating(false);
    }
  }

  async function revoke() {
    if (!revokeTarget || revoking) return;
    setRevoking(true);
    try {
      await gatewayServiceTokensApi.revoke(revokeTarget.id);
      if (!mounted.current) return;
      setRevokeTarget(null);
      toast.success(t('account.serviceTokens.revoked'));
      setItems((prev) => prev.map((item) => item.id === revokeTarget.id ? { ...item, status: 'revoked' } : item));
    } catch (err) {
      notifyError(t('account.serviceTokens.revokeFailed'), err);
    } finally {
      if (mounted.current) setRevoking(false);
    }
  }

  const typeOptions = useMemo(
    () => [
      { value: 'long-term', label: t('account.serviceTokens.typeLongTerm') },
      { value: 'temporary', label: t('account.serviceTokens.typeTemporary') },
    ],
    [t],
  );

  return (
    <>
      <SettingsSection
        title={t('account.serviceTokens.title')}
        description={t('account.serviceTokens.description')}
        actions={
          <>
            <Button size="sm" variant="secondary" loading={loading} icon={<RefreshCw size={14} aria-hidden="true" />} onClick={() => void load()}>
              {t('common.refresh')}
            </Button>
            <Button size="sm" variant="primary" icon={<Plus size={14} aria-hidden="true" />} disabled={entryOptions.length === 0} onClick={openCreate}>
              {t('account.serviceTokens.create')}
            </Button>
          </>
        }
      >
        {entryOptions.length === 0 && !loading && !loadError ? (
          <div className="account-inline-pad">
            <InfoBar tone="info">{t('account.serviceTokens.noEntries')}</InfoBar>
          </div>
        ) : null}
        {loadError ? (
          <div className="account-inline-pad">
            <EmptyState
              title={t('common.loadFailed')}
              description={loadError}
              action={<Button size="sm" loading={loading} icon={<RefreshCw size={14} aria-hidden="true" />} onClick={() => void load()}>{t('common.retry')}</Button>}
            />
          </div>
        ) : (
          <div className="account-table">
            <Table wrapped={false}>
              <thead>
                <tr>
                  <th scope="col">{t('account.serviceTokens.note')}</th>
                  <th scope="col">{t('account.serviceTokens.entry')}</th>
                  <th scope="col">{t('account.serviceTokens.type')}</th>
                  <th scope="col">{t('common.status')}</th>
                  <th scope="col">{t('account.serviceTokens.expiresAt')}</th>
                  <th scope="col"><span className="sr-only">{t('common.actions')}</span></th>
                </tr>
              </thead>
              <tbody>
                {loading && !items.length ? (
                  <TableEmptyRow colSpan={6}>
                    <span className="account-table__loading"><Spinner size="sm" decorative />{t('common.loading')}</span>
                  </TableEmptyRow>
                ) : items.length === 0 ? (
                  <TableEmptyRow colSpan={6}>
                    <EmptyState compact title={t('account.serviceTokens.empty')} />
                  </TableEmptyRow>
                ) : items.map((row) => (
                  <tr key={row.id} className="account-row">
                    <td>
                      <div className="account-cred__note">
                        <span>{row.note || '—'}</span>
                        <span className="account-cred__prefix">{row.tokenPrefix}…</span>
                      </div>
                    </td>
                    <td>
                      <div className="account-cred__note">
                        <span>{row.domain}</span>
                        {!row.entryAvailable ? <Badge tone="warning">{t('account.serviceTokens.entryUnavailable')}</Badge> : null}
                      </div>
                    </td>
                    <td>{t(row.longTerm ? 'account.serviceTokens.typeLongTerm' : 'account.serviceTokens.typeTemporary')}</td>
                    <td><Badge tone={row.status === 'active' ? 'success' : 'neutral'}>{t(`account.credentials.statusValue.${row.status}`)}</Badge></td>
                    <td>{row.longTerm ? t('account.serviceTokens.never') : formatDateTime(row.expiresAt)}</td>
                    <td>
                      <Button size="sm" variant="ghost" icon={<Trash2 size={15} aria-hidden="true" />} disabled={row.status !== 'active'} onClick={() => setRevokeTarget(row)}>
                        {t('account.serviceTokens.revoke')}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </SettingsSection>

      <Dialog
        open={createOpen}
        onOpenChange={(open) => { if (!open && !creating) { setCreateOpen(false); setCreated(null); } }}
        title={created ? t('account.serviceTokens.createdTitle') : t('account.serviceTokens.createTitle')}
        size="lg"
        dismissible={!creating}
        closeOnBackdrop={!creating}
        footer={created ? (
          <Button variant="primary" onClick={() => { setCreateOpen(false); setCreated(null); }}>{t('common.close')}</Button>
        ) : (
          <>
            <Button disabled={creating} onClick={() => setCreateOpen(false)}>{t('common.cancel')}</Button>
            <Button variant="primary" loading={creating} disabled={!domain} onClick={() => void create()}>{t('common.create')}</Button>
          </>
        )}
      >
        <div className="account-dialog-body">
          {created ? (
            <>
              <InfoBar tone="warning">{t('account.serviceTokens.showOnceHint')}</InfoBar>
              <div className="account-token-row">
                <Input value={created.token} readOnly className="account-token-input" onFocus={(event) => event.currentTarget.select()} aria-label={t('account.serviceTokens.tokenLabel')} />
                <CopyButton value={created.token} iconOnly variant="secondary" size="md" label={t('common.copy')} onCopied={() => toast.success(t('common.copied'))} />
              </div>
              <p className="account-meta">{t('account.serviceTokens.headerHint')}</p>
            </>
          ) : (
            <>
              <FormField label={t('account.serviceTokens.note')}>
                <Input value={note} maxLength={NOTE_MAX} placeholder={t('account.serviceTokens.notePlaceholder')} disabled={creating} onChange={(event) => setNote(event.target.value)} />
              </FormField>
              <FormField label={t('account.serviceTokens.entry')}>
                <Select value={domain} options={entryOptions} disabled={creating || !entryOptions.length} onChange={(event) => setDomain(event.target.value)} />
              </FormField>
              <div className="account-dialog-field">
                <span className="account-dialog-label">{t('account.serviceTokens.type')}</span>
                <RadioGroup name="service-token-type" value={tokenType} onChange={(value) => setTokenType(value as TokenType)} options={typeOptions} orientation="vertical" />
              </div>
              {tokenType === 'temporary' ? (
                <FormField label={t('account.serviceTokens.expiresMinutes')} hint={t('account.serviceTokens.expiresMinutesHint')}>
                  <Input type="number" min={MIN_TTL_MINUTES} max={MAX_TTL_MINUTES} step={1} inputMode="numeric" value={ttlMinutes} disabled={creating} onChange={(event) => setTtlMinutes(event.target.value)} />
                </FormField>
              ) : null}
            </>
          )}
        </div>
      </Dialog>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        onOpenChange={(open) => { if (!open && !revoking) setRevokeTarget(null); }}
        title={t('account.serviceTokens.revokeTitle')}
        description={t('account.serviceTokens.revokeConfirm', { domain: revokeTarget?.domain ?? '' })}
        confirmLabel={t('account.serviceTokens.revoke')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={revoking}
        onConfirm={() => void revoke()}
      />
    </>
  );
}
