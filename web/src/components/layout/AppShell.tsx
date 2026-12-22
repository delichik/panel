import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  ChevronDown,
  Languages,
  LogOut,
  Menu as MenuIcon,
  PanelLeftClose,
  PanelLeftOpen,
  TriangleAlert,
  UserCircle,
} from '@/icons';
import { Button, Drawer, Menu, Spinner, useErrorDialog } from '@/components/ui';
import { getModalContainer } from '@/components/ui/modal';
import { useContentWheelForward } from '@/composables/useContentWheelForward';
import { useI18n, setLocale } from '@/i18n';
import { useAppearance } from '@/design/appearance';
import { settingsApi } from '@/api/settings';
import { useSessionStore } from '@/stores/session';
import { formatCountdown, remainingSeconds } from '@/utils/datetime';
import { focusWithoutScroll } from '@/utils/focus';
import { prefetchShellPages } from '@/app/pageLoaders';
import { activeNavKey } from './navModel';
import { pageKeyForPath } from './routeMeta';
import AppearanceFlyout from './AppearanceFlyout';
import BrandMark from './BrandMark';
import EventNotificationBridge from './EventNotificationBridge';
import NavList from './NavList';
import './shell.css';

function supportedLocale(value: string): 'zh-CN' | 'en' {
  return value === 'zh-CN' ? 'zh-CN' : 'en';
}

/**
 * Seamark console shell, rebuilt on the Seamark v1.1 design (SM-02).
 *
 * One solid global header row (52px) across the top carries the brand and the
 * global utilities (temporary credential, appearance, language, account).
 * Below it a 174px navigation pane (62px compact) sits beside the page region
 * on a solid surface. The page region owns the remaining viewport and pages
 * scroll internally; narrow screens move navigation into a left Drawer with
 * Esc, focus return and a reachable menu trigger.
 *
 * The old WinUI 3 shell (320/48px rail, selected short vertical bar, Mica
 * glass) is superseded by the v1.1 visual baseline. Routing, permissions,
 * language switching, logout and the temporary-credential countdown keep
 * their existing behaviour.
 */
