// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerDto } from '@/types/servers';
import SshAccessTab from './SshAccessTab';

const mocks = vi.hoisted(() => ({
  servers: {
    sshAccessSessions: vi.fn(),
    sshAccessAttempts: vi.fn(),
  },
}));

vi.mock('@/api/servers', () => ({ serversApi: mocks.servers }));

const server = { id: 'srv-1', name: 'Node' } as unknown as ServerDto;
const UNKNOWN_COVERAGE = 'Agent has not reported SSH sessions yet; it may not support this feature.';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.servers.sshAccessAttempts.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20, coverage: { state: 'live' } });
});

describe('SshAccessTab – load failure states', () => {
  it('does not render the empty state or the unsupported hint when loading fails', async () => {
    mocks.servers.sshAccessSessions.mockRejectedValue(new Error('mock offline'));
    render(<SshAccessTab server={server} active />);
    expect(await screen.findByText('Failed to load SSH access records.')).toBeInTheDocument();
    expect(screen.queryByText('No SSH access records')).not.toBeInTheDocument();
    expect(screen.queryByText(UNKNOWN_COVERAGE)).not.toBeInTheDocument();
  });

  it('shows the empty state and coverage once data loads', async () => {
    mocks.servers.sshAccessSessions.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20, coverage: { state: 'live' } });
    render(<SshAccessTab server={server} active />);
    expect(await screen.findByText('No SSH access records')).toBeInTheDocument();
    expect(screen.getByText('Agent reporting')).toBeInTheDocument();
  });
});