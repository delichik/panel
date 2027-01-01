// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { ErrorDialogHost } from '@/components/ui/errorDialog';
import { translate } from '@/i18n';
import ServiceTokensSection from './ServiceTokensSection';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  entries: vi.fn(),
  create: vi.fn(),
  revoke: vi.fn(),
}));

vi.mock('@/api/access', () => ({
  gatewayServiceTokensApi: mocks,
}));

function renderSection() {
  return render(
    <ErrorDialogHost>
      <ToastProvider>
        <ServiceTokensSection />
      </ToastProvider>
    </ErrorDialogHost>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.list.mockResolvedValue({ items: [] });
  mocks.entries.mockResolvedValue({ items: [{ domain: 'app.example.test', kind: 'application', label: 'Jackett' }] });
  mocks.create.mockResolvedValue({
    id: 'svc_1',
    note: 'jackett sync',
    domain: 'app.example.test',
    tokenPrefix: 'smk_abcdefgh',
    status: 'active',
    longTerm: true,
    entryAvailable: true,
    createdAt: '2027-01-01T00:00:00Z',
    token: 'smk_secret_value',
  });
  mocks.revoke.mockResolvedValue({ revoked: true });
});

describe('ServiceTokensSection', () => {
  it('creates a long-term token for one protected entrance and shows it once', async () => {
    const user = userEvent.setup();
    renderSection();
    await screen.findByText(translate('account.serviceTokens.empty'));

    await user.click(screen.getByRole('button', { name: translate('account.serviceTokens.create') }));
    await user.type(screen.getByLabelText(translate('account.serviceTokens.note')), 'jackett sync');
    await user.click(screen.getByRole('button', { name: translate('common.create') }));

    await waitFor(() => {
      expect(mocks.create).toHaveBeenCalledWith({
        note: 'jackett sync',
        domain: 'app.example.test',
        longTerm: true,
      });
    });
    expect(await screen.findByDisplayValue('smk_secret_value')).toBeTruthy();
    expect(screen.getByText(translate('account.serviceTokens.headerHint'))).toBeTruthy();
  });

  it('creates a temporary token with seconds and revokes without revealing it again', async () => {
    const user = userEvent.setup();
    mocks.create.mockResolvedValueOnce({
      id: 'svc_2',
      note: '',
      domain: 'app.example.test',
      tokenPrefix: 'smk_zyxwvuts',
      status: 'active',
      longTerm: false,
      entryAvailable: true,
      expiresAt: '2027-01-02T00:00:00Z',
      createdAt: '2027-01-01T00:00:00Z',
      token: 'smk_temporary_value',
    });
    mocks.list.mockResolvedValue({
      items: [{
        id: 'svc_1', note: 'jackett sync', domain: 'app.example.test', tokenPrefix: 'smk_abcdefgh',
        status: 'active', longTerm: true, entryAvailable: true, createdAt: '2027-01-01T00:00:00Z',
      }],
    });
    renderSection();
    await screen.findByText('jackett sync');

    await user.click(screen.getByRole('button', { name: translate('account.serviceTokens.revoke') }));
    const revokeButtons = await screen.findAllByRole('button', { name: translate('account.serviceTokens.revoke') });
    await user.click(revokeButtons[revokeButtons.length - 1]);
    await waitFor(() => expect(mocks.revoke).toHaveBeenCalledWith('svc_1'));

    await user.click(screen.getByRole('button', { name: translate('account.serviceTokens.create') }));
    await user.click(screen.getByRole('radio', { name: translate('account.serviceTokens.typeTemporary') }));
    await user.click(screen.getByRole('button', { name: translate('common.create') }));
    await waitFor(() => {
      expect(mocks.create).toHaveBeenCalledWith({
        note: '',
        domain: 'app.example.test',
        longTerm: false,
        expiresInSeconds: 1440 * 60,
      });
    });
  });
});
