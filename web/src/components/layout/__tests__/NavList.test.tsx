// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { translate } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import NavList from '../NavList';

const ALL_PERMISSIONS = [
  'overview.view',
  'servers.view',
  'certificates.view',
  'dns.view',
  'applications.view',
  'facilities.view',
  'registries.view',
  'events.view',
  'credentials.view',
  'backups.export',
  'settings.manage',
  'access.users.manage',
  'settings.view',
];

function renderNav(props: { collapsed?: boolean; activeKey?: string } = {}) {
  return render(
    <MemoryRouter>
      <NavList label={translate('layout.main')} {...props} />
    </MemoryRouter>,
  );
}

afterEach(() => {
  useSessionStore.setState({ permissions: [] });
});

describe('NavList', () => {
  it('does not print the first group caption when it repeats its only item', () => {
    useSessionStore.setState({ permissions: ALL_PERMISSIONS });
    const { container } = renderNav();
    const captions = Array.from(container.querySelectorAll('.nav__group-title')).map((node) => node.textContent?.trim());
    expect(captions).not.toContain(translate('layout.nav.overview'));
    expect(captions).toContain(translate('layout.nav.assets'));
    expect(screen.getByRole('link', { name: translate('layout.nav.overview') })).toHaveAttribute('href', '/overview');
  });

  it('keeps a native title on every link so truncated labels stay readable', () => {
    useSessionStore.setState({ permissions: ALL_PERMISSIONS });
    renderNav();
    const link = screen.getByRole('link', { name: translate('routes.registries.title') });
    expect(link).toHaveAttribute('title', translate('routes.registries.title'));
  });

  it('keeps accessible names and titles on collapsed icon links', () => {
    useSessionStore.setState({ permissions: ALL_PERMISSIONS });
    renderNav({ collapsed: true });
    const link = screen.getByRole('link', { name: translate('routes.registries.title') });
    expect(link).toHaveAttribute('title', translate('routes.registries.title'));
    expect(link).toHaveAttribute('aria-label', translate('routes.registries.title'));
  });
});
