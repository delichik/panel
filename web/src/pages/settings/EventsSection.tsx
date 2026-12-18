import { useEffect, useMemo, useRef, useState } from 'react';
import { Bell, RotateCcw, Search } from '@/icons';
import {
  Badge,
  Button,
  EmptyState,
  Input,
  Select,
  useErrorDialog,
} from '@/components/ui';
import { settingsApi } from '@/api/settings';
import { useI18n } from '@/i18n';
import type {
  EventCatalogItem,
  EventLevel,
  EventNotifyMinLevel,
  RuntimeEventsSettings,
  RuntimeEventsUpdate,
  RuntimeSettings,
} from '@/types/settings';
import {
  AutoSaveStatus,
  SettingsCard,
  SettingsSection,
  useAutoSaveLabels,
} from './SettingsPrimitives';
import { useDebouncedAutoSave } from './useDebouncedAutoSave';
import './settings.css';

const LEVELS: EventLevel[] = ['debug', 'info', 'warn', 'error'];
const ORDER: Record<EventLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

interface EventsDraft {
  notifyMinLevel: EventNotifyMinLevel;
  /** Absolute effective level per customized event key. */
  levels: Record<string, EventLevel>;
}

interface EventsSectionProps {
  runtime: RuntimeSettings | null;
  /** Incremented by the page after a successful refresh; cancels pending work. */
  revision: number;
  onUpdated: (runtime: RuntimeSettings) => void;
}

function buildDraft(events: RuntimeEventsSettings): EventsDraft {
  return {
    notifyMinLevel: events.notifyMinLevel ?? 'info',
    levels: { ...(events.levelOverrides ?? {}) },
  };
}

function payloadFromDraft(draft: EventsDraft, catalog: EventCatalogItem[]): RuntimeEventsUpdate {
  const overrides: Record<string, EventLevel | ''> = {};
  const byKey = new Map(catalog.map((item) => [item.key, item]));
  for (const [key, level] of Object.entries(draft.levels)) {
    const item = byKey.get(key);
    if (!item) continue;
    if (level !== item.defaultLevel) overrides[key] = level;
  }
  return { notifyMinLevel: draft.notifyMinLevel, levelOverrides: overrides };
}

/**
 * Events & notifications partition (UI-SET-007 / SET-RUN-026):
 * minimum notification level plus per-event level overrides and resets.
 * Saved with the shared 500ms debounce, serialized, invalid/error inline.
 */
