// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { ErrorDialogHost } from '@/components/ui/errorDialog';
import { translate } from '@/i18n';
import type { ReverseProxyRule } from '@/types/applications';
import type { GatewayAuthStatus, RouteSummary } from '@/types/facilityApps';
import { ProxyRuleDialog } from './applicationEditorDialogs';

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

const savedRule: ReverseProxyRule = {
  domain: 'shop.example.test',
  targetPort: 8080,
  originServerIds: [],
  anyAccess: { enabled: false, strategy: 'round_robin' },
  paths: [{ path: '/' }],
  httpsEnabled: true,
  http2Enabled: true,
  http3Enabled: false,
  httpPortMode: '',
  clientMaxBodySize: '',
  customServerDirectives: [],
  authEnabled: true,
  authVer: 2,
  authStrictOffline: false,
};

const status: GatewayAuthStatus = {
  domain: 'shop.example.test',
  authEnabled: true,
  authVer: 2,
  strictOffline: false,
  nodes: [{ serverId: 'srv-1', serverName: 'edge-1', status: 'active', appliedAuthVer: 2 }],
};

const routeSummaries = [
  {
    domain: 'shop.example.test',
    path: '/',
    source: 'application',
    serverIds: ['srv-1'],
    httpsStatus: 'domain_certificate',
    effectiveHttps: true,
  },
] as RouteSummary[];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getGatewayAuthStatus.mockResolvedValue(status);
});

describe('ProxyRuleDialog platform access authentication', () => {
  it('prefills saved auth fields and saves the chosen offline policy with the rule', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const onClose = vi.fn();
    render(
      <MemoryRouter>
        <ErrorDialogHost>
          <ToastProvider>
            <ProxyRuleDialog
              open
              onClose={onClose}
              rule={savedRule}
              serverOptions={[{ id: 'srv-1', name: 'edge-1' }]}
              originCandidates={[]}
              gatewayServerIds={['srv-1']}
              gatewayError=""
              persistedDomains={['shop.example.test']}
              routeSummaries={routeSummaries}
              onSave={onSave}
            />
          </ToastProvider>
        </ErrorDialogHost>
      </MemoryRouter>,
    );

    expect(screen.getByRole('switch', { name: translate('gatewayAuth.enabled') })).toBeChecked();
    expect(
      screen.getByRole('radio', { name: new RegExp(translate('gatewayAuth.offline.grace')) }),
    ).toBeChecked();
    expect(await screen.findByText(translate('gatewayAuth.node.active'))).toBeInTheDocument();
    expect(mocks.getGatewayAuthStatus).toHaveBeenCalledWith('shop.example.test');

    await user.click(screen.getByRole('radio', { name: new RegExp(translate('gatewayAuth.offline.strict')) }));
    await user.click(screen.getByRole('button', { name: translate('v3.common.save') }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        domain: 'shop.example.test',
        authEnabled: true,
        authVer: 2,
        authStrictOffline: true,
      }),
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it('claims the saved domain: changing the domain disables status and forced invalidation', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <ErrorDialogHost>
          <ToastProvider>
            <ProxyRuleDialog
              open
              onClose={vi.fn()}
              rule={savedRule}
              serverOptions={[{ id: 'srv-1', name: 'edge-1' }]}
              originCandidates={[]}
              gatewayServerIds={['srv-1']}
              gatewayError=""
              persistedDomains={['shop.example.test']}
              routeSummaries={routeSummaries}
              onSave={vi.fn()}
            />
          </ToastProvider>
        </ErrorDialogHost>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('button', { name: translate('gatewayAuth.invalidate') })).toBeInTheDocument();
    const domainInput = screen.getByLabelText(new RegExp(translate('appsUi.proxy.domain')));
    await user.clear(domainInput);
    await user.type(domainInput, 'new-shop.example.test');

    expect(screen.getByText(translate('gatewayAuth.saveDomainFirst'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: translate('gatewayAuth.invalidate') })).not.toBeInTheDocument();
  });
});
