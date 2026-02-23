import { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { api, useAuthStore, extractError } from '../lib/api';

export default function LoginPage() {
  const navigate = useNavigate();
  const setAuth = useAuthStore((s) => s.setAuth);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [tenantId, setTenantId] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      const res = await api.post<{ ok: true; data: { access_token: string; refresh_token: string } }>(
        '/api/v1/auth/login',
        { email, password, ...(tenantId ? { tenant_id: tenantId } : {}) }
      );
      const { access_token, refresh_token } = res.data.data;

      // Temporarily store token so /me request is authenticated
      const tempStore = useAuthStore.getState();
      tempStore.setAuth(
        { user_id: '', email, tenant_id: tenantId || null, tenant_role: null, global_roles: [], team_ids: [], is_global_admin: false, is_tenant_admin: false, delegation_as: [] },
        access_token, refresh_token, tenantId || null
      );

      // Resolve full actor context from server
      const meRes = await api.get<{ ok: true; data: import('../lib/api').ActorContext }>('/api/v1/me');
      const actor = meRes.data.data;
      setAuth(actor, access_token, refresh_token, tenantId || null);

      // Route based on role:
      // - Global admin with no tenant → platform admin
      // - Anyone with tenant → workbench
      if (actor.is_global_admin && !tenantId) {
        navigate('/platform');
      } else {
        navigate('/workbench');
      }
    } catch (err) {
      setError(extractError(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-gray-950 flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <div className="text-4xl mb-3">⬡</div>
          <h1 className="text-2xl font-bold text-slate-800 dark:text-slate-200">Greenfield Platform</h1>
          <p className="text-slate-500 dark:text-slate-500 mt-1 text-sm">Sign in to your workspace</p>
        </div>

        <div className="card p-6">
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="label">Email</label>
              <input
                type="email" value={email} onChange={(e) => setEmail(e.target.value)}
                className="input" placeholder="you@company.com" required autoFocus
              />
            </div>

            <div>
              <label className="label">Password</label>
              <input
                type="password" value={password} onChange={(e) => setPassword(e.target.value)}
                className="input" placeholder="••••••••" required
              />
            </div>

            <div>
              <label className="label">
                Tenant ID <span className="text-slate-500 dark:text-slate-500 font-normal">(leave blank for global admin login)</span>
              </label>
              <input
                value={tenantId} onChange={(e) => setTenantId(e.target.value)}
                className="input font-mono text-xs"
                placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
              />
              <p className="text-xs text-slate-400 dark:text-slate-600 mt-1">
                Global admins can log in without a Tenant ID, then create tenants from Platform Admin.
              </p>
            </div>

            {error && (
              <div className="bg-red-50 dark:bg-red-950 border border-red-200 dark:border-red-900 rounded-lg px-4 py-3 text-sm text-red-600 dark:text-red-400">
                {error}
              </div>
            )}

            <button type="submit" disabled={loading} className="btn-primary w-full py-2.5">
              {loading ? 'Signing in…' : 'Sign in'}
            </button>
          </form>
        </div>

        {/* First time? Link to setup */}
        <p className="text-center text-xs text-slate-400 dark:text-slate-600 mt-4">
          First time deploying?{' '}
          <Link to="/setup" className="text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:text-blue-300 underline">
            Run platform setup →
          </Link>
        </p>
      </div>
    </div>
  );
}
