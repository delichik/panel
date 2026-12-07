import type { CredentialInput, CredentialType, CredentialUsage } from '@/types/credentials';

export interface CredentialFormLabels {
  name: string;
  type: string;
  username: string;
  password: string;
  privateKey: string;
  passphrase: string;
  leaveSecretBlank: string;
  typeChangedRequiresSecret: string;
  blankSecretKeepsCurrent: string;
  usages?: string;
}

export function normalizeCredentialUsages(type: CredentialType, raw?: CredentialUsage[]): CredentialUsage[] {
  const list = raw?.length ? raw : (['ssh'] as CredentialUsage[]);
  const filtered = type === 'private_key' ? list.filter((item) => item === 'ssh') : list;
  return Array.from(new Set(filtered));
}

export function emptyCredentialInput(usages: CredentialUsage[] = ['ssh']): CredentialInput {
  return { name: '', type: 'password', username: '', usages: [...usages], password: '', privateKey: '', passphrase: '' };
}

export function validateCredentialInput(input: CredentialInput, editing: boolean, typeChanged = false) {
  const errors: Partial<Record<keyof CredentialInput, string>> = {};
  if (!input.name.trim()) errors.name = 'credentialsPage.validationName';
  if (!input.username.trim()) errors.username = 'credentialsPage.validationUsername';
  if (input.usages !== undefined) {
    if (!input.usages.length) {
      errors.usages = 'credentialsPage.validationUsages';
    } else if (input.type === 'private_key' && input.usages.includes('image_registry')) {
      errors.usages = 'credentialsPage.validationUsagesIncompatible';
    }
  }
  if (input.type === 'password' && (!editing || typeChanged) && !input.password?.trim()) errors.password = 'credentialsPage.validationPassword';
  if (input.type === 'private_key' && (!editing || typeChanged) && !input.privateKey?.trim()) errors.privateKey = 'credentialsPage.validationPrivateKey';
  return errors;
}

export function secretPayload(input: CredentialInput, editing: boolean): CredentialInput {
  const base: CredentialInput = {
    name: input.name,
    username: input.username,
    type: input.type as CredentialType,
    usages: normalizeCredentialUsages(input.type as CredentialType, input.usages),
  };
  if (input.type === 'password') {
    if (!editing || input.password?.trim()) base.password = input.password ?? '';
    return base;
  }
  if (!editing || input.privateKey?.trim()) base.privateKey = input.privateKey ?? '';
  if (input.passphrase?.trim()) base.passphrase = input.passphrase;
  return base;
}
