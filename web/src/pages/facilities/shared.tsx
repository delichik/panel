import { useMemo, useState } from 'react';
import { RefreshCw } from '@/icons';
import { Badge, Button, InfoBar, SearchInput, Spinner, cn } from '@/components/ui';
import { useI18n } from '@/i18n';
import { ApiError } from '@/api/client';
import type { ServerDto } from '@/types/servers';

export type Translate = (key: string, params?: Record<string, string | number>) => string;

/** Human readable message for any thrown value, preferring the API message. */
export function errorText(error: unknown, t: Translate): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return t('common.operationFailed');
}

/** True when the API rejected the request with one of the given stable codes. */
export function hasApiCode(error: unknown, ...codes: string[]): boolean {
  return error instanceof ApiError && codes.includes(error.code);
}

export function isApiStatus(error: unknown, status: number): boolean {
  return error instanceof ApiError && error.status === status;
}

/** Inline load failure with a retry affordance. Never used for explicit actions. */
export function LoadError({
  message,
  onRetry,
  retrying,
  className,
}: {
  message: string;
  onRetry: () => void;
  retrying?: boolean;
  className?: string;
}) {
  const { t } = useI18n();
  return (
    <InfoBar
      tone="danger"
      className={cn('fac-load-error', className)}
      title={t('common.loadFailed')}
    >
      <p className="fac-load-error__text">{message}</p>
      <Button size="sm" variant="secondary" icon={<RefreshCw aria-hidden="true" />} loading={retrying} onClick={onRetry}>
        {t('common.retry')}
      </Button>
    </InfoBar>
  );
}

export function LoadingBlock({ label }: { label?: string }) {
  const { t } = useI18n();
  return (
    <div className="fac-loading" role="status" aria-live="polite">
      <Spinner size="sm" decorative />
      <span>{label ?? t('common.loading')}</span>
    </div>
  );
}

export function SectionCard({
  title,
  description,
  actions,
  children,
  className,
  id,
}: {
  title?: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section id={id} className={cn('fac-card', className)} aria-label={typeof title === 'string' ? title : undefined}>
      {title || description || actions ? (
        <header className="fac-card__header">
          <div className="fac-card__heading">
            {title ? <h2 className="fac-card__title">{title}</h2> : null}
            {description ? <p className="fac-card__desc">{description}</p> : null}
          </div>
          {actions ? <div className="fac-card__actions">{actions}</div> : null}
        </header>
      ) : null}
      <div className="fac-card__body">{children}</div>
    </section>
  );
}

export interface MultiServerPickerProps {
  servers: ServerDto[];
  selected: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  /** compact: one column, two from sm and three from xl (facility config forms). */
  variant?: 'default' | 'compact';
  /** Optional list of servers that must always be offered even if absent from the loaded list. */
  extraNames?: Record<string, string>;
  emptyHint?: string;
  label: string;
}

/**
 * Compact multi-select grid for choosing servers (2 columns from sm, 3 from xl).
 * Used by the network-probe and metrics facilities. Keeps selection order stable.
 */
export function MultiServerPicker({
  servers,
  selected,
  onChange,
  disabled = false,
  variant = 'default',
  extraNames,
  emptyHint,
  label,
}: MultiServerPickerProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const rows = useMemo(() => {
    const known = new Set(servers.map((server) => server.id));
    const unknown = selected
      .filter((id) => !known.has(id))
      .map((id) => ({ id, name: extraNames?.[id] ?? id, host: '' }));
    const all = [
      ...servers.map((server) => ({ id: server.id, name: server.name, host: server.host, reachable: server.reachable })),
      ...unknown,
    ];
    const term = query.trim().toLowerCase();
    if (!term) return all;
    return all.filter((server) => server.name.toLowerCase().includes(term) || server.host.toLowerCase().includes(term) || server.id.toLowerCase().includes(term));
  }, [servers, selected, extraNames, query]);

  const toggle = (id: string) => {
    if (disabled) return;
    if (selectedSet.has(id)) onChange(selected.filter((item) => item !== id));
    else onChange([...selected, id]);
  };

  return (
    <div className="fac-picker" role="group" aria-label={label}>
      {servers.length > 8 ? (
        <SearchInput
          value={query}
          onChange={setQuery}
          placeholder={t('facilitiesPage.serverPicker.search')}
          ariaLabel={t('facilitiesPage.serverPicker.search')}
        />
      ) : null}
      {rows.length === 0 ? (
        <p className="fac-muted fac-picker__empty">{emptyHint ?? t('facilitiesPage.serverPicker.empty')}</p>
      ) : (
        <div className={`fac-picker__grid${variant === 'compact' ? ' fac-picker__grid--compact' : ''}`}>
          {rows.map((server) => {
            const active = selectedSet.has(server.id);
            return (
              <label key={server.id} className={cn('fac-picker__checkbox', active && 'is-selected', disabled && 'is-disabled')}>
                <input
                  type="checkbox"
                  checked={active}
                  disabled={disabled}
                  onChange={() => toggle(server.id)}
                />
                <span className="fac-picker__text">
                  <span className="fac-picker__name">{server.name}</span>
                  <span className="fac-picker__host fac-mono">{server.host || server.id}</span>
                </span>
                {'reachable' in server && server.reachable === false ? (
                  <Badge tone="danger" size="sm">
                    {t('facilitiesPage.serverPicker.unreachable')}
                  </Badge>
                ) : null}
              </label>
            );
          })}
        </div>
      )}
      <div className="fac-picker__footer">
        <span className="fac-muted">{t('facilitiesPage.serverPicker.selectedCount', { count: selected.length })}</span>
        {selected.length > 0 && !disabled ? (
          <Button size="sm" variant="ghost" onClick={() => onChange([])}>
            {t('facilitiesPage.serverPicker.clear')}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** Render a server display name by id, falling back to the id itself. */
export function serverName(servers: ServerDto[], id: string, fallback?: string): string {
  return servers.find((server) => server.id === id)?.name ?? fallback ?? id;
}