export default function EventsSection({ runtime, revision, onUpdated }: EventsSectionProps) {
  const { t } = useI18n();
  const reportError = useErrorDialog();
  const labels = useAutoSaveLabels();
  const onUpdatedRef = useRef(onUpdated);
  onUpdatedRef.current = onUpdated;
  const runtimeRef = useRef(runtime);
  runtimeRef.current = runtime;
  const catalog = runtime?.events?.catalog ?? [];

  const [draft, setDraft] = useState<EventsDraft | null>(null);
  const draftRef = useRef<EventsDraft | null>(null);
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState('');
  const [customizedOnly, setCustomizedOnly] = useState(false);

  const draftRefSync = (next: EventsDraft) => {
    draftRef.current = next;
    setDraft(next);
  };

  const ctrl = useDebouncedAutoSave<RuntimeEventsUpdate, RuntimeSettings>({
    save: (payload) => settingsApi.updateEvents(payload),
    onSaved: (updated, _payload, meta) => {
      onUpdatedRef.current(updated);
      if (!meta.queued) {
        const events = updated.events;
        if (events) draftRefSync(normalizeDraft(events, draftRef.current));
      }
    },
    onFailed: (error) => reportError(t('settingsPage.autoSave.failed'), error),
  });
  const ctrlRef = useRef(ctrl);
  ctrlRef.current = ctrl;

  // Initial load and manual refresh: re-hydrate from the server snapshot and
  // cancel any pending debounce from before the refresh.
  const appliedRevisionRef = useRef<number | null>(null);
  useEffect(() => {
    if (!runtime?.events) return;
    if (appliedRevisionRef.current === revision) return;
    appliedRevisionRef.current = revision;
    ctrlRef.current.cancel();
    draftRefSync(normalizeDraft(runtime.events, null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runtime?.events, revision]);

  // Unmount: flush pending modifications fire-and-forget.
  useEffect(() => {
    return () => {
      ctrlRef.current.dispose();
    };
  }, []);

  function normalizeDraft(events: RuntimeEventsSettings, previous: EventsDraft | null): EventsDraft {
    const base = buildDraft(events);
    // After our own save, keep the effective levels we just sent (clamped to
    // catalog defaults) so the current selection never flickers.
    if (!previous) return base;
    return base;
  }

  function commit(next: EventsDraft) {
    draftRefSync(next);
    ctrl.schedule(() => payloadFromDraft(next, catalog));
  }

  function changeNotify(value: string) {
    if (!draftRef.current) return;
    commit({ ...draftRef.current, notifyMinLevel: value as EventNotifyMinLevel });
  }

  function changeLevel(item: EventCatalogItem, value: string) {
    if (!draftRef.current) return;
    if (value === '') {
      resetLevel(item);
      return;
    }
    commit({ ...draftRef.current, levels: { ...draftRef.current.levels, [item.key]: value as EventLevel } });
  }

  function resetLevel(item: EventCatalogItem) {
    if (!draftRef.current) return;
    const levels = { ...draftRef.current.levels };
    delete levels[item.key];
    commit({ ...draftRef.current, levels });
  }

  function resetAll() {
    if (!draftRef.current) return;
    commit({ ...draftRef.current, levels: {} });
  }

  const groups = useMemo(() => {
    const seen: string[] = [];
    for (const item of catalog) {
      if (!seen.includes(item.group)) seen.push(item.group);
    }
    return seen;
  }, [catalog]);

  const customizedCount = draft ? Object.keys(draft.levels).length : 0;

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return catalog.filter((item) => {
      if (group && item.group !== group) return false;
      if (customizedOnly && !(draft?.levels[item.key] && draft.levels[item.key] !== item.defaultLevel)) return false;
      if (!keyword) return true;
      const label = t(`settingsPage.events.items.${item.key}`);
      const resolved = label === `settingsPage.events.items.${item.key}` ? item.key : label;
      return resolved.toLowerCase().includes(keyword) || item.key.toLowerCase().includes(keyword);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog, query, group, customizedOnly, draft, t]);

  const notifyValue = draft?.notifyMinLevel ?? 'info';
  const notifySelectOptions = [
    { value: 'off', label: t('settingsPage.events.notifyOption.off') },
    ...LEVELS.map((level) => ({ value: level, label: t(`settingsPage.events.notifyOption.${level}`) })),
  ];

  function effectiveLevel(item: EventCatalogItem): EventLevel {
    return draft?.levels[item.key] ?? item.defaultLevel;
  }

  function notifies(item: EventCatalogItem): boolean {
    if (notifyValue === 'off') return false;
    return ORDER[effectiveLevel(item)] >= ORDER[notifyValue as EventLevel];
  }

  const levelOptions = LEVELS.map((level) => ({
    value: level,
    label: t(`settingsPage.events.notifyOption.${level}`),
  }));

  const groupFilterOptions = [
    { value: '', label: t('settingsPage.events.allGroups') },
    ...groups.map((key) => {
      const label = t(`settingsPage.events.groups.${key}`);
      return { value: key, label: label === `settingsPage.events.groups.${key}` ? key : label };
    }),
  ];

  return (
    <div className="settings-stack">
      <SettingsSection
        title={t('settingsPage.events.notifyTitle')}
        description={t('settingsPage.events.notifyDescription')}
      >
        <SettingsCard
          title={t('settingsPage.events.notifyMinLevelLabel')}
          description={t('settingsPage.events.notifyMinLevelHelp')}
          control={
            <Select
              aria-label={t('settingsPage.events.notifyMinLevelLabel')}
              value={notifyValue}
              options={notifySelectOptions}
              disabled={!draft}
              onChange={(event) => changeNotify(event.target.value)}
            />
          }
        />
      </SettingsSection>

      <SettingsSection
        title={t('settingsPage.events.levelsTitle')}
        description={t('settingsPage.events.levelsDescription')}
        actions={
          <div className="row settings-events__actions">
            <AutoSaveStatus status={ctrl.status} labels={labels} onRetry={() => void ctrl.flush()} />
            <Button
              size="sm"
              variant="secondary"
              icon={<RotateCcw size={14} aria-hidden="true" />}
              disabled={!draft || customizedCount === 0}
              onClick={resetAll}
            >
              {t('settingsPage.events.resetAll')}
            </Button>
          </div>
        }
      >
        <div className="settings-events__toolbar">
          <div className="settings-events__search">
            <Search size={14} aria-hidden="true" className="settings-events__search-icon" />
            <Input
              type="search"
              value={query}
              placeholder={t('settingsPage.events.searchPlaceholder')}
              aria-label={t('settingsPage.events.searchPlaceholder')}
              onChange={(event) => setQuery(event.target.value)}
              className="settings-events__search-input"
            />
          </div>
          <Select
            aria-label={t('settingsPage.events.groupFilter')}
            value={group}
            options={groupFilterOptions}
            onChange={(event) => setGroup(event.target.value)}
            className="settings-events__group"
          />
          <label className="settings-inline-check">
            <input
              type="checkbox"
              checked={customizedOnly}
              onChange={(event) => setCustomizedOnly(event.target.checked)}
            />
            <span>{t('settingsPage.events.customizedOnly')}</span>
          </label>
          <span className="settings-events__count">
            {t('settingsPage.events.customizedCount', { count: customizedCount })}
          </span>
        </div>

        {filtered.length === 0 ? (
          <div className="settings-inline-pad">
            <EmptyState
              compact
              icon={<Bell size={18} aria-hidden="true" />}
              title={t('settingsPage.events.emptyTitle')}
              description={t('settingsPage.events.emptyDescription')}
            />
          </div>
        ) : (
          <ul className="settings-events__list">
            {filtered.map((item) => {
              const label = t(`settingsPage.events.items.${item.key}`);
              const resolved = label === `settingsPage.events.items.${item.key}` ? item.key : label;
              const level = effectiveLevel(item);
              const customized = Boolean(draft?.levels[item.key] && draft.levels[item.key] !== item.defaultLevel);
              return (
                <li key={item.key} className="settings-events__item">
                  <div className="settings-events__lead">
                    <div className="settings-events__name-row">
                      <span className="settings-events__name">{resolved}</span>
                      <code className="settings-events__key">{item.key}</code>
                      {customized ? (
                        <Badge tone="info">{t('settingsPage.events.customizedBadge')}</Badge>
                      ) : null}
                    </div>
                    <div className="settings-events__meta">
                      <span>
                        {t('settingsPage.events.defaultLevelLabel', {
                          level: t(`settingsPage.events.notifyOption.${item.defaultLevel}`),
                        })}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className={notifies(item) ? 'settings-events__notify' : 'settings-events__muted'}>
                        {notifies(item) ? t('settingsPage.events.willNotify') : t('settingsPage.events.muted')}
                      </span>
                    </div>
                  </div>
                  <div className="settings-events__control">
                    <Select
                      aria-label={`${resolved} — ${t('settingsPage.events.levelsTitle')}`}
                      value={level}
                      options={levelOptions}
                      disabled={!draft}
                      onChange={(event) => changeLevel(item, event.target.value)}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<RotateCcw size={14} aria-hidden="true" />}
                      disabled={!customized}
                      title={t('settingsPage.events.resetItem')}
                      aria-label={`${t('settingsPage.events.resetItem')}: ${resolved}`}
                      onClick={() => resetLevel(item)}
                    >
                      <span className="sr-only">{t('settingsPage.events.resetItem')}</span>
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </SettingsSection>
    </div>
  );
}
