// @vitest-environment jsdom
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { translate } from '@/i18n';
import { FacilityLayout } from './FacilityLayout';
import { FacilityUnsavedProvider, useReportDirty, useUnsavedGuard } from './unsavedGuard';

function DirtyChild({ dirty }: { dirty: boolean }) {
  useReportDirty(dirty);
  return null;
}

function Harness({
  initialDirty = false,
  initialChildDirty = false,
  fallbackPath = '/fallback',
}: {
  initialDirty?: boolean;
  initialChildDirty?: boolean;
  fallbackPath?: string;
}) {
  const [dirty, setDirty] = useState(initialDirty);
  const [childDirty, setChildDirty] = useState(initialChildDirty);
  const guard = useUnsavedGuard({ dirty, fallbackPath });
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <div>
      <span data-testid="path">{location.pathname}</span>
      <button type="button" onClick={() => setDirty(true)}>make-dirty</button>
      <button type="button" onClick={() => setChildDirty(true)}>make-child-dirty</button>
      <button type="button" onClick={() => guard.guard(() => navigate('/other'))}>switch-tab</button>
      <FacilityUnsavedProvider value={guard}>
        <DirtyChild dirty={childDirty} />
      </FacilityUnsavedProvider>
      {guard.dialog}
    </div>
  );
}

function renderHarness(props: React.ComponentProps<typeof Harness> = {}) {
  return render(
    <MemoryRouter initialEntries={['/start']}>
      <Routes>
        <Route path="/start" element={<Harness {...props} />} />
        <Route path="/other" element={<div data-testid="other">other</div>} />
        <Route path="/fallback" element={<div data-testid="fallback">fallback</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  window.history.replaceState(null, '');
});

describe('useUnsavedGuard', () => {
  it('runs a guarded navigation immediately while the draft is clean', async () => {
    const user = userEvent.setup();
    renderHarness();
    await user.click(screen.getByRole('button', { name: 'switch-tab' }));
    expect(await screen.findByTestId('other')).toBeInTheDocument();
    expect(screen.queryByText(translate('facilitiesPage.unsaved.title'))).not.toBeInTheDocument();
  });

  it('asks before discarding an owner draft and keeps the draft on cancel', async () => {
    const user = userEvent.setup();
    renderHarness({ initialDirty: true });
    await user.click(screen.getByRole('button', { name: 'switch-tab' }));
    expect(await screen.findByRole('dialog', { name: translate('facilitiesPage.unsaved.title') })).toBeInTheDocument();
    expect(screen.getByTestId('path')).toHaveTextContent('/start');
    await user.click(screen.getByRole('button', { name: translate('facilitiesPage.unsaved.keepEditing') }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: translate('facilitiesPage.unsaved.title') })).not.toBeInTheDocument());
    expect(screen.getByTestId('path')).toHaveTextContent('/start');
    await user.click(screen.getByRole('button', { name: 'switch-tab' }));
    await user.click(await screen.findByRole('button', { name: translate('facilitiesPage.unsaved.discard') }));
    expect(await screen.findByTestId('other')).toBeInTheDocument();
  });

  it('treats a nested editor registered with useReportDirty as dirty', async () => {
    const user = userEvent.setup();
    renderHarness({ initialChildDirty: true });
    await user.click(screen.getByRole('button', { name: 'switch-tab' }));
    expect(await screen.findByRole('dialog', { name: translate('facilitiesPage.unsaved.title') })).toBeInTheDocument();
    expect(screen.getByTestId('path')).toHaveTextContent('/start');
  });

  it('registers beforeunload only while dirty', async () => {
    const user = userEvent.setup();
    renderHarness();
    const cleanEvent = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(cleanEvent);
    expect(cleanEvent.defaultPrevented).toBe(false);
    await user.click(screen.getByRole('button', { name: 'make-dirty' }));
    const dirtyEvent = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirtyEvent);
    expect(dirtyEvent.defaultPrevented).toBe(true);
  });

  it('absorbs browser Back into a confirmation and leaves after discarding', async () => {
    const user = userEvent.setup();
    renderHarness({ initialDirty: true });
    await waitFor(() => expect((window.history.state as Record<string, unknown> | null)?.__facilityUnsavedGuard).toBe(true));
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(await screen.findByText(translate('facilitiesPage.unsaved.title'))).toBeInTheDocument();
    expect(screen.getByTestId('path')).toHaveTextContent('/start');
    await user.click(screen.getByRole('button', { name: translate('facilitiesPage.unsaved.discard') }));
    expect(await screen.findByTestId('fallback')).toBeInTheDocument();
  });
});

describe('FacilityLayout unsaved confirmation', () => {
  it('confirms on Esc before closing a dirty facility card', async () => {
    const user = userEvent.setup();
    const onBack = vi.fn();
    render(
      <MemoryRouter>
        <FacilityLayout title="Network probe" dirty onBack={onBack}>
          <p>body</p>
        </FacilityLayout>
      </MemoryRouter>,
    );
    const card = screen.getByRole('dialog', { name: 'Network probe' });
    // Native dialog cancel events are not synthesised by jsdom; trigger the handler directly.
    fireEvent(card, new Event('cancel', { bubbles: false, cancelable: true }));
    expect(await screen.findByRole('dialog', { name: translate('facilitiesPage.unsaved.title') })).toBeInTheDocument();
    expect(onBack).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: translate('facilitiesPage.unsaved.keepEditing') }));
    expect(onBack).not.toHaveBeenCalled();
  });
});
