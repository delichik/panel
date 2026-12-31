import type { ApplicationEditCommitResult } from '@/types/applications';

/** Minimal lifecycle API needed to follow an edit-session commit. */
export interface ApplicationLifecycleActions {
  deploy(applicationId: string): Promise<unknown>;
  stop(applicationId: string): Promise<unknown>;
}

/**
 * edit-session commit only persists configuration. Issue the follow-up
 * deploy/stop request requested by applyAction so runtime and entrance-proxy
 * routing actually converge. Returns true when a request was accepted.
 */
export async function applyCommittedApplication(
  actions: ApplicationLifecycleActions,
  applicationId: string,
  result: Pick<ApplicationEditCommitResult, 'applyRequested' | 'applyNeeded' | 'applyAction'>,
): Promise<boolean> {
  if (!applicationId) return false;
  if (result.applyRequested) return true;
  if (!result.applyNeeded) return false;
  if (result.applyAction === 'deploy') {
    await actions.deploy(applicationId);
    return true;
  }
  if (result.applyAction === 'stop') {
    await actions.stop(applicationId);
    return true;
  }
  return false;
}
