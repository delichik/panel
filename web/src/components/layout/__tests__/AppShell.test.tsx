// @vitest-environment jsdom
import { StrictMode, useEffect, useState } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { translate } from '@/i18n';
import { ErrorDialogHost } from '@/components/ui/errorDialog';
import { useSessionStore } from '@/stores/session';
import AppShell from '../AppShell';
import { Page, PageHeader } from '../Page';
import { RoutePageFallback } from '../RoutePageFallback';

const shellMocks = vi.hoisted(() => ({
  runtime: vi.fn(),
  updateLanguage: vi.fn(),
  prefetchShellPages: vi.fn(),
  loadAppearance: vi.fn(),
}));

vi.mock('@/api/settings', () => ({
  settingsApi: { runtime: shellMocks.runtime, updateLanguage: shellMocks.updateLanguage },
}));
vi.mock('@/app/pageLoaders', () => ({ prefetchShellPages: shellMocks.prefetchShellPages }));
vi.mock('@/design/appearance', () => ({
  useAppearance: () => ({ load: shellMocks.loadAppearance }),
}));
vi.mock('../AppearanceFlyout', () => ({ default: () => null }));
vi.mock('../EventNotificationBridge', () => ({ default: () => null }));

function OverviewTestPage() {
  return (
    <Page>
      <PageHeader title="Alpha page" />
      <Link to="/account">Go to account</Link>
    </Page>
  );
}

function LazyAccountPage() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setReady(true), 10);
    return () => window.clearTimeout(timer);
  }, []);
  if (!ready) return <RoutePageFallback />;
  return (
    <Page>
      <PageHeader title="Beta page" />
    </Page>
  );
}

function TestRoutes() {
  return (
    <ErrorDialogHost>
      <MemoryRouter initialEntries={['/overview']}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/overview" element={<OverviewTestPage />} />
            <Route path="/account" element={<LazyAccountPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </ErrorDialogHost>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  // Keep the runtime settings request pending: it only drives locale syncing,
  // and a late resolution would update AppShell outside the test's act scope.
  shellMocks.runtime.mockReturnValue(new Promise(() => undefined));
  shellMocks.prefetchShellPages.mockImplementation(() => undefined);
  shellMocks.loadAppearance.mockResolvedValue(undefined);
  useSessionStore.setState({
    authenticated: true,
    authKind: 'session',
    username: 'admin',
    displayName: 'Administrator',
    token: 'test-token',
    permissions: ['overview.view'],
    roles: [],
    expiresAt: '',
    user: null,
    ready: true,
    setupRequired: false,
  });
});

afterEach(() => {
  act(() => {
    useSessionStore.setState({
      authenticated: false,
      authKind: '',
      username: '',
      displayName: '',
      token: '',
      permissions: [],
      expiresAt: '',
    });
  });
});

describe('AppShell route focus', () => {
  it('leaves focus on the document in StrictMode so the first Tab reaches the skip link', async () => {
    render(
      <StrictMode>
        <TestRoutes />
      </StrictMode>,
    );
    await screen.findByRole('heading', { level: 1, name: 'Alpha page' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(document.activeElement).toBe(document.body);

    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole('link', { name: translate('layout.skipToContent') }),
    );
  });

  it('focuses the new page heading only after a lazy route chunk has committed', async () => {
    const user = userEvent.setup();
    render(
      <StrictMode>
        <TestRoutes />
      </StrictMode>,
    );
    await screen.findByRole('heading', { level: 1, name: 'Alpha page' });

    await user.click(screen.getByRole('link', { name: 'Go to account' }));
    const heading = await screen.findByRole('heading', { level: 1, name: 'Beta page' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });
});
