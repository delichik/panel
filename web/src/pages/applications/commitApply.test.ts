import { describe, expect, it, vi } from 'vitest';
import { applyCommittedApplication } from './commitApply';

function commit(overrides: Partial<{ applyRequested: boolean; applyNeeded: boolean; applyAction: '' | 'deploy' | 'stop' }> = {}) {
  return { applyRequested: false, applyNeeded: true, applyAction: 'deploy' as const, ...overrides };
}

describe('applyCommittedApplication', () => {
  it('requests deploy after a committed deploy hint', async () => {
    const actions = { deploy: vi.fn().mockResolvedValue({}), stop: vi.fn().mockResolvedValue({}) };
    await expect(applyCommittedApplication(actions, 'app-1', commit())).resolves.toBe(true);
    expect(actions.deploy).toHaveBeenCalledWith('app-1');
    expect(actions.stop).not.toHaveBeenCalled();
  });

  it('requests stop after a committed stop hint', async () => {
    const actions = { deploy: vi.fn().mockResolvedValue({}), stop: vi.fn().mockResolvedValue({}) };
    await expect(
      applyCommittedApplication(actions, 'app-1', commit({ applyAction: 'stop' })),
    ).resolves.toBe(true);
    expect(actions.stop).toHaveBeenCalledWith('app-1');
    expect(actions.deploy).not.toHaveBeenCalled();
  });

  it('is a no-op when no follow-up is needed and propagates apply failures', async () => {
    const actions = { deploy: vi.fn(), stop: vi.fn() };
    await expect(
      applyCommittedApplication(actions, 'app-1', commit({ applyNeeded: false, applyAction: '' })),
    ).resolves.toBe(false);
    expect(actions.deploy).not.toHaveBeenCalled();

    const failure = new Error('forbidden');
    actions.deploy.mockRejectedValueOnce(failure);
    await expect(applyCommittedApplication(actions, 'app-1', commit())).rejects.toBe(failure);
  });
});
