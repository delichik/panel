import { describe, expect, it } from 'vitest';
import {
  emptyCredentialInput,
  normalizeCredentialUsages,
  secretPayload,
  validateCredentialInput,
} from './credentialForm';

describe('credentialForm validation', () => {
  it('requires name, username and password when creating a password credential', () => {
    const errors = validateCredentialInput(emptyCredentialInput(), false);
    expect(errors).toEqual({
      name: 'credentialsPage.validationName',
      username: 'credentialsPage.validationUsername',
      password: 'credentialsPage.validationPassword',
    });
  });

  it('requires a private key instead of a password for key credentials', () => {
    const errors = validateCredentialInput(
      { ...emptyCredentialInput(['ssh']), name: 'deploy', username: 'root', type: 'private_key' },
      false,
    );
    expect(errors).toEqual({ privateKey: 'credentialsPage.validationPrivateKey' });
  });

  it('accepts a valid password credential', () => {
    const errors = validateCredentialInput(
      { ...emptyCredentialInput(), name: 'deploy', username: 'root', password: 'secret' },
      false,
    );
    expect(errors).toEqual({});
  });

  it('requires at least one usage', () => {
    const errors = validateCredentialInput(
      { ...emptyCredentialInput([]), name: 'deploy', username: 'root', password: 'secret', usages: [] },
      false,
    );
    expect(errors.usages).toBe('credentialsPage.validationUsages');
  });

  it('rejects image registry usage for private keys', () => {
    const errors = validateCredentialInput(
      {
        ...emptyCredentialInput(['ssh', 'image_registry']),
        name: 'deploy',
        username: 'root',
        type: 'private_key',
        privateKey: '-----BEGIN KEY-----',
      },
      false,
    );
    expect(errors.usages).toBe('credentialsPage.validationUsagesIncompatible');
  });

  it('does not require a secret when editing without changing the type', () => {
    const errors = validateCredentialInput(
      { ...emptyCredentialInput(), name: 'deploy', username: 'root', password: '' },
      true,
      false,
    );
    expect(errors).toEqual({});
  });

  it('requires a new secret when the type changes while editing', () => {
    const errors = validateCredentialInput(
      { ...emptyCredentialInput(), name: 'deploy', username: 'root', password: '' },
      true,
      true,
    );
    expect(errors.password).toBe('credentialsPage.validationPassword');
  });
});

describe('credentialForm payload', () => {
  it('sends the password but not key material for password credentials', () => {
    const payload = secretPayload(
      { ...emptyCredentialInput(), name: 'deploy', username: 'root', password: 'secret', passphrase: 'ignored' },
      false,
    );
    expect(payload).toEqual({
      name: 'deploy',
      username: 'root',
      type: 'password',
      usages: ['ssh'],
      password: 'secret',
    });
  });

  it('sends the private key and optional passphrase for key credentials', () => {
    const payload = secretPayload(
      {
        ...emptyCredentialInput(['ssh']),
        name: 'deploy',
        username: 'root',
        type: 'private_key',
        privateKey: '-----BEGIN KEY-----',
        passphrase: 'phrase',
      },
      false,
    );
    expect(payload).toEqual({
      name: 'deploy',
      username: 'root',
      type: 'private_key',
      usages: ['ssh'],
      privateKey: '-----BEGIN KEY-----',
      passphrase: 'phrase',
    });
  });

  it('omits unchanged secrets when editing and keeps a newly entered replacement', () => {
    const unchanged = secretPayload(
      { ...emptyCredentialInput(), name: 'deploy', username: 'root', password: '' },
      true,
    );
    expect(unchanged).toEqual({ name: 'deploy', username: 'root', type: 'password', usages: ['ssh'] });

    const replaced = secretPayload(
      { ...emptyCredentialInput(), name: 'deploy', username: 'root', password: 'new-secret' },
      true,
    );
    expect(replaced.password).toBe('new-secret');

    const keyUnchanged = secretPayload(
      { ...emptyCredentialInput(['ssh']), name: 'deploy', username: 'root', type: 'private_key', privateKey: '' },
      true,
    );
    expect(keyUnchanged.privateKey).toBeUndefined();
    expect(keyUnchanged.passphrase).toBeUndefined();
  });

  it('normalizes usages: empty falls back to ssh and private keys never claim image registries', () => {
    expect(normalizeCredentialUsages('password', [])).toEqual(['ssh']);
    expect(normalizeCredentialUsages('password', undefined)).toEqual(['ssh']);
    expect(normalizeCredentialUsages('private_key', ['ssh', 'image_registry'])).toEqual(['ssh']);
    expect(normalizeCredentialUsages('private_key', ['image_registry'])).toEqual([]);
    expect(normalizeCredentialUsages('password', ['ssh', 'image_registry', 'ssh'])).toEqual(['ssh', 'image_registry']);
  });
});
