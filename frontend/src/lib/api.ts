import axios, { AxiosError } from 'axios';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { v4 as uuidv4 } from 'uuid';

// ─────────────────────────────────────────────────────────────────────────────
// API Client + Auth Store
// ─────────────────────────────────────────────────────────────────────────────

export interface ActorContext {
  user_id: string;
  email: string;
  tenant_id: string | null;
  tenant_role: 'tenant_admin' | 'member' | 'viewer' | null;
  global_roles: string[];
  team_ids: string[];
  is_global_admin: boolean;
  is_tenant_admin: boolean;
  delegation_as: string[];
}

interface AuthState {
  actor: ActorContext | null;
  access_token: string | null;
  refresh_token: string | null;
  tenant_id: string | null;
  setAuth: (actor: ActorContext, access_token: string, refresh_token: string, tenant_id: string | null) => void;
  clearAuth: () => void;
  setTenantId: (id: string) => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      actor: null,
      access_token: null,
      refresh_token: null,
      tenant_id: null,
      setAuth: (actor, access_token, refresh_token, tenant_id) =>
        set({ actor, access_token, refresh_token, tenant_id }),
      clearAuth: () => set({ actor: null, access_token: null, refresh_token: null }),
      setTenantId: (id) => set({ tenant_id: id }),
    }),
    { name: 'greenfield-auth' }
  )
);

export const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL ?? '',
  timeout: 30_000,
  headers: { 'Content-Type': 'application/json' },
});

api.interceptors.request.use((config) => {
  const { access_token, tenant_id } = useAuthStore.getState();
  if (access_token) config.headers['Authorization'] = `Bearer ${access_token}`;
  if (tenant_id) config.headers['X-Tenant-ID'] = tenant_id;
  config.headers['X-Request-ID'] = uuidv4();
  return config;
});

let isRefreshing = false;
let failedQueue: Array<{ resolve: (v: string) => void; reject: (e: Error) => void }> = [];

api.interceptors.response.use(
  (r) => r,
  async (error: AxiosError) => {
    const orig = error.config as typeof error.config & { _retry?: boolean };
    if (error.response?.status === 401 && !orig._retry) {
      if (isRefreshing) {
        return new Promise((resolve, reject) => {
          failedQueue.push({ resolve, reject });
        }).then((token) => { orig.headers!['Authorization'] = `Bearer ${token}`; return api(orig); });
      }
      orig._retry = true;
      isRefreshing = true;
      const { refresh_token, clearAuth } = useAuthStore.getState();
      if (!refresh_token) { clearAuth(); window.location.href = '/login'; return Promise.reject(error); }
      try {
        const res = await axios.post('/api/v1/auth/refresh', { refresh_token });
        const { access_token: at, refresh_token: rt } = res.data.data;
        const state = useAuthStore.getState();
        useAuthStore.getState().setAuth(state.actor!, at, rt, state.tenant_id);
        failedQueue.forEach(({ resolve }) => resolve(at));
        failedQueue = [];
        orig.headers!['Authorization'] = `Bearer ${at}`;
        return api(orig);
      } catch { failedQueue.forEach(({ reject }) => reject(new Error('refresh failed'))); failedQueue = []; clearAuth(); window.location.href = '/login'; return Promise.reject(error); }
      finally { isRefreshing = false; }
    }
    return Promise.reject(error);
  }
);

export function extractError(err: unknown): string {
  if (axios.isAxiosError(err)) {
    const d = err.response?.data as { message?: string } | undefined;
    return d?.message ?? err.message;
  }
  return err instanceof Error ? err.message : 'Unknown error';
}

export function extractFieldErrors(err: unknown): Record<string, string> {
  if (axios.isAxiosError(err)) {
    const d = err.response?.data as { field_errors?: { field: string; message: string }[] } | undefined;
    if (d?.field_errors) return Object.fromEntries(d.field_errors.map((fe) => [fe.field, fe.message]));
  }
  return {};
}
