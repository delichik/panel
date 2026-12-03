// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ContainerFileBrowser from './ContainerFileBrowser.vue';
import { errorDialogKey } from '@/components/ui/errorDialog';
import { applicationsApi } from '@/api/applications';
import * as downloadApi from '@/api/download';

vi.mock('@/api/applications', () => ({
  applicationsApi: {
    listContainerFiles: vi.fn(),
    previewContainerFile: vi.fn(),
    downloadContainerFile: vi.fn(),
  },
}));

vi.mock('@/api/download', () => ({
  saveBlobDownload: vi.fn(),
}));

describe('ContainerFileBrowser', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads root directory for running instance, navigates into subdirectory, and previews a file', async () => {
    vi.mocked(applicationsApi.listContainerFiles)
      .mockResolvedValueOnce({
        instanceId: 'inst-1',
        serverId: 'srv-1',
        containerName: 'panel-web',
        path: '/',
        entries: [
          { name: 'etc', path: '/etc', type: 'dir', size: 4096, mode: 'drwxr-xr-x', modTime: '2026-12-03T10:00:00Z' },
          { name: 'README.txt', path: '/README.txt', type: 'file', size: 12, mode: '-rw-r--r--', modTime: '2026-12-03T10:00:00Z' },
        ],
        truncated: false,
      })
      .mockResolvedValueOnce({
        instanceId: 'inst-1',
        serverId: 'srv-1',
        containerName: 'panel-web',
        path: '/etc',
        entries: [
          { name: 'nginx.conf', path: '/etc/nginx.conf', type: 'file', size: 20, mode: '-rw-r--r--', modTime: '2026-12-03T10:00:00Z' },
        ],
        truncated: false,
      });

    vi.mocked(applicationsApi.previewContainerFile).mockResolvedValueOnce({
      instanceId: 'inst-1',
      serverId: 'srv-1',
      containerName: 'panel-web',
      path: '/etc/nginx.conf',
      name: 'nginx.conf',
      size: 20,
      mode: '-rw-r--r--',
      modTime: '2026-12-03T10:00:00Z',
      contentType: 'text/plain; charset=utf-8',
      isBinary: false,
      truncated: false,
      content: 'worker_processes 1;\n',
    });

    const wrapper = mount(ContainerFileBrowser, {
      props: {
        applicationId: 'app-1',
        instances: [
          { instanceId: 'inst-1', serverId: 'srv-1', serverName: 'edge-1', status: 'running' },
        ],
        serverName: (id: string) => id,
        active: true,
      },
      global: {
        provide: {
          [errorDialogKey as symbol]: { push: vi.fn() },
        },
        stubs: {
          Teleport: true,
        },
      },
    });

    await flushPromises();
    expect(applicationsApi.listContainerFiles).toHaveBeenCalledWith('app-1', { instanceId: 'inst-1', path: '/' }, expect.any(Object));
    expect(wrapper.text()).toContain('etc');
    expect(wrapper.text()).toContain('README.txt');

    // Click 'etc' directory to navigate
    const dirBtn = wrapper.findAll('button').find((b) => b.text().includes('etc'));
    expect(dirBtn).toBeTruthy();
    await dirBtn!.trigger('click');
    await flushPromises();

    expect(applicationsApi.listContainerFiles).toHaveBeenLastCalledWith('app-1', { instanceId: 'inst-1', path: '/etc' }, expect.any(Object));
    expect(wrapper.text()).toContain('nginx.conf');

    // Click 'nginx.conf' to open preview dialog
    const fileBtn = wrapper.findAll('button').find((b) => b.text().includes('nginx.conf'));
    expect(fileBtn).toBeTruthy();
    await fileBtn!.trigger('click');
    await flushPromises();

    expect(applicationsApi.previewContainerFile).toHaveBeenCalledWith('app-1', { instanceId: 'inst-1', path: '/etc/nginx.conf' });
    expect(wrapper.text()).toContain('worker_processes 1;');
    expect(downloadApi.saveBlobDownload).not.toHaveBeenCalled();
  });

  it('shows empty state when application has no deployed instances', async () => {
    const wrapper = mount(ContainerFileBrowser, {
      props: {
        applicationId: 'app-1',
        instances: [],
        serverName: (id: string) => id,
        active: true,
      },
      global: {
        provide: {
          [errorDialogKey as symbol]: { push: vi.fn() },
        },
      },
    });

    await flushPromises();
    expect(applicationsApi.listContainerFiles).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain('No deployed instances');
  });
});
