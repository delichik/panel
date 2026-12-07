import { describe, expect, it } from 'vitest';
import { emptyCredentialInput, secretPayload, validateCredentialInput } from './credentialForm';

describe('credential form model', () => {
  it('keeps secrets out of edit payloads when fields are blank', () => {
    expect(secretPayload({ name: 'deploy', type: 'password', username: 'root', password: '' }, true)).toEqual({
      name: 'deploy',
      type: 'password',
      username: 'root',
      usages: ['ssh'],
    });
    expect(secretPayload({ name: 'deploy', type: 'private_key', username: 'root', usages: ['ssh', 'image_registry'], password: 'hidden', privateKey: '', passphrase: '' }, true)).toEqual({
      name: 'deploy',
      type: 'private_key',
      username: 'root',
      usages: ['ssh'],
    });
  });

  it('requires a secret when creating credentials and validates usages', () => {
    expect(validateCredentialInput({ name: 'deploy', type: 'private_key', username: 'root', privateKey: '' }, false)).toMatchObject({
      privateKey: 'credentialsPage.validationPrivateKey',
    });
    expect(validateCredentialInput({ name: 'reg', type: 'password', username: 'u', password: 'p', usages: [] }, false)).toMatchObject({
      usages: 'credentialsPage.validationUsages',
    });
    expect(validateCredentialInput({ name: 'bad', type: 'private_key', username: 'u', privateKey: 'k', usages: ['image_registry'] }, false)).toMatchObject({
      usages: 'credentialsPage.validationUsagesIncompatible',
    });
  });

  it('starts from an empty password credential with ssh usage', () => {
    expect(emptyCredentialInput()).toEqual({ name: '', type: 'password', username: '', usages: ['ssh'], password: '', privateKey: '', passphrase: '' });
  });
});
