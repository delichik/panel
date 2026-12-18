import { create } from 'zustand';
import { ApiError } from '@/api/client';
import { authApi, setupApi, type AuthRole, type AuthSession, type AuthUser, type AccountUpdateInput } from '@/api/auth';

const tokenStorageKey = 'panel.auth.token';

function tokenStorage(): Storage | null {
  return typeof localStorage !== 'undefined' ? localStorage : null;
}

function storedToken() {
  return tokenStorage()?.getItem(tokenStorageKey) || '';
}

export interface SessionState {
  username: string;
  displayName: string;
  token: string;
  authenticated: boolean;
  mustChangePassword: boolean;
  authKind: '' | 'session' | 'credential';
  credentialScope: '' | 'readonly' | 'readwrite';
  allowManagement: boolean;
  allowSecrets: boolean;
  expiresAt: string;
  user: AuthUser | null;
  roles: AuthRole[];
  permissions: string[];
  setupRequired: boolean | null;
  ready: boolean;
  applySession(session: AuthSession): void;
  clearSession(): void;
  can(key: string): boolean;
  canAny(keys: string[]): boolean;
  ensureSetupStatus(): Promise<boolean>;
  markSetupComplete(): void;
  restore(): Promise<void>;
  signIn(username: string, password: string): Promise<void>;
  signInWithCredential(credential: string): Promise<void>;
  signOut(): void;
  logout(): Promise<void>;
  onUnauthorized(): void;
  updateAccount(input: AccountUpdateInput): Promise<AuthSession>;
  updateJwtSecret(): Promise<unknown>;
}

export const useSessionStore = create<SessionState>((set, get) => ({
  username: '',
  displayName: '',
  token: storedToken(),
  authenticated: false,
  mustChangePassword: false,
  authKind: '',
  credentialScope: '',
  allowManagement: false,
  allowSecrets: false,
  expiresAt: '',
  user: null,
  roles: [],
  permissions: [],
  setupRequired: null,
  ready: false,

  applySession(session) {
    const authenticated = Boolean(session.authenticated && session.token);
    const token = session.token ?? '';
    const storage = tokenStorage();
    if (token) storage?.setItem(tokenStorageKey, token);
    else storage?.removeItem(tokenStorageKey);
    set({
      authenticated,
      username: session.user?.username ?? session.username ?? '',
      displayName: session.user?.displayName ?? '',
      authKind: authenticated ? (session.authKind ?? 'session') : '',
      credentialScope: authenticated ? (session.credentialScope ?? '') : '',
      allowManagement: Boolean(authenticated && session.allowManagement),
      allowSecrets: Boolean(authenticated && session.allowSecrets),
      expiresAt: authenticated ? (session.expiresAt ?? '') : '',
      user: session.user ?? null,
      roles: session.roles ?? [],
      permissions: session.permissions ?? [],
      mustChangePassword: Boolean(session.mustChangePassword),
      token,
    });
  },

  clearSession() {
    tokenStorage()?.removeItem(tokenStorageKey);
    set({
      username: '',
      displayName: '',
      token: '',
      authenticated: false,
      mustChangePassword: false,
      authKind: '',
      credentialScope: '',
      allowManagement: false,
      allowSecrets: false,
      expiresAt: '',
      user: null,
      roles: [],
      permissions: [],
    });
  },

  can(key) {
    return get().permissions.includes(key);
  },

  canAny(keys) {
    const permissions = get().permissions;
    return keys.some((key) => permissions.includes(key));
  },

  async ensureSetupStatus() {
    const current = get().setupRequired;
    if (current !== null) return current;
    let required = false;
    try {
      required = (await setupApi.status()).required;
    } catch {
      // Do not trap the user on the setup page when the status probe fails.
      required = false;
    }
    set({ setupRequired: required });
    return required;
  },

  markSetupComplete() {
    set({ setupRequired: false });
  },

  async restore() {
    try {
      get().applySession(await authApi.session());
      set({ ready: true });
    } catch (error) {
      const apiError = error instanceof ApiError ? error : null;
      if (apiError?.status === 401 || apiError?.code === 'unauthorized') {
        get().clearSession();
        set({ ready: true });
      } else if (!get().token) {
        set({ ready: true });
      }
    }
  },

  async signIn(username, password) {
    get().applySession(await authApi.login(username, password));
    set({ ready: true });
  },

  async signInWithCredential(credential) {
    get().applySession(await authApi.loginWithCredential(credential));
    set({ ready: true });
  },

  signOut() {
    get().clearSession();
  },

  async logout() {
    try {
      const state = get();
      if (state.token && state.authKind !== 'credential') await authApi.logout();
    } finally {
      get().clearSession();
      set({ ready: true });
    }
  },

  onUnauthorized() {
    get().clearSession();
  },

  async updateAccount(input) {
    const result = await authApi.updateAccount(input);
    get().clearSession();
    return result;
  },

  async updateJwtSecret() {
    const result = await authApi.updateJwtSecret();
    get().clearSession();
    return result;
  },
}));

export const sessionStore = useSessionStore;
