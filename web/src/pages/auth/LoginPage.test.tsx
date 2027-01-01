// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorDialogHost } from '@/components/ui/errorDialog';
import { translate } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import LoginPage from './LoginPage';

const spies = vi.hoisted(() => ({
  assign: vi.fn(),
  publicBranding: vi.fn(),
}));

vi.mock('@/api/settings', () => ({
  settingsApi: { publicBranding: spies.publicBranding },
}));

vi.mock('./loginRedirect', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./loginRedirect')>();
  return {
    ...actual,
    // Drive the real decision logic but capture the full-page assign target.
    redirectAfterLogin: (target: string, navigate: (to: string) => unknown) =>
      actual.redirectAfterLogin(target, navigate, spies.assign),
  };
});

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

function renderLogin(entry: string) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <ErrorDialogHost>
        <LoginPage />
        <LocationProbe />
      </ErrorDialogHost>
    </MemoryRouter>,
  );
}

async function renderLoginWithBranding(entry: string) {
  const utils = renderLogin(entry);
  // Let the async public-branding request settle inside act.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return utils;
}

const gatewayTarget = '/api/v1/gateway-auth/authorize?tx_id=tx-123';
const gatewayEntry = `/login?redirect=${encodeURIComponent(gatewayTarget)}`;

beforeEach(() => {
  vi.clearAllMocks();
  spies.publicBranding.mockResolvedValue({ loginTitle: '', loginSubtitle: '' });
  useSessionStore.setState({
    authenticated: false,
    authKind: '',
    mustChangePassword: false,
    username: '',
    token: '',
    permissions: [],
    signIn: vi.fn(async () => {
      useSessionStore.setState({ authenticated: true, authKind: 'session', username: 'admin', token: 'session-token' });
    }),
    signInWithCredential: vi.fn(async () => {
      useSessionStore.setState({ authenticated: true, authKind: 'credential', username: 'admin', token: 'pac-token' });
    }),
  });
});

describe('LoginPage gateway authorize redirect', () => {
  it('uses a full-page navigation to the gateway authorize URL after password sign-in', async () => {
    const user = userEvent.setup();
    await renderLoginWithBranding(gatewayEntry);

    await user.type(screen.getByLabelText(translate('auth.username')), 'admin');
    await user.type(screen.getByLabelText(translate('auth.password')), 'secret-pass');
    await user.click(screen.getByRole('button', { name: translate('auth.signIn') }));

    await waitFor(() => {
      expect(spies.assign).toHaveBeenCalledWith(gatewayTarget);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(spies.assign).toHaveBeenCalledTimes(1);
    // React Router did not navigate to the API path internally.
    expect(screen.getByTestId('location').textContent).toBe(gatewayEntry);
  });

  it('does not send a temporary credential into the gateway authorize loop', async () => {
    const user = userEvent.setup();
    await renderLoginWithBranding(gatewayEntry);

    await user.click(screen.getByRole('button', { name: translate('auth.loginMode.credential') }));
    await user.type(screen.getByLabelText(translate('auth.credential')), 'cred-token');
    await user.click(screen.getByRole('button', { name: translate('auth.signIn') }));

    expect(await screen.findByText(translate('auth.gatewayRequiresPassword'))).toBeTruthy();
    expect(spies.assign).not.toHaveBeenCalled();
    expect(screen.getByTestId('location').textContent).toBe(gatewayEntry);
    expect(screen.getByLabelText(translate('auth.username'))).toBeTruthy();
  });

  it('keeps in-app navigation for ordinary redirect targets', async () => {
    const user = userEvent.setup();
    await renderLoginWithBranding('/login?redirect=%2Fapplications%2Fapps');

    await user.type(screen.getByLabelText(translate('auth.username')), 'admin');
    await user.type(screen.getByLabelText(translate('auth.password')), 'secret-pass');
    await user.click(screen.getByRole('button', { name: translate('auth.signIn') }));

    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toBe('/applications/apps');
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(spies.assign).not.toHaveBeenCalled();
  });
});