export default function AppShell() {
  const location = useLocation();
  const navigate = useNavigate();
  const session = useSessionStore();
  const { t, locale } = useI18n();
  const notifyError = useErrorDialog();
  const { load: loadAppearance } = useAppearance();

  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem('panel.nav.collapsed') === 'true';
    } catch {
      return false;
    }
  });
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [languageSaving, setLanguageSaving] = useState(false);
  const languageRequestId = useRef(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const shellRef = useRef<HTMLDivElement | null>(null);
  const mainContent = useRef<HTMLElement | null>(null);
  useContentWheelForward(shellRef);

  const isTempCredential = session.authKind === 'credential';
  const activeKey = activeNavKey(location.pathname);
  const pageKey = pageKeyForPath(location.pathname);
  const routeKey = `${location.pathname}${location.search}`;
  const accountName = session.displayName.trim() || session.username.trim() || t('layout.account');

  const shellNavStyle = useMemo(
    () =>
      ({
        '--shell-nav': collapsed
          ? 'var(--panel-nav-width-compact, 62px)'
          : 'var(--panel-nav-width, 174px)',
      }) as CSSProperties,
    [collapsed],
  );

  useEffect(() => {
    try {
      localStorage.setItem('panel.nav.collapsed', String(collapsed));
    } catch {
      // Storage may be unavailable; collapsing still works for this session.
    }
  }, [collapsed]);

  useEffect(() => {
    prefetchShellPages();
    void loadAppearance();
    const requestId = languageRequestId.current;
    let cancelled = false;
    settingsApi
      .runtime()
      .then((settings) => {
        if (!cancelled && requestId === languageRequestId.current) setLocale(supportedLocale(settings.language));
      })
      .catch(() => {
        // Keep the locally stored locale when runtime settings are temporarily
        // unavailable; the next explicit switch retries persistence.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!isTempCredential) return undefined;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isTempCredential]);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia('(min-width: 1024px)');
    const handleChange = (event: MediaQueryListEvent) => {
      if (event.matches) setDrawerOpen(false);
    };
    query.addEventListener('change', handleChange);
    return () => query.removeEventListener('change', handleChange);
  }, []);

  useEffect(() => {
    let cleanupGuard: (() => void) | null = null;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) {
        return;
      }
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          Boolean(target.closest('.cm-editor')))
      ) {
        return;
      }
      const modalContainer = getModalContainer();
      const scope =
        modalContainer instanceof HTMLDialogElement ? modalContainer : mainContent.current;
      if (!scope) return;
      const inputs = scope.querySelectorAll<HTMLInputElement>('input.ui-search__control:not(:disabled)');
      const candidate = Array.from(inputs).find((input) => input.getClientRects().length > 0) ?? inputs[0];
      if (!candidate) return;
      event.preventDefault();
      cleanupGuard?.();
      const suppressSlash = (inputEvent: InputEvent) => {
        if (inputEvent.data === '/') {
          inputEvent.preventDefault();
        }
        cleanupGuard?.();
      };
      candidate.addEventListener('beforeinput', suppressSlash);
      const timer = window.setTimeout(() => cleanupGuard?.(), 50);
      cleanupGuard = () => {
        candidate.removeEventListener('beforeinput', suppressSlash);
        window.clearTimeout(timer);
        cleanupGuard = null;
      };
      window.requestAnimationFrame(() => {
        candidate.focus();
        candidate.select();
      });
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      cleanupGuard?.();
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, []);

  // Move focus to the new page heading (or the content region) after client-side
  // navigation, deferred so the drawer's focus restore and the page commit win.
  const firstPageKey = useRef(true);
  const routeFocusTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (firstPageKey.current) {
      firstPageKey.current = false;
      return undefined;
    }
    window.clearTimeout(routeFocusTimer.current);
    routeFocusTimer.current = window.setTimeout(() => {
      const heading = mainContent.current?.querySelector<HTMLElement>('h1');
      focusWithoutScroll(heading ?? mainContent.current);
    }, 0);
    return () => window.clearTimeout(routeFocusTimer.current);
  }, [pageKey]);

  const firstRouteKey = useRef(true);
  useEffect(() => {
    if (firstRouteKey.current) {
      firstRouteKey.current = false;
      return;
    }
    setDrawerOpen(false);
  }, [routeKey]);

  const tempActingUser = (() => {
    const display = session.displayName.trim();
    const username = session.username.trim();
    if (display && username && display !== username) return `${display} (${username})`;
    return display || username || '—';
  })();
  const tempRemainingSeconds = remainingSeconds(session.expiresAt, nowMs);
  const tempRemainingLabel =
    tempRemainingSeconds > 0
      ? t('layout.tempCredential.remaining', { time: formatCountdown(tempRemainingSeconds) })
      : t('account.credentials.statusValue.expired');
  const tempBanner = t('layout.tempCredential.banner', {
    user: tempActingUser,
    remaining: tempRemainingLabel,
  });

  async function toggleLanguage() {
    if (languageSaving) return;
    const requestId = ++languageRequestId.current;
    const previous = locale;
    const next = previous === 'zh-CN' ? 'en' : 'zh-CN';
    setLanguageSaving(true);
    setLocale(next);
    try {
      const settings = await settingsApi.updateLanguage(next);
      if (requestId === languageRequestId.current) setLocale(supportedLocale(settings.language));
    } catch (error) {
      if (requestId === languageRequestId.current) {
        setLocale(previous);
        notifyError(t('layout.language.saveFailed'), error);
      }
    } finally {
      if (requestId === languageRequestId.current) setLanguageSaving(false);
    }
  }

  async function signOut() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await session.logout();
      navigate('/login');
    } catch (error) {
      notifyError(t('v3.common.errorTitle'), error);
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <>
      <div ref={shellRef} className="shell" style={shellNavStyle}>
        <a href="#main-content" className="shell-skip">
          {t('layout.skipToContent')}
        </a>
        {signingOut ? (
          <div className="shell-loading" role="status" aria-live="assertive">
            <Spinner size="md" decorative />
            <span>{t('layout.signingOut')}</span>
          </div>
        ) : null}
        <EventNotificationBridge />

        <header className="shell-header">
          <div className="shell-header__start">
            <Button
              className="shell-menu-btn"
              variant="ghost"
              size="sm"
              icon={<MenuIcon size={18} aria-hidden="true" />}
              aria-label={t('layout.nav.open')}
              aria-haspopup="dialog"
              aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen(true)}
            />
            <Button
              className="shell-collapse-btn"
              variant="ghost"
              size="sm"
              icon={collapsed ? <PanelLeftOpen size={18} aria-hidden="true" /> : <PanelLeftClose size={18} aria-hidden="true" />}
              aria-label={t('layout.nav.collapse')}
              aria-expanded={collapsed ? 'false' : 'true'}
              aria-controls="app-navigation"
              onClick={() => setCollapsed((value) => !value)}
            />
            <span className="shell-brand">
              <BrandMark className="shell-brand__logo" size={30} />
              <span className="shell-brand__name">{t('app.name')}</span>
            </span>
          </div>
          <div className="shell-header__end">
            {isTempCredential ? (
              <button
                type="button"
                className="shell-temp"
                title={tempBanner}
                aria-label={tempBanner}
                onClick={() => navigate('/account')}
              >
                <TriangleAlert size={14} aria-hidden="true" />
                <span className="shell-temp__text">{tempBanner}</span>
              </button>
            ) : null}
            <AppearanceFlyout />
            <Button
              variant="ghost"
              size="sm"
              icon={<Languages size={16} aria-hidden="true" />}
              loading={languageSaving}
              aria-label={languageSaving ? t('layout.language.saving') : t('layout.language')}
              title={t('layout.language')}
              onClick={() => void toggleLanguage()}
            />
            <Menu
              align="end"
              ariaLabel={t('layout.account')}
              trigger={
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<UserCircle size={16} aria-hidden="true" />}
                  iconAfter={<ChevronDown size={14} aria-hidden="true" />}
                  aria-label={t('layout.account')}
                >
                  <span className="shell-account__name">{accountName}</span>
                </Button>
              }
              items={[
                {
                  label: t('routes.account.title'),
                  icon: <UserCircle size={16} aria-hidden="true" />,
                  onSelect: () => navigate('/account'),
                },
                {
                  label: t('layout.logout'),
                  icon: <LogOut size={16} aria-hidden="true" />,
                  onSelect: () => void signOut(),
                  separatorBefore: true,
                },
              ]}
            />
          </div>
        </header>

        <aside className="shell-aside">
          <div className="shell-aside__scroll">
            <NavList id="app-navigation" activeKey={activeKey} collapsed={collapsed} label={t('layout.main')} />
          </div>
        </aside>

        <main id="main-content" ref={mainContent} tabIndex={-1} className="shell-main">
          <div key={pageKey} className="shell-page">
            <Outlet />
          </div>
        </main>
      </div>

      <Drawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        title={t('app.name')}
        side="left"
        width={300}
        closeLabel={t('ui.close')}
        className="shell-drawer"
        panelClassName="shell-drawer__panel"
      >
        <NavList activeKey={activeKey} label={t('layout.main')} onNavigate={() => setDrawerOpen(false)} />
      </Drawer>
    </>
  );
}
