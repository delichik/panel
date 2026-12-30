// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { ErrorDialogHost } from '@/components/ui/errorDialog';
import { translate } from '@/i18n';
import type { ConfigRecord, FacilityRouteDomain, GatewayAuthStatus, ReverseProxyConfig } from '@/types/facilityApps';
import type { ServerDto } from '@/types/servers';
import { RecordEditor } from './ReverseProxyRecordEditor';

const mocks = vi.hoisted(() => ({
  getConfigRecord: vi.fn(),
  discardEdit: vi.fn(),
  beginEdit: vi.fn(),
  patchEdit: vi.fn(),
  previewEdit: vi.fn(),
  commitEdit: vi.fn(),
  applyConfigRecord: vi.fn(),
  putEditAsset: vi.fn(),
  deleteEditAsset: vi.fn(),
  downloadStaticAsset: vi.fn(),
  getGatewayAuthStatus: vi.fn(),
  invalidateGatewayAuth: vi.fn(),
}));

vi.mock('@/api/facilityApps', () => ({ reverseProxyFacilityApi: mocks }));

const now = '2026-12-29T00:00:00.000Z';

function savedDomain(authVer = 2): FacilityRouteDomain {
  return {
    domain: 'shop.example.test',
    version: 3,
    originServerIds: ['srv-1'],
    anyAccess: { enabled: false, strategy: 'round_robin', relayServerIds: [], originNoServe: false },
    paths: [{ path: '/', ruleType: 'static', sourceType: 'uploaded_file', assetName: 'index' }],
    httpsEnabled: true,
    http2Enabled: true,
    http3Enabled: false,
    httpPortMode: '',
    clientMaxBodySize: '',
    customServerDirectives: [],
    authEnabled: true,
    authVer,
    authStrictOffline: false,
  };
}

function record(version: number, authVer = 2): ConfigRecord {
  return {
    recordId: 'shop.example.test',
    kind: 'facility_domain',
    version,
    domain: { ...savedDomain(authVer), version },
    staticAssets: [
      {
        name: 'index',
        kind: 'uploaded_file',
        contentMode: 'text',
        filename: 'index.html',
        size: 10,
        sha256: 'sha-index',
        createdAt: now,
        updatedAt: now,
      },
    ],
    updatedAt: now,
  };
}

const config = {
  id: 'reverse_proxy',
  version: 8,
  deploymentServers: ['srv-1', 'srv-2'],
  domains: [],
  staticAssets: [],
  routeSummaries: [
    {
      domain: 'shop.example.test',
      path: '/',
      source: 'static_asset',
      serverIds: ['srv-1'],
      httpsStatus: 'domain_certificate',
      httpsEnabled: true,
      effectiveHttps: true,
      certificateName: 'shop.example.test',
    },
  ],
  applicationRoutes: [],
  updatedAt: now,
  routes: 1,
  enabledServers: ['srv-1'],
} as unknown as ReverseProxyConfig;

const servers = [
  { id: 'srv-1', name: 'edge-1', host: '10.0.0.1', reachable: true },
  { id: 'srv-2', name: 'edge-2', host: '10.0.0.2', reachable: true },
] as ServerDto[];

function status(authVer: number, nodeStatus: string): GatewayAuthStatus {
  return {
    domain: 'shop.example.test',
    authEnabled: true,
    authVer,
    strictOffline: false,
    nodes: [
      {
        serverId: 'srv-1',
        serverName: 'edge-1',
        status: nodeStatus,
        appliedAuthVer: nodeStatus === 'active' ? authVer : authVer - 1,
      },
    ],
  };
}

function renderEditor(onSaved = vi.fn(), onClose = vi.fn()) {
  const utils = render(
    <MemoryRouter>
      <ErrorDialogHost>
        <ToastProvider>
          <RecordEditor
            recordId="shop.example.test"
            config={config}
            servers={servers}
            onClose={onClose}
            onSaved={onSaved}
          />
        </ToastProvider>
      </ErrorDialogHost>
    </MemoryRouter>,
  );
  return { ...utils, onSaved, onClose };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getConfigRecord.mockResolvedValue(record(3, 2));
  mocks.discardEdit.mockResolvedValue(undefined);
  mocks.getGatewayAuthStatus.mockResolvedValueOnce(status(2, 'active')).mockResolvedValue(status(3, 'syncing'));
  const invalidated = record(4, 3);
  mocks.invalidateGatewayAuth.mockResolvedValue(invalidated);
  mocks.beginEdit.mockImplementation(async (input: { recordId: string; draft: FacilityRouteDomain }) => ({
    id: 'fedit-1',
    recordId: input.recordId,
    state: 'active',
    baseResourceVersion: { value: '3', updatedAt: now },
    draft: input.draft,
    revision: 1,
    assets: [],
    idleExpiresAt: now,
    absoluteExpiresAt: now,
    createdAt: now,
    updatedAt: now,
  }));
  mocks.previewEdit.mockResolvedValue({
    revision: 1,
    diagnostics: [],
    token: { value: 'preview-1', action: 'facility.reverse_proxy.commit', subjectVersion: '3' },
    expiresAt: now,
  });
  mocks.commitEdit.mockResolvedValue({
    record: record(5, 3),
    config,
    resourceVersion: { value: '5', updatedAt: now },
    applyRequested: false,
    applyNeeded: false,
    diagnostics: [],
  });
});

describe('ReverseProxyRecordEditor platform access authentication', () => {
  it('renders saved auth policy, confirms forced invalidation, and saves the bumped auth fields', async () => {
    const user = userEvent.setup();
    const { onSaved } = renderEditor();

    const toggle = await screen.findByRole('switch', { name: translate('gatewayAuth.enabled') });
    expect(toggle).toBeChecked();
    expect(toggle).toBeEnabled();
    expect(
      await screen.findByRole('radio', { name: new RegExp(translate('gatewayAuth.offline.grace')) }),
    ).toBeChecked();

    expect(await screen.findByText(translate('gatewayAuth.node.active'))).toBeInTheDocument();
    expect(mocks.getGatewayAuthStatus).toHaveBeenCalledWith('shop.example.test');

    await user.click(screen.getByRole('button', { name: translate('gatewayAuth.invalidate') }));
    const confirm = await screen.findByRole('dialog', {
      name: translate('gatewayAuth.invalidateConfirmTitle'),
    });
    await user.click(within(confirm).getByRole('button', { name: translate('gatewayAuth.invalidate') }));

    await waitFor(() => {
      expect(mocks.invalidateGatewayAuth).toHaveBeenCalledWith('shop.example.test');
    });
    expect(await screen.findByText(translate('gatewayAuth.node.syncing'))).toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: new RegExp(translate('gatewayAuth.offline.strict')) }));
    const saveButtons = screen.getAllByRole('button', { name: translate('applicationsPage.facilityRecordSave') });
    expect(saveButtons[0]).toBeEnabled();
    await user.click(saveButtons[0]!);

    await waitFor(() => {
      expect(mocks.beginEdit).toHaveBeenCalledWith(
        expect.objectContaining({
          recordId: 'shop.example.test',
          draft: expect.objectContaining({
            authEnabled: true,
            authVer: 3,
            authStrictOffline: true,
          }),
        }),
      );
    });
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalled();
    });
  });
});
