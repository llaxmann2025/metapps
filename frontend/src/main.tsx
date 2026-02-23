import React, { createContext, useContext, useEffect } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Routes, Route, Navigate, useNavigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'react-hot-toast';
import { useAuthStore, api } from './lib/api';
import type { ActorContext } from './lib/api';
import { getStoredTheme, applyTheme } from './lib/theme';
import './index.css';

// Apply stored theme before first render to avoid flash
applyTheme(getStoredTheme());

// Lazy-loaded pages
const LoginPage       = React.lazy(() => import('./pages/LoginPage'));
const WorkbenchPage   = React.lazy(() => import('./pages/WorkbenchPage'));
const AdminPage       = React.lazy(() => import('./pages/AdminPage'));
const DictionaryPage  = React.lazy(() => import('./pages/DictionaryPage'));
const LibraryPage     = React.lazy(() => import('./pages/LibraryPage'));
const ReportsPage     = React.lazy(() => import('./pages/ReportsPage'));
const GlobalAdminPage = React.lazy(() => import('./pages/GlobalAdminPage'));
const ProfilePage     = React.lazy(() => import('./pages/ProfilePage'));
const SetupPage       = React.lazy(() => import('./pages/SetupPage'));
const GdprPage        = React.lazy(() => import('./pages/GdprPage'));
const BlueprintPage   = React.lazy(() => import('./pages/BlueprintPage'));

const qc = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, staleTime: 30_000 },
    mutations: { retry: 0 },
  },
});

// ── Auth context ──────────────────────────────────────────────────────────────

interface AuthContextValue {
  actor: ActorContext | null;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue>({ actor: null, logout: () => {} });
export const useAuth = () => useContext(AuthContext);

function AuthProvider({ children }: { children: React.ReactNode }) {
  const { actor, clearAuth } = useAuthStore();
  const navigate = useNavigate();

  const logout = async () => {
    try { await api.post('/api/v1/auth/logout', {}); } catch {}
    clearAuth();
    navigate('/login');
  };

  return (
    <AuthContext.Provider value={{ actor, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

// ── Route guards ──────────────────────────────────────────────────────────────

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { actor } = useAuth();
  if (!actor) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

function RequireTenantAdmin({ children }: { children: React.ReactNode }) {
  const { actor } = useAuth();
  if (!actor?.is_tenant_admin) return <Navigate to="/workbench" replace />;
  return <>{children}</>;
}

function RequireGlobalAdmin({ children }: { children: React.ReactNode }) {
  const { actor } = useAuth();
  if (!actor?.is_global_admin) return <Navigate to="/workbench" replace />;
  return <>{children}</>;
}

// ── App ───────────────────────────────────────────────────────────────────────

function App() {
  return (
    <QueryClientProvider client={qc}>
      <BrowserRouter>
        <AuthProvider>
          <React.Suspense
            fallback={
              <div className="flex items-center justify-center h-screen bg-surface">
                <div className="text-accent font-mono text-sm animate-pulse">Loading…</div>
              </div>
            }
          >
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/setup" element={<SetupPage />} />
              <Route path="/" element={<Navigate to="/workbench" replace />} />

              <Route path="/workbench" element={
                <RequireAuth><WorkbenchPage /></RequireAuth>
              } />

              <Route path="/admin" element={
                <RequireAuth><RequireTenantAdmin><AdminPage /></RequireTenantAdmin></RequireAuth>
              } />

              <Route path="/dictionary" element={
                <RequireAuth><RequireTenantAdmin><DictionaryPage /></RequireTenantAdmin></RequireAuth>
              } />

              <Route path="/library" element={
                <RequireAuth><RequireTenantAdmin><LibraryPage /></RequireTenantAdmin></RequireAuth>
              } />

              <Route path="/blueprint" element={
                <RequireAuth><RequireTenantAdmin><BlueprintPage /></RequireTenantAdmin></RequireAuth>
              } />

              <Route path="/reports" element={
                <RequireAuth><RequireTenantAdmin><ReportsPage /></RequireTenantAdmin></RequireAuth>
              } />

              <Route path="/platform" element={
                <RequireAuth><RequireGlobalAdmin><GlobalAdminPage /></RequireGlobalAdmin></RequireAuth>
              } />

              <Route path="/profile" element={
                <RequireAuth><ProfilePage /></RequireAuth>
              } />
              <Route path="/gdpr" element={
                <RequireAuth><GdprPage /></RequireAuth>
              } />

              <Route path="*" element={<Navigate to="/workbench" replace />} />
            </Routes>
          </React.Suspense>
        </AuthProvider>
      </BrowserRouter>
      <Toaster
        position="top-right"
        toastOptions={{
          style: { background: '#13161c', color: '#e2e8f0', border: '1px solid #232838' },
          success: { iconTheme: { primary: '#22c55e', secondary: '#052e16' } },
          error: { iconTheme: { primary: '#ef4444', secondary: '#450a0a' } },
        }}
      />
    </QueryClientProvider>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(<App />);
