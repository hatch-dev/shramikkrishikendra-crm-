import { useSyncExternalStore } from 'react';
import { api, onAuthEvent, refreshSession, setAccessToken, type SessionUser } from './api';

type Status = 'loading' | 'authenticated' | 'anonymous';
interface AuthState {
  status: Status;
  user: SessionUser | null;
  /** Message shown on the sign-in page after a session ends (timeout, revoked). */
  endedMessage: string | null;
}

let state: AuthState = { status: 'loading', user: null, endedMessage: null };
const subs = new Set<() => void>();
const set = (s: Partial<AuthState>) => {
  state = { ...state, ...s };
  subs.forEach((f) => f());
};

onAuthEvent((e) => {
  if (e.type === 'token') set({ status: 'authenticated', user: e.data.user });
  else if (state.status === 'authenticated') {
    set({ status: 'anonymous', user: null, endedMessage: e.message ?? 'Your session ended. Sign in again.' });
  }
});

let ready: Promise<void> | null = null;
/** Restores the session from the refresh cookie once per page load. */
export function authReady() {
  if (!ready) {
    ready = refreshSession().then((r) => {
      if (r) set({ status: 'authenticated', user: r.user });
      else set({ status: 'anonymous', user: null });
    });
  }
  return ready;
}

export const auth = {
  get: () => state,
  subscribe: (f: () => void) => {
    subs.add(f);
    return () => subs.delete(f);
  },
  async login(email: string, password: string, remember: boolean) {
    const r = await api<{ accessToken: string; user: SessionUser }>('/auth/login', { body: { email, password, remember } });
    setAccessToken(r.accessToken);
    set({ status: 'authenticated', user: r.user, endedMessage: null });
    return r.user;
  },
  async logout() {
    try {
      await api('/auth/logout', { method: 'POST' });
    } finally {
      setAccessToken(null);
      set({ status: 'anonymous', user: null, endedMessage: null });
    }
  },
  clearMessage() {
    set({ endedMessage: null });
  },
};

export function useAuth() {
  return useSyncExternalStore(auth.subscribe, auth.get);
}

export function useCan() {
  const { user } = useAuth();
  return (permission: string) => Boolean(user?.permissions.includes(permission));
}

export const P = {
  DASHBOARD_VIEW: 'dashboard.view',
  CUSTOMERS_VIEW: 'customers.view',
  CUSTOMERS_EDIT: 'customers.edit',
  CUSTOMERS_NOTES: 'customers.notes',
  CUSTOMERS_TAGS: 'customers.tags',
  CUSTOMERS_ARCHIVE: 'customers.archive',
  CUSTOMERS_MERGE: 'customers.merge',
  CUSTOMERS_CONSENT: 'customers.consent',
  ORDERS_VIEW: 'orders.view',
  PRODUCTS_VIEW: 'products.view',
  IMPORT_RUN: 'import.run',
  SYNC_CONTROL: 'sync.control',
  SEGMENTS_EDIT: 'segments.edit',
  CALENDAR_EDIT: 'calendar.edit',
  CALENDAR_APPROVE: 'calendar.approve',
  LISTS_EDIT: 'lists.edit',
  CAMPAIGNS_PREPARE: 'campaigns.prepare',
  CAMPAIGNS_APPROVE: 'campaigns.approve',
  CAMPAIGNS_CANCEL: 'campaigns.cancel',
  COMPLIANCE_MANAGE: 'compliance.manage',
  REPORTS_VIEW: 'reports.view',
  DATA_EXPORT: 'data.export',
  USERS_MANAGE: 'users.manage',
  SETTINGS_MANAGE: 'settings.manage',
  AUDIT_VIEW: 'audit.view',
} as const;
