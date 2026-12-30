// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { ErrorDialogHost } from '@/components/ui/errorDialog';
import { translate } from '@/i18n';
import type { ConfigRecord, GatewayAuthStatus } from '@/types/facilityApps';
import { GatewayAuthSection } from './GatewayAuthSection';

const mocks = vi.hoisted(() => ({
  getGatewayAuthStatus: vi.fn(),
  invalidateGatewayAuth: vi.fn(),
}));

vi.mock('@/api/facilityApps', () => ({
  reverseProxyFacilityApi: {
    getGatewayAuthStatus: mocks.getGatewayAuthStatus,
    invalidateGatewayAuth: mocks.invalidateGatewayAuth,
  },
}));

function renderSection(props: Partial<Parameters<typeof GatewayAuthSection>[0]> = {}) {
  const onChange = vi.fn();
  const onInvalidated = vi.fn();
  const utils = render(
    <ErrorDialogHost>
      <ToastProvider>
        <GatewayAuthSection
          value={{}}
          onChange={onChange}
          effectiveHttps
          onInvalidated={onInvalidated}
          {...props}
        />
      </ToastProvider>
    </ErrorDialogHost>,
  );
  return { ...utils, onChange, onInvalidated };
}

const shopStatus: GatewayAuthStatus = {
  domain: 'shop.example.test',
  authEnabled: true,
  authVer: 2,
  strictOffline: false,
  nodes: [
    { serverId: 'srv-1', serverName: 'edge-1', status: 'active', appliedAuthVer: 2 },
    { serverId: 'srv-2', serverName: 'edge-2', status: 'syncing', appliedAuthVer: 1 },
    { serverId: 'srv-3', serverName: 'edge-3', status: 'incompatible', detail: 'Agent lacks gateway-auth.' },
    { serverId: 'srv-4', serverName: 'edge-4', status: 'offline', detail: 'Agent is not connected.' },
    { serverId: 'srv-5', serverName: 'edge-5', status: 'failed', detail: 'Policy apply failed.' },
  ],
};

const updatedRecord: ConfigRecord = {
  recordId: 'shop.example.test',
  kind: 'facility_domain',
  version: 9,
  domain: {
    domain: 'shop.example.test',
    originServerIds: ['srv-1'],
    anyAccess: { enabled: false },
    paths: [],
    authEnabled: true,
    authVer: 3,
    authStrictOffline: false,
  },
  updatedAt: '2026-12-29T00:00:00Z',
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('GatewayAuthSection', () => {
  it('disables the switch and explains why when HTTPS is not effective', () => {
    renderSection({ effectiveHttps: false });
    const toggle = screen.getByRole('switch', { name: translate('gatewayAuth.enabled') });
    expect(toggle).toBeDisabled();
    expect(screen.getByText(translate('gatewayAuth.httpsRequired'))).toBeInTheDocument();
  });

  it('reports switch and offline-policy changes, defaulting to the 5-minute grace option', async () => {
    const user = userEvent.setup();
    const { onChange } = renderSection({
      value: { authEnabled: true, authVer: 2, authStrictOffline: false },
    });

    expect(
      screen.getByRole('radio', { name: new RegExp(translate('gatewayAuth.offline.grace')) }),
    ).toBeChecked();
    expect(
      screen.getByRole('radio', { name: new RegExp(translate('gatewayAuth.offline.strict')) }),
    ).not.toBeChecked();

    await user.click(
      screen.getByRole('radio', { name: new RegExp(translate('gatewayAuth.offline.strict')) }),
    );
    expect(onChange).toHaveBeenCalledWith({ authStrictOffline: true });

    await user.click(screen.getByRole('switch', { name: translate('gatewayAuth.enabled') }));
    expect(onChange).toHaveBeenCalledWith({ authEnabled: false });
  });

  it('requires a saved domain before invalidating or loading node status', () => {
    const { onChange } = renderSection({ value: { authEnabled: true } });
    expect(screen.getByText(translate('gatewayAuth.saveDomainFirst'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: translate('gatewayAuth.invalidate') })).not.toBeInTheDocument();
    expect(mocks.getGatewayAuthStatus).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('lists node statuses, confirms forced invalidation, then refreshes the rolled-out version', async () => {
    const user = userEvent.setup();
    const refreshed: GatewayAuthStatus = {
      ...shopStatus,
      authVer: 3,
      nodes: [
        { serverId: 'srv-1', serverName: 'edge-1', status: 'syncing', appliedAuthVer: 2 },
        ...shopStatus.nodes.slice(1),
      ],
    };
    mocks.getGatewayAuthStatus.mockResolvedValueOnce(shopStatus).mockResolvedValue(refreshed);
    mocks.invalidateGatewayAuth.mockResolvedValue(updatedRecord);

    const { onInvalidated } = renderSection({
      value: { authEnabled: true, authVer: 2, authStrictOffline: false },
      savedDomain: 'shop.example.test',
    });

    expect(await screen.findByText(/Auth version v2/)).toBeInTheDocument();
    expect(await screen.findByText('edge-1')).toBeInTheDocument();
    expect(screen.getByText(translate('gatewayAuth.node.active'))).toBeInTheDocument();
    expect(screen.getByText(translate('gatewayAuth.node.syncing'))).toBeInTheDocument();
    expect(screen.getByText(translate('gatewayAuth.node.incompatible'))).toBeInTheDocument();
    expect(screen.getByText(translate('gatewayAuth.node.offline'))).toBeInTheDocument();
    expect(screen.getByText(translate('gatewayAuth.node.failed'))).toBeInTheDocument();
    expect(
      screen.getByText(translate('gatewayAuth.node.lagging', { applied: '1', current: '2' })),
    ).toBeInTheDocument();
    expect(screen.getByText('Agent lacks gateway-auth.')).toBeInTheDocument();
    expect(mocks.getGatewayAuthStatus).toHaveBeenCalledWith('shop.example.test');

    await user.click(screen.getByRole('button', { name: translate('gatewayAuth.invalidate') }));
    const dialog = await screen.findByRole('dialog', {
      name: translate('gatewayAuth.invalidateConfirmTitle'),
    });
    expect(
      within(dialog).getByText(
        translate('gatewayAuth.invalidateConfirmDescription', { domain: 'shop.example.test' }),
      ),
    ).toBeInTheDocument();
    expect(mocks.invalidateGatewayAuth).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: translate('gatewayAuth.invalidate') }));

    await waitFor(() => {
      expect(mocks.invalidateGatewayAuth).toHaveBeenCalledWith('shop.example.test');
    });
    expect(onInvalidated).toHaveBeenCalledWith(updatedRecord);
    await waitFor(() => {
      expect(mocks.getGatewayAuthStatus).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByText(/Auth version v3/)).toBeInTheDocument();
    expect(
      screen.getByText(translate('gatewayAuth.node.lagging', { applied: '2', current: '3' })),
    ).toBeInTheDocument();
  });

  it('shows an inline retryable error when gateway status cannot be loaded', async () => {
    const user = userEvent.setup();
    mocks.getGatewayAuthStatus.mockRejectedValueOnce(new Error('status unavailable')).mockResolvedValue(shopStatus);

    renderSection({ savedDomain: 'shop.example.test' });

    expect(await screen.findByText(translate('gatewayAuth.statusLoadFailed'))).toBeInTheDocument();
    expect(screen.getByText('status unavailable')).toBeInTheDocument();

    const retry = screen.getByRole('button', { name: translate('common.retry') });
    await user.click(retry);
    expect(await screen.findByText(/Auth version v2/)).toBeInTheDocument();
  });
});
